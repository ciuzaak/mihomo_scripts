import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import yaml from 'js-yaml';

delete process.env.HOST;
const { config } = await import('../src/config.js');
const { applyFlags, preferencesPath, readPreferences } = await import('../src/ops/runtimeFlags.js');
const { saveConfigContent, updateRuntimeFlags, previewConfigBackup, restoreConfigBackup } = await import('../src/ops/configFile.js');
const { registerOpsRoutes } = await import('../src/routes/opsRoutes.js');
const { previewSubscriptionUpdate, applySubscriptionUpdate } = await import('../src/ops/subscription.js');

const baseline = '# my config\nallow-lan: true # access\nipv6: true\ndns:\n  ipv6: true\nmode: rule\n';
const target = { url: 'https://example.invalid/settings' };
const changes = { 'allow-lan': false, ipv6: false, 'unified-delay': true, 'tcp-concurrent': true };

async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-prefs-'));
  Object.assign(config, { opsMode: 'sandbox', readOnlyProxy: true, mihomoDir: dir, mihomoLink: '' });
  const file = path.join(dir, 'config.yaml');
  await fs.writeFile(file, baseline);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, file, read: () => fs.readFile(file, 'utf8') };
}

function gateway(t: TestContext) {
  const app = Fastify();
  registerOpsRoutes(app);
  t.after(() => app.close());
  const url = '/api/ops/runtime-flags';
  return {
    get: async () => (await app.inject(url)).json(),
    patch: (payload: object) => app.inject({ method: 'PATCH', url, payload }),
  };
}

test('only root booleans change, including CRLF, comments, nested settings and absent keys', () => {
  for (const text of [baseline, baseline.replaceAll('\n', '\r\n')]) {
    const next = applyFlags(text, changes);
    assert.equal(next, text.replace('allow-lan: true', 'allow-lan: false').replace('ipv6: true', 'ipv6: false')
      .replace('allow-lan:', ['unified-delay: true', 'tcp-concurrent: true', 'allow-lan:'].join(text.includes('\r') ? '\r\n' : '\n')));
    assert.equal(applyFlags(next, { ...changes, ipv6: true, 'allow-lan': true,
      'unified-delay': null, 'tcp-concurrent': null }), text);
  }
  const indented = '---\n  mode: direct\n  dns: {ipv6: true}\n...\n';
  assert.equal(applyFlags(applyFlags(indented, changes), {
    'allow-lan': null, ipv6: null, 'unified-delay': null, 'tcp-concurrent': null,
  }), indented);
  const flow = applyFlags('{ipv6: true, dns: {ipv6: true}}', { ipv6: false });
  assert.deepEqual(yaml.load(flow), { ipv6: false, dns: { ipv6: true } });
  assert.throws(() => applyFlags('ipv6: &flag true\ndns: {ipv6: *flag}', { ipv6: false }));
});

test('persist without touching upstream, reload from disk and reset one or all overrides', async (t) => {
  const { read } = await setup(t);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  const first = gateway(t);
  assert.deepEqual((await first.get()).overrides, {});
  assert.equal(await readPreferences(), null);
  assert.equal((await first.patch(changes)).statusCode, 200);
  const next = gateway(t);
  const state = await next.get();
  assert.deepEqual(state.overrides, changes);
  assert.deepEqual(state.values, changes);
  assert.equal((await next.patch({ ipv6: null })).json().values.ipv6, true);
  assert.equal((await next.get()).values['allow-lan'], false);
  assert.equal((await next.patch({ 'allow-lan': null, 'tcp-concurrent': null, 'unified-delay': null })).statusCode, 200);
  assert.deepEqual((await next.get()).overrides, {});
  assert.equal(await read(), baseline);
});

