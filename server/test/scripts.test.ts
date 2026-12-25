import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const linux = { skip: process.platform !== 'linux', timeout: 45000 };

function runBash(
  script: string,
  args: string[],
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [path.join(repoRoot, script), ...args], {
      env: {
        ...process.env,
        MIHOMO_API_URL: '',
        MIHOMO_SECRET: '',
        NO_PROXY: '127.0.0.1,localhost',
        no_proxy: '127.0.0.1,localhost',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString(); });
    child.stderr.on('data', (c) => { stderr += c.toString(); });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 20000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

test('all shell scripts pass bash -n syntax validation', () => {
  for (const script of ['common.sh', 'run_mhm.sh', 'sub_mhm.sh', 'update_mhm.sh']) {
    const res = spawnSync('bash', ['-n', path.join(repoRoot, script)], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});

test('run_mhm.sh uses Mihomo API for --reload and --refresh, and accurately flushes local files', linux, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mihomo-sh-run-'));
  const calls: string[] = [];
  let failedCache = '';
  const server = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    if (req.url === '/invalid/version') return res.end('{"version":"v1.19.35"}');
    if (req.url === '/invalid/providers/rules') return res.end('invalid JSON');
    if (failedCache && req.url === failedCache) {
      res.statusCode = 500;
      return res.end();
    }
    if (req.url === '/version') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ version: 'v1.19.35' }));
    }
    if (req.url === '/providers/rules' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(
        JSON.stringify({
          providers: {
            Google: { vehicleType: 'HTTP' },
            '中文规则': { vehicleType: 'HTTP' },
            InlineOnly: { vehicleType: 'Inline' },
          },
        }),
      );
    }
    if (req.url === '/providers/proxies' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ providers: { default: { vehicleType: 'Compatible' } } }));
    }
    res.statusCode = 204;
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;

  t.after(async () => {
    await runBash('run_mhm.sh', ['--stop'], { MIHOMO_DIR: dir });
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const bin = path.join(dir, 'mihomo');
  execFileSync('cc', [path.join(repoRoot, 'server/test/mock-kernel.c'), '-DVERSION="v1.19.35"', '-o', bin]);
  await fs.writeFile(
    path.join(dir, 'config.yaml'),
    `external-controller: '127.0.0.1:${port}'\nsecret: 'demo-secret'\nmode: rule\n`,
  );
  await fs.mkdir(path.join(dir, 'rules'), { recursive: true });
  await fs.writeFile(path.join(dir, 'rules', 'abc'), 'DOMAIN,example.com\n');
  await fs.writeFile(path.join(dir, 'Country.mmdb'), 'mmdb');
  await fs.writeFile(path.join(dir, 'ASN.mmdb'), 'asn');

  const statusRes = await runBash('run_mhm.sh', ['--status'], { MIHOMO_DIR: dir });
  assert.equal(statusRes.status, 0, statusRes.stderr);
  assert.match(statusRes.stdout, /API \(http:\/\/127\.0\.0\.1:/);
  assert.match(statusRes.stdout, /Country\.mmdb/);
  assert.match(statusRes.stdout, /rules\/ \(1 files\)/);

  const reloadRes = await runBash('run_mhm.sh', ['--reload'], { MIHOMO_DIR: dir });
  assert.equal(reloadRes.status, 0, reloadRes.stderr);
  assert.ok(calls.includes('PUT /configs?force=true'));

  const refreshRes = await runBash('run_mhm.sh', ['--refresh'], { MIHOMO_DIR: dir });
  assert.equal(refreshRes.status, 0, refreshRes.stderr);
  assert.ok(calls.includes('POST /configs/geo'));
  assert.ok(calls.includes('PUT /providers/rules/Google'));
  assert.ok(calls.includes(`PUT /providers/rules/${encodeURIComponent('中文规则')}`));
  assert.ok(!calls.some((c) => c.includes('InlineOnly')));
  assert.ok(calls.includes('POST /cache/dns/flush'));
  assert.ok(calls.includes('POST /cache/fakeip/flush'));

  for (const failed of ['dns', 'fakeip']) {
    failedCache = `/cache/${failed}/flush`;
    const failure = await runBash('run_mhm.sh', ['--flush-dns'], { MIHOMO_DIR: dir });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, new RegExp('Failed to flush ' + failed));
    assert.deepEqual(calls.slice(-2), ['POST /cache/dns/flush', 'POST /cache/fakeip/flush']);
  }
  failedCache = '';
  const invalidList = await runBash('run_mhm.sh', ['--refresh-rules'], {
    MIHOMO_DIR: dir, MIHOMO_API_URL: `http://127.0.0.1:${port}/invalid`,
  });
  assert.equal(invalidList.status, 1);

  const flushRes = await runBash('run_mhm.sh', ['--flush'], { MIHOMO_DIR: dir });
  assert.equal(flushRes.status, 0, flushRes.stderr);
  assert.equal(await fs.readFile(path.join(dir, 'rules', 'abc'), 'utf8'), 'DOMAIN,example.com\n');
  await assert.rejects(fs.access(path.join(dir, 'Country.mmdb')));
  await assert.rejects(fs.access(path.join(dir, 'ASN.mmdb')));
});

