// Opt-in integration test. Only run the copy in a private temp dir, with
// no proxy ports, a random loopback REST port and no external providers.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import Fastify from 'fastify';

const binary = process.env.MIHOMO_TEST_BINARY;
test('real kernel: pin all flags, restart, update through Studio and CLI, reset and restart',
  { skip: !binary || process.platform !== 'linux', timeout: 65000 }, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-standalone-'));
    const getPort = net.createServer().listen(0, '127.0.0.1');
    await once(getPort, 'listening');
    const { port } = getPort.address() as net.AddressInfo;
    await new Promise<void>((resolve) => getPort.close(() => resolve()));
    const key = randomUUID();
    const api = 'http://127.0.0.1:' + port;
    const core = path.join(dir, 'mihomo');
    const file = path.join(dir, 'config.yaml');
    const header = `external-controller: 127.0.0.1:${port}\nsecret: "${key}"\nmode: direct\nrules: []\n`;
    await fs.copyFile(binary!, core);
    await fs.chmod(core, 0o700);
    await fs.writeFile(file, header + 'allow-lan: true\nipv6: true\n');
    const env = { HOST: '127.0.0.1', OPS_MODE: 'production', READ_ONLY_PROXY: 'false',
      MIHOMO_API_URL: api, MIHOMO_DIR: dir, MIHOMO_SECRET: key, MIHOMO_LINK: '' };
    Object.assign(process.env, env);
    const { startMihomo, stopMihomo, restartMihomo, findTargetMihomoPids } = await import('../src/ops/process.js');
    const { registerOpsRoutes } = await import('../src/routes/opsRoutes.js');
    const app = Fastify();
    registerOpsRoutes(app);
    let source = header + 'ipv6: false\nallow-lan: false\n';
    const subscription = http.createServer((_req, res) => res.end(source)).listen(0, '127.0.0.1');
    await once(subscription, 'listening');
    const url = 'http://127.0.0.1:' + (subscription.address() as net.AddressInfo).port;
    t.after(async () => {
      subscription.close();
      await app.close();
      await stopMihomo();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const flags = { 'allow-lan': false, ipv6: false, 'unified-delay': true, 'tcp-concurrent': true };
    async function verify(expected: typeof flags) {
      const res = await fetch(api + '/configs', { headers: { Authorization: 'Bearer ' + key } });
      assert.ok(res.ok);
      const live = await res.json() as Record<string, boolean>;
      for (const [name, value] of Object.entries(expected)) assert.equal(live[name], value, name);
    }
    async function update(changes: object) {
      const res = await app.inject({ method: 'PATCH', url: '/api/ops/runtime-flags', payload: changes });
      assert.equal(res.statusCode, 200, res.json().error);
      return res.json();
    }
    const { pid } = await startMihomo();
    for (const [name, value] of Object.entries(flags)) await update({ [name]: value });
    await verify(flags);
    assert.deepEqual(await findTargetMihomoPids(), [pid]);
    await restartMihomo();
    await verify(flags);
    const preview = await app.inject({ method: 'POST', url: '/api/ops/subscriptions/preview', payload: { url } });
    assert.equal(preview.statusCode, 200);
    const applied = await app.inject({ method: 'POST', url: '/api/ops/subscriptions/apply',
      payload: { url, digest: preview.json().digest } });
    assert.equal(applied.statusCode, 200, applied.json().error);
    await verify(flags);
    const state = await update({ ipv6: null });
    assert.equal(state.values.ipv6, false);
    assert.equal(state.overrides.ipv6, undefined);
    await verify(flags);

    // Test the CLI only when its separate entry point has been built.
    await fs.access('dist/applySubscription.js');
    await fs.access(path.join(dir, '.mihomo-studio/runtime-flags.json'));
    source = header + 'allow-lan: true\n';
    const tools = path.join(dir, 'tools');
    await fs.mkdir(tools);
    // Even if the legacy script were selected by mistake, never invoke global pkill.
    await fs.writeFile(path.join(tools, 'pkill'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    await promisify(execFile)('bash', ['../sub_mhm.sh'], {
      env: { ...process.env, ...env, MIHOMO_LINK: url, PATH: tools + ':' + process.env.PATH },
      timeout: 20000,
    });
    await verify({ ...flags, ipv6: true });
    assert.deepEqual((await update({ 'allow-lan': null, 'unified-delay': null, 'tcp-concurrent': null })).overrides, {});
    const restored = { ...flags, 'allow-lan': true, ipv6: true, 'unified-delay': false, 'tcp-concurrent': false };
    await verify(restored);
    assert.ok((await fs.readFile(file, 'utf8')) === source);
    await restartMihomo();
    await verify(restored);
  });
