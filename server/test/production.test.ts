import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { gzipSync } from 'node:zlib';

delete process.env.HOST;
const { config } = await import('../src/config.js');
const { findTargetMihomoPids, startMihomo, stopMihomo, getBinaryVersion } = await import('../src/ops/process.js');
const { registerOpsRoutes } = await import('../src/routes/opsRoutes.js');
const { saveConfigContent } = await import('../src/ops/configFile.js');
const { rollbackKernelBinary, runKernelUpdate } = await import('../src/ops/updater.js');
const linux = { skip: process.platform !== 'linux', timeout: 45000 };
const original = 'mode: rule\n';

async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-native-'));
  Object.assign(config, { mihomoDir: dir, opsMode: 'production', mihomoSecret: '', mihomoApiUrl: 'http://127.0.0.1:1' });
  t.after(async () => {
    await stopMihomo();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const bin = path.join(dir, 'mihomo');
  const file = path.join(dir, 'config.yaml');
  function compile(out: string, version: string) {
    execFileSync('cc', ['test/mock-kernel.c', `-DVERSION="${version}"`, '-o', out]);
  }
  compile(bin, 'v1.0.0');
  await fs.writeFile(file, original);
  return { bin, file, dir, compile };
}

test('exact native executable and -d directory only, ignore unrelated processes', linux, async (t) => {
  const { bin, dir } = await setup(t);
  const others = [
    spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)', bin, '-d', dir]),
    spawn(bin, ['-d', os.tmpdir(), dir], { cwd: dir }),
  ];
  t.after(() => { for (const child of others) child.kill(); });
  await Promise.all(others.map((child) => once(child, 'spawn')));
  const { pid } = await startMihomo();
  assert.deepEqual(await findTargetMihomoPids(), [pid]);
  await stopMihomo();
  assert.deepEqual(await findTargetMihomoPids(), []);
  for (const child of others) assert.equal(child.signalCode, null);
});

test('execute permission errors are caught and the service can start afterwards', linux, async (t) => {
  const { bin } = await setup(t);
  await fs.chmod(bin, 0o600);
  for (let i = 0; i < 3; i++) await assert.rejects(startMihomo, { code: 'EACCES' });
  await fs.chmod(bin, 0o700);
  assert.equal((await startMihomo()).started, true);
});

test('native validation before replacement and recovery after hot or cold failures', linux, async (t) => {
  const { file } = await setup(t);
  const { pid } = await startMihomo();
  await assert.rejects(saveConfigContent('mode: reject-config', { reloadMode: 'restart' }), /校验/);
  assert.deepEqual(await findTargetMihomoPids(), [pid]);
  const applied: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => {
    applied.push(await fs.readFile(file, 'utf8'));
    return new Response(null, { status: applied.length === 1 ? 400 : 204 });
  });
  await assert.rejects(saveConfigContent('mode: hot-failure', { reloadMode: 'hot' }), /已恢复/);
  assert.deepEqual(applied, ['mode: hot-failure', original]);
  await assert.rejects(saveConfigContent('mode: fail-start', { reloadMode: 'restart' }), /已恢复/);
  await assert.rejects(saveConfigContent('mode: late-failure', { reloadMode: 'restart' }), /已恢复/);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal((await findTargetMihomoPids()).length, 1);
});

test('an HTML login page or redirect is never a successful production reload', linux, async (t) => {
  const { file, dir } = await setup(t);
  const prefs = path.join(dir, '.mihomo-studio', 'runtime-flags.json');
  await fs.mkdir(path.dirname(prefs));
  const saved = '{"defaults":{"ipv6":true},"overrides":{}}';
  await fs.writeFile(prefs, saved);
  await fs.writeFile(file + '.bak', 'mode: direct');
  const responses = [
    new Response('<html>Login</html>', { headers: { 'content-type': 'text/html' } }),
    Response.redirect('https://example.invalid/login', 303),
  ];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error');
    return ++calls % 2 === 1 ? responses.shift()! : new Response(null, { status: 204 });
  });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(saveConfigContent('mode: global', {
      reloadMode: 'hot', prefs: { defaults: {}, overrides: {} },
    }), /已恢复原配置/);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    assert.equal(await fs.readFile(file + '.bak', 'utf8'), 'mode: direct');
    assert.equal(await fs.readFile(prefs, 'utf8'), saved);
  }
  assert.equal(calls, 4);
});

test('a configured controller must become ready before start succeeds', linux, async (t) => {
  const { file } = await setup(t);
  await fs.writeFile(file, 'external-controller: 127.0.0.1:1\n');
  let probes = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++probes === 1) throw new Error('not yet listening');
    if (probes === 2) return Response.json({ version: 'v2.0.0' });
    return Response.json({ version: '1.0.0' });
  });
  await startMihomo();
  assert.equal(probes, 3);
});