test('sub_mhm.sh validates candidate before overwrite and hot-reloads via API', linux, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mihomo-sh-sub-'));
  let subBody = 'mode: global\nexternal-controller: 127.0.0.1:PORT\n';
  let reloadHits = 0;
  let reloadCode = 204;
  let lastAuth: string | undefined;

  const server = http.createServer((req, res) => {
    if (req.url === '/sub') {
      res.end(subBody);
      return;
    }
    if (req.url === '/version') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ version: 'v1.19.35' }));
    }
    if (req.url === '/configs?force=true' && req.method === 'PUT') {
      reloadHits++;
      lastAuth = req.headers.authorization;
      res.statusCode = reloadCode;
      return res.end();
    }
    res.statusCode = 404;
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  subBody = subBody.replace('PORT', String(port));

  t.after(async () => {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const bin = path.join(dir, 'mihomo');
  execFileSync('cc', [path.join(repoRoot, 'server/test/mock-kernel.c'), '-DVERSION="v1.19.35"', '-o', bin]);
  const initialCfg = `mode: rule\nexternal-controller: 127.0.0.1:${port}\n`;
  await fs.writeFile(path.join(dir, 'config.yaml'), initialCfg);

  // Valid subscription: backed up & hot-reloaded via API
  const okRes = await runBash('sub_mhm.sh', [], {
    MIHOMO_DIR: dir,
    MIHOMO_LINK: `http://127.0.0.1:${port}/sub`,
  });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.equal(reloadHits, 1);
  assert.equal(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), subBody);
  assert.equal(await fs.readFile(path.join(dir, 'config.yaml.bak'), 'utf8'), initialCfg);

  const env = { MIHOMO_DIR: dir, MIHOMO_LINK: `http://127.0.0.1:${port}/sub` };
  const before = subBody;
  subBody = initialCfg;
  for (const code of [500, 200, 302]) {
    reloadCode = code;
    const failure = await runBash('sub_mhm.sh', [], env);
    assert.equal(failure.status, 1, failure.stdout);
    assert.doesNotMatch(failure.stdout, /Hot-reloaded/);
    assert.equal(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), before);
  }
  reloadCode = 204;
  let otherHits = 0;
  const other = http.createServer((_req, res) => { otherHits++; res.end(); });
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => { other.close(); });
  const otherPort = (other.address() as { port: number }).port;
  subBody = `mode: global\nexternal-controller: 127.0.0.1:${otherPort}\nsecret: new\n`;
  const rejected = await runBash('sub_mhm.sh', [], { ...env, MIHOMO_SECRET: 'original' });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Pin MIHOMO_API_URL/);
  assert.equal(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), before);
  const pinned = await runBash('sub_mhm.sh', [], { ...env, MIHOMO_SECRET: 'original', MIHOMO_API_URL: `http://127.0.0.1:${port}` });
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(lastAuth, 'Bearer original');
  await fs.writeFile(path.join(dir, 'config.yaml'), before);
  const unpinned = await runBash('sub_mhm.sh', [], env);
  assert.equal(unpinned.status, 0, unpinned.stderr);
  assert.equal(lastAuth, undefined);
  assert.equal(otherHits, 0);

  // Invalid subscription (mock-kernel rejects files containing "reject-config"): must NOT overwrite
  subBody = 'reject-config\n';
  const badRes = await runBash('sub_mhm.sh', [], {
    MIHOMO_DIR: dir,
    MIHOMO_LINK: `http://127.0.0.1:${port}/sub`,
  });
  assert.notEqual(badRes.status, 0);
  assert.match(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), /mode: global/);
});

test('update_mhm.sh upgrades with backup and supports safe --rollback', linux, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mihomo-sh-upd-'));
  const arch = os.arch() === 'arm64' ? 'arm64' : 'amd64';
  const v2Bin = path.join(dir, 'v2-src');
  execFileSync('cc', [path.join(repoRoot, 'server/test/mock-kernel.c'), '-DVERSION="v1.20.0"', '-o', v2Bin]);
  const v2Gz = gzipSync(await fs.readFile(v2Bin));
  await fs.unlink(v2Bin);

  let baseUrl = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/releases/latest') {
      res.statusCode = 302;
      res.setHeader('Location', `${baseUrl}/releases/tag/v1.20.0`);
      return res.end();
    }
    if (req.url === `/releases/download/v1.20.0/mihomo-linux-${arch}-v1.20.0.gz`) {
      res.setHeader('Content-Type', 'application/gzip');
      return res.end(v2Gz);
    }
    res.statusCode = 404;
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await runBash('run_mhm.sh', ['--stop'], { MIHOMO_DIR: dir });
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const bin = path.join(dir, 'mihomo');
  execFileSync('cc', [path.join(repoRoot, 'server/test/mock-kernel.c'), '-DVERSION="v1.19.35"', '-o', bin]);
  await fs.writeFile(path.join(dir, 'config.yaml'), 'mode: rule\n');

  const checkRes = await runBash('update_mhm.sh', ['--check'], {
    MIHOMO_DIR: dir,
    MIHOMO_RELEASES_URL: `${baseUrl}/releases`,
  });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /Update available: v1\.19\.35 -> v1\.20\.0/);

  const upRes = await runBash('update_mhm.sh', ['-y'], {
    MIHOMO_DIR: dir,
    MIHOMO_RELEASES_URL: `${baseUrl}/releases`,
  });
  assert.equal(upRes.status, 0, upRes.stderr);
  assert.match(execFileSync(bin, ['-v'], { encoding: 'utf8' }), /v1\.20\.0/);
  assert.match(execFileSync(path.join(dir, 'mihomo.bak'), ['-v'], { encoding: 'utf8' }), /v1\.19\.35/);

  const rbRes = await runBash('update_mhm.sh', ['--rollback'], { MIHOMO_DIR: dir });
  assert.equal(rbRes.status, 0, rbRes.stderr);
  assert.match(execFileSync(bin, ['-v'], { encoding: 'utf8' }), /v1\.19\.35/);
});
