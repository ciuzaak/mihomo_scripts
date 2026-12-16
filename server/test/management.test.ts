import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';

async function temp(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-control-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('git ignores arbitrary runtime data but includes project sources and tests', async (t) => {
  const dir = await temp(t);
  await fs.copyFile('../.gitignore', path.join(dir, '.gitignore'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  const code = ['server/src/ops/process.ts', 'server/test/mock-kernel.c', 'web/src/views/RulesView.tsx',
    'web/package-lock.json', 'studio.sh', '.gitignore', 'README.md'];
  for (const f of [...code, 'proxy_provider/nodes.yaml', 'custom/path/credentials.json', 'secret-file',
      '.mihomo-studio/runtime-flags.json', 'config.yaml.bak', 'socat.sh', 'server/.env', 'web/dist/index.html']) {
    await fs.mkdir(path.dirname(path.join(dir, f)), { recursive: true });
    if (f !== '.gitignore') await fs.writeFile(path.join(dir, f), '');
  }
  assert.deepEqual(git('ls-files', '--others', '--exclude-standard').trim().split('\n').sort(), code.sort());
});

test('non-Linux refuses to launch a detached kernel before touching files', async (t) => {
  const dir = await temp(t);
  delete process.env.HOST;
  const { config } = await import('../src/config.js');
  config.mihomoDir = dir;
  const { startMihomo, restartMihomo } = await import('../src/ops/process.js');
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    await assert.rejects(startMihomo(), /Linux/);
    await assert.rejects(restartMihomo({ flushCache: true }), /Linux/);
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

test('studio.sh refuses stale PID, mismatched start time and PID 0, then manages its own Node',
  { skip: process.platform !== 'linux', timeout: 20000 }, async (t) => {
    const dir = await temp(t);
    await fs.mkdir(path.join(dir, 'server/dist'), { recursive: true });
    await fs.mkdir(path.join(dir, 'web/dist'), { recursive: true });
    await fs.writeFile(path.join(dir, 'web/dist/index.html'), '');
    await fs.copyFile('../studio.sh', path.join(dir, 'studio.sh'));
    const pidfile = path.join(dir, '.mihomo-studio.pid');
    const script = path.join(dir, 'server/dist/index.js');
    await fs.writeFile(script, 'setInterval(() => {}, 1000)');
    const alias = path.join(dir, 'current');
    await fs.symlink(dir, alias, 'dir');
    const run = async (action: string, root = dir, port?: string) => (await promisify(execFile)('bash', [path.join(root, 'studio.sh'), action],
      { cwd: dir, timeout: 9000, env: { ...process.env, PORT: port } })).stdout;
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)']);
    const same = spawn(process.execPath, [script]);
    try {
      await Promise.all([once(other, 'spawn'), once(same, 'spawn')]);
      for (const record of [String(other.pid), same.pid + ' expired:0']) {
        await fs.writeFile(pidfile, record + '\n');
        await run('stop');
        await assert.rejects(fs.access(pidfile), { code: 'ENOENT' });
      }
      await fs.writeFile(pidfile, '0\n');
      assert.match(await run('status'), /未运行/);
      await fs.unlink(pidfile);
      assert.equal(other.signalCode, null);
      assert.equal(same.signalCode, null);
      const launches = await Promise.all([run('start-sandbox'), run('start-sandbox')]);
      assert.equal(launches.filter((out) => out.includes('已在 sandbox 模式下启动')).length, 1);
      assert.equal(launches.filter((out) => out.includes('已在 sandbox 模式运行')).length, 1);
      const managed = (await fs.readFile(pidfile, 'utf8')).split(' ')[0];
      assert.ok(launches.every((out) => out.includes('PID: ' + managed)));
      assert.match(await fs.readFile(pidfile, 'utf8'), /^\d+ [0-9a-f-]+:\d+\n$/);
      assert.match(await run('status'), /运行中/);
      assert.match(await run('status', dir, '9876'), /端口: 9099/);
      const running = await fs.readFile(pidfile, 'utf8');
      assert.match(await run('start-sandbox'), /sandbox/);
      await assert.rejects(run('start-prod'), /studio.sh stop/);
      assert.equal(await fs.readFile(pidfile, 'utf8'), running);
      await run('stop');
      assert.match(await run('start-prod', alias, '9199'), /端口: 9199/);
      assert.match(await run('status'), /端口: 9199/);
      assert.match(await run('status', alias, '9099'), /端口: 9199/);
      const physicalPid = (await fs.readFile(pidfile, 'utf8')).split(' ')[0];
      const argv = (await fs.readFile('/proc/' + physicalPid + '/cmdline', 'utf8')).split('\0');
      assert.equal(argv[1], script);
      await assert.rejects(run('start-sandbox'), /studio.sh stop/);
      await run('stop');
      // Before physical paths were recorded the old script used the alias.
      const legacy = spawn(process.execPath, [path.join(alias, 'server/dist/index.js')], { env: { ...process.env, PORT: '0' } });
      try {
        await once(legacy, 'spawn');
        await fs.writeFile(pidfile, legacy.pid + '\n');
        const status = await run('status');
        assert.match(status, /运行中/);
        assert.doesNotMatch(status, /端口/);
        const ended = once(legacy, 'exit');
        await run('stop');
        await ended;
      } finally {
        if (legacy.exitCode === null && !legacy.signalCode) legacy.kill();
      }
      assert.match(await run('status'), /未运行/);
    } finally {
      other.kill();
      same.kill();
      await run('stop').catch(() => {});
    }
  });