test('manual restart preflights both flush modes before stopping or deleting caches', linux, async (t) => {
  const { file, dir } = await setup(t);
  const app = Fastify();
  registerOpsRoutes(app);
  t.after(() => app.close());
  await fs.writeFile(file, 'external-controller: 127.0.0.1:1\n');
  const cache = path.join(dir, 'ASN.mmdb');
  await fs.writeFile(cache, 'original cache');
  let reachable = true;
  t.mock.method(globalThis, 'fetch', async () => {
    if (!reachable) throw new Error('offline');
    return Response.json({ version: 'v1.0.0' });
  });
  const { pid } = await startMihomo();
  reachable = false;
  for (const flushCache of [false, true]) {
    const res = await app.inject({ method: 'POST', url: '/api/ops/restart', payload: { flushCache } });
    assert.ok(res.statusCode >= 400);
    assert.match(res.json().message, /保留原进程/);
    assert.deepEqual(await findTargetMihomoPids(), [pid]);
    assert.equal(await fs.readFile(cache, 'utf8'), 'original cache');
  }
  reachable = true;
  await fs.writeFile(file, 'mode: reject-config\n');
  for (const flushCache of [false, true]) {
    const res = await app.inject({ method: 'POST', url: '/api/ops/restart', payload: { flushCache } });
    assert.ok(res.statusCode >= 400);
    assert.match(res.json().message, /校验/);
    assert.deepEqual(await findTargetMihomoPids(), [pid]);
    assert.equal(await fs.readFile(cache, 'utf8'), 'original cache');
  }
  await fs.writeFile(file, 'external-controller: 127.0.0.1:1\n');
  const success = await app.inject({ method: 'POST', url: '/api/ops/restart', payload: { flushCache: true } });
  assert.equal(success.statusCode, 200);
  assert.deepEqual(success.json().removedCache, ['ASN.mmdb']);
  assert.notEqual(success.json().pid, pid);
});

test('reject stale controllers before stopping; retain restored PID if API goes offline during recovery',
  { ...linux, timeout: 75000 }, async (t) => {
    const { dir, file, compile } = await setup(t);
    const candidate = path.join(dir, 'v2');
    compile(candidate, 'v2.0.0');
    const archive = gzipSync(await fs.readFile(candidate));
    await fs.writeFile(file, 'external-controller: 127.0.0.1:1\n');
    let version = 'v1.0.0';
    let goOffline = false;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (!url.endsWith('/version')) return new Response(archive);
      if (!version) throw new Error('offline');
      const current = version;
      if (goOffline) version = '';
      return Response.json({ version: current });
    });
    const { pid } = await startMihomo();
    const events: { stage: string; message: string }[] = [];
    const install = () => runKernelUpdate((event) => events.push(event), 'v2.0.0');
    for (version of ['', 'v9.0.0']) {
      await install();
      assert.equal(events.at(-1)?.stage, 'error');
      assert.match(events.at(-1)!.message, /保留原进程/);
      assert.deepEqual(await findTargetMihomoPids(), [pid]);
    }
    version = 'v1.0.0';
    goOffline = true;
    await install();
    assert.equal(events.at(-1)?.stage, 'error');
    assert.match(events.at(-1)!.message, /原进程已恢复/);
    assert.equal(await getBinaryVersion(), 'v1.0.0');
    assert.equal((await findTargetMihomoPids()).length, 1);
    assert.ok(!events.some((event) => event.stage === 'done'));
  });

test('failed backup, upgrade and rollback preserve the working kernel, only success emits done', linux, async (t) => {
  const { bin, dir, compile } = await setup(t);
  const backup = bin + '.bak';
  const candidate = path.join(dir, 'candidate');
  let archive: Buffer;
  t.mock.method(globalThis, 'fetch', async () => new Response(archive));
  const update = async (version: string) => {
    compile(candidate, version);
    archive = gzipSync(await fs.readFile(candidate));
    const stages: string[] = [];
    await runKernelUpdate((e) => stages.push(e.stage), version);
    return stages;
  };
  const { pid } = await startMihomo();
  await fs.mkdir(backup);
  assert.equal((await update('v2.0.0')).at(-1), 'error');
  assert.deepEqual(await findTargetMihomoPids(), [pid]);
  await fs.rmdir(backup);
  const failed = await update('v3.0.0');
  assert.equal(failed.at(-1), 'error');
  assert.ok(!failed.includes('done'));
  assert.equal(await getBinaryVersion(), 'v1.0.0');
  assert.equal((await findTargetMihomoPids()).length, 1);
  assert.equal((await update('v2.0.0')).at(-1), 'done');
  assert.equal(await getBinaryVersion(), 'v2.0.0');
  assert.equal(await getBinaryVersion(backup), 'v1.0.0');
  assert.equal((await update('v2.0.0')).at(-1), 'done');
  assert.equal(await getBinaryVersion(backup), 'v1.0.0');
  const lateFailure = await update('v4.0.0');
  assert.equal(lateFailure.at(-1), 'error');
  assert.ok(!lateFailure.includes('done'));
  assert.equal(await getBinaryVersion(backup), 'v1.0.0');
  assert.equal(await getBinaryVersion(), 'v2.0.0');
  compile(backup, 'v3.0.0');
  await assert.rejects(rollbackKernelBinary(), /已恢复/);
  assert.equal(await getBinaryVersion(), 'v2.0.0');
  assert.equal((await findTargetMihomoPids()).length, 1);
  assert.equal((await fs.readdir(dir)).filter((x) => x.startsWith('.mihomo-update-')).length, 0);
});