test('preview and apply the same merged content, track new defaults only after success', async (t) => {
  const { read } = await setup(t);
  let raw = 'mode: global\nallow-lan: false\nipv6: true\ndns: {ipv6: true}\n';
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  await updateRuntimeFlags(changes);
  const first = await previewSubscriptionUpdate(target);
  assert.doesNotMatch(first.diff.patch, /^\+ipv6: true/m);
  assert.equal((await readPreferences())?.defaults['allow-lan'], true);
  raw = raw.replace('allow-lan: false', 'allow-lan: true');
  await assert.rejects(applySubscriptionUpdate({ ...target, digest: first.digest }), /重新预览/);
  raw = raw.replace('allow-lan: true', 'allow-lan: false');
  const preview = await previewSubscriptionUpdate(target);
  await applySubscriptionUpdate({ ...target, digest: preview.digest });
  assert.equal(await read(), applyFlags(raw, changes));
  assert.equal((await readPreferences())?.defaults['allow-lan'], false);
  const result = await updateRuntimeFlags({ 'allow-lan': null, ipv6: null, 'unified-delay': null, 'tcp-concurrent': null });
  assert.deepEqual(result.overrides, {});
  assert.equal(await read(), raw);
  raw = 'mode: direct\nipv6: false\n';
  await applySubscriptionUpdate({ ...target, digest: (await previewSubscriptionUpdate(target)).digest });
  assert.equal(await read(), raw);
});

test('preview expires even when only the pin changed, not the YAML bytes', async (t) => {
  const { read } = await setup(t);
  t.mock.method(globalThis, 'fetch', async () => new Response('mode: global\n'));
  const { digest } = await previewSubscriptionUpdate(target);
  await updateRuntimeFlags({ ipv6: true });
  assert.equal(await read(), baseline);
  await assert.rejects(applySubscriptionUpdate({ ...target, digest }), /重新预览/);
});

test('failed subscription reload does not replace overrides or the reset baseline', async (t) => {
  const { dir, read } = await setup(t);
  const before = await updateRuntimeFlags({ ipv6: false });
  const prev = await read();
  t.mock.method(globalThis, 'fetch', async () => new Response('mode: global\nipv6: false\n'));
  const { digest } = await previewSubscriptionUpdate(target);
  await fs.mkdir(path.join(dir, 'runtime.log'));
  await assert.rejects(applySubscriptionUpdate({ ...target, digest }), /配置应用失败/);
  assert.equal(await read(), prev);
  assert.deepEqual(await gateway(t).get(), before);
});

test('editor auto-syncs modified pinned flags while backup restore keeps active pins', async (t) => {
  const { read } = await setup(t);
  await updateRuntimeFlags({ ipv6: false });
  const saved = await saveConfigContent(baseline, { backupLabel: 'editor' });
  assert.deepEqual(saved.syncedFlags, ['ipv6']);
  assert.equal((await readPreferences())?.overrides.ipv6, true);
  assert.equal(await read(), baseline);

  await updateRuntimeFlags({ ipv6: false });
  await restoreConfigBackup('config.yaml.bak', (await previewConfigBackup('config.yaml.bak')).digest, 'none');
  assert.equal(await read(), applyFlags(baseline, { ipv6: false }));
});

test('invalid settings, production read-only mode and corrupt preference files fail closed', async (t) => {
  const { read } = await setup(t);
  const app = gateway(t);
  for (const body of [{}, [], { secret: true }, { ipv6: 'false' }, { ipv6: 1 }, { 'allow-lan': false, mode: true }]) {
    assert.equal((await app.patch(body)).statusCode, 400);
  }
  config.opsMode = 'production';
  assert.equal((await app.patch(changes)).statusCode, 403);
  config.opsMode = 'sandbox';
  await fs.mkdir(path.dirname(preferencesPath()), { recursive: true });
  await fs.writeFile(preferencesPath(), '{"defaults":{},"overrides":{"port":true}}');
  assert.equal((await app.patch(changes)).statusCode, 400);
  assert.equal(await read(), baseline);
});

test('kernel verification failure restores both disk and live value', { skip: process.platform !== 'linux' }, async (t) => {
  const { dir, read } = await setup(t);
  config.opsMode = 'production';
  config.readOnlyProxy = false;
  await fs.writeFile(path.join(dir, 'mihomo'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const patches: object[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, req: RequestInit) => {
    if (req.method === 'PATCH') patches.push(JSON.parse(String(req.body)));
    return Response.json({ ipv6: true });
  });
  await assert.rejects(updateRuntimeFlags({ ipv6: false }), /内核未应用/);
  assert.deepEqual(patches, [{ ipv6: false }, { ipv6: true }]);
  assert.equal(await read(), baseline);
  assert.equal(await readPreferences(), null);
});
