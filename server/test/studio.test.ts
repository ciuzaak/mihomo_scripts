import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket, { WebSocketServer } from 'ws';

delete process.env.HOST;
delete process.env.PANEL_SECRET;
const { config, getStudioDataDir } = await import('../src/config.js');
const { registerAuthRoutes } = await import('../src/auth.js');
const { registerOpsRoutes } = await import('../src/routes/opsRoutes.js');
const { registerMihomoProxy, computeProxyTimeoutMs } = await import('../src/proxy.js');
const { ensureSandboxInitialized, mockVersion } = await import('../src/ops/sandbox.js');
const { flushCacheFiles, getProcessStatus, readRuntimeLogTail, stopMihomo } = await import('../src/ops/process.js');
const { matchRouteLocally } = await import('../src/ops/routeLab.js');
const { saveConfigContent, previewConfigBackup, restoreConfigBackup } = await import('../src/ops/configFile.js');
const subs = await import('../src/ops/subscription.js');
const linux = process.platform === 'linux';

async function setup(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-test-'));
  Object.assign(config, {
    opsMode: 'sandbox', mihomoDir: dir, mihomoLink: '', mihomoSecret: '',
    panelSecret: '', readOnlyProxy: true,
  });
  t.after(async () => {
    if (linux) await stopMihomo();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function gateway(t: TestContext) {
  const app = Fastify();
  await app.register(websocket);
  registerAuthRoutes(app);
  registerMihomoProxy(app);
  registerOpsRoutes(app);
  t.after(async () => { await app.close(); });
  return app;
}

test('default bind is private, remote bind requires a secret', async (t) => {
  await setup(t);
  assert.equal(config.host, '127.0.0.1');
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/config.ts'], {
    encoding: 'utf8', env: { ...process.env, HOST: '0.0.0.0', PANEL_SECRET: ' ' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PANEL_SECRET/);
  const app = await gateway(t);
  assert.equal((await app.inject({ url: '/api/ops/config', headers: { host: 'example.invalid' } })).statusCode, 403);
});

test('reject foreign origins and URL credentials, accept HttpOnly cookie and explicit bearer', async (t) => {
  await setup(t);
  config.panelSecret = 'example-test';
  const app = await gateway(t);
  const url = '/api/ops/config';
  const login = await app.inject({
    method: 'POST', url: '/api/auth/login', payload: { secret: config.panelSecret },
    headers: { origin: 'http://localhost:5173', host: 'localhost:5173' },
  });
  assert.equal(login.statusCode, 200);
  assert.deepEqual(login.json(), { ok: true });
  const header = String(login.headers['set-cookie']);
  assert.match(header, /HttpOnly/);
  const cookie = header.split(';')[0];
  for (const token of [config.panelSecret, cookie.split('=')[1]]) {
    assert.equal((await app.inject(`${url}?token=${token}`)).statusCode, 401);
  }
  const foreign = await app.inject({ url, headers: { cookie, origin: 'https://example.invalid' } });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.headers['access-control-allow-origin'], undefined);
  assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 200);
  assert.equal((await app.inject({ url, headers: { authorization: 'Bearer example-test' } })).statusCode, 200);
  const denied = await app.inject({ method: 'PATCH', url: '/mihomo/configs', headers: { cookie }, payload: {} });
  assert.equal(denied.statusCode, 403);
});

test('stale browser instance cannot mutate a new server at the same address', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const app = await gateway(t);
  const { instanceId } = (await app.inject('/api/auth/status')).json();
  assert.ok(instanceId);
  const { digest: baseDigest } = (await app.inject('/api/ops/config')).json();
  const save = (id: string) => app.inject({
    method: 'PUT', url: '/api/ops/config', payload: { content: 'mode: direct', baseDigest },
    headers: { origin: 'http://localhost:5173', host: 'localhost:5173', 'x-studio-instance': id },
  });
  const stale = await save('previous-server');
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().instanceChanged, true);
  assert.match(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), /mode: rule/);
  assert.equal((await save(instanceId)).statusCode, 200);
});

test('WS bridge survives missing and abnormal upstream close codes', { timeout: 12000 }, async (t) => {
  await setup(t);
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  config.mihomoApiUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
  const app = await gateway(t);
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  for (const code of [1005, 1006, 1000]) {
    upstream.once('connection', (ws) => {
      if (code === 1006) ws.terminate();
      else if (code === 1005) ws.close();
      else ws.close(code, 'ok');
    });
    const client = new WebSocket(origin.replace('http:', 'ws:') + '/mihomo/traffic', { origin });
    const [closed] = await once(client, 'close');
    assert.equal(closed, code === 1006 ? 1011 : code);
    assert.equal((await fetch(origin + '/api/auth/status')).status, 200);
  }
});

test('REST and WebSocket proxy preserve the configured upstream path prefix', async (t) => {
  await setup(t);
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  t.after(() => upstream.close());
  config.mihomoApiUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/edge/core`;
  const app = await gateway(t);
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(url);
    return Response.json({ version: 'v1' });
  });
  assert.equal((await app.inject('/mihomo/version?token=unused&x=1')).statusCode, 200);
  assert.deepEqual(paths, [config.mihomoApiUrl + '/version?x=1']);
  const snapshot = await app.inject('/mihomo/connections');
  assert.equal(snapshot.statusCode, 200);
  assert.equal(paths.at(-1), config.mihomoApiUrl + '/connections');
  upstream.once('connection', (socket, req) => socket.send(req.url!));
  const client = new WebSocket(origin.replace('http:', 'ws:') + '/mihomo/logs?level=info&token=unused', { origin });
  try {
    const [message] = await once(client, 'message');
    assert.equal(message.toString(), '/edge/core/logs?level=info');
  } finally { client.close(); }
});

test('the REST timeout covers a stalled JSON body, including a connection snapshot',
  { timeout: 20000 }, async (t) => {
    await setup(t);
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{"partial":');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    config.mihomoApiUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const app = await gateway(t);
    const results = await Promise.all(['/mihomo/proxies', '/mihomo/connections'].map((url) => app.inject(url)));
    for (const response of results) {
      assert.equal(response.statusCode, 502);
      assert.equal(response.json().upstreamError, true);
    }
  });

test('refuse a pre-populated unknown sandbox executable or a linked directory', async (t) => {
  const dir = await setup(t);
  await fs.writeFile(path.join(dir, 'mihomo'), '#!/bin/bash\nexit 0\n', { mode: 0o700 });
  await assert.rejects(ensureSandboxInitialized, /沙箱程序/);
  if (linux) {
    await fs.chmod(dir, 0o755);
    await assert.rejects(ensureSandboxInitialized, /0700/);
    await fs.chmod(dir, 0o700);
    await fs.symlink(dir, path.join(dir, 'alias'));
    config.mihomoDir = path.join(dir, 'alias');
    await assert.rejects(ensureSandboxInitialized, /0700/);
    config.mihomoDir = dir;
  }
});

test('backup failure aborts the save, failed reload restores the original file', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const file = path.join(dir, 'config.yaml');
  const original = await fs.readFile(file, 'utf8');
  const legacy = file + '.bak';
  await fs.mkdir(legacy);
  await assert.rejects(saveConfigContent('mode: global'));
  assert.equal(await fs.readFile(file, 'utf8'), original);
  await fs.rmdir(legacy);
  const log = path.join(dir, 'runtime.log');
  await fs.unlink(log);
  await fs.mkdir(log);
  await assert.rejects(saveConfigContent('mode: global', { reloadMode: 'hot' }), /应用失败/);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal(await fs.readFile(legacy, 'utf8'), original);
  assert.ok(!(await fs.readdir(dir)).some((f) => f.includes('.tmp-')));
});

test('failed restore preserves the only CLI backup and even the oldest retained snapshot', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const file = path.join(dir, 'config.yaml');
  const original = await fs.readFile(file, 'utf8');
  const backup = 'mode: direct\n';
  await fs.writeFile(file + '.bak', backup);
  const log = path.join(dir, 'runtime.log');
  await fs.unlink(log);
  await fs.mkdir(log);
  await assert.rejects(restoreConfigBackup('config.yaml.bak', (await previewConfigBackup('config.yaml.bak')).digest), /应用失败/);
  assert.equal(await fs.readFile(file + '.bak', 'utf8'), backup);
  const snapshots = path.join(getStudioDataDir(), 'backups');
  for (let n = 0; n < 20; n++) await fs.writeFile(path.join(snapshots, 'config-0' + n + '.yaml'), backup);
  await assert.rejects(restoreConfigBackup('config-00.yaml', (await previewConfigBackup('config-00.yaml')).digest), /应用失败/);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal(await fs.readFile(path.join(snapshots, 'config-00.yaml'), 'utf8'), backup);
  assert.equal((await fs.readdir(snapshots)).length, 20);
  await restoreConfigBackup('config.yaml.bak', (await previewConfigBackup('config.yaml.bak')).digest, 'none');
  assert.equal(await fs.readFile(file, 'utf8'), backup);
  assert.equal(await fs.readFile(file + '.bak', 'utf8'), original);
  assert.equal((await fs.readdir(snapshots)).length, 20);
});

test('restore rejects a changed source or changed destination and requires a current preview', async (t) => {
  const dir = await setup(t);
  const file = path.join(dir, 'config.yaml');
  await fs.writeFile(file, 'mode: global');
  await fs.writeFile(file + '.bak', 'mode: rule');
  const app = await gateway(t);
  const url = '/api/ops/config/backups/config.yaml.bak';
  const preview = async () => (await app.inject(url + '/diff')).json().digest;
  const restore = (digest?: string) => app.inject({ method: 'POST', url: url + '/restore',
    payload: { digest, reloadMode: 'none' } });
  assert.equal((await restore()).statusCode, 428);
  const a = await preview();
  await fs.writeFile(file + '.bak', 'mode: direct');
  assert.equal((await restore(a)).statusCode, 409);
  const b = await preview();
  await fs.writeFile(file, 'mode: rule');
  assert.equal((await restore(b)).statusCode, 409);
  assert.equal(await fs.readFile(file, 'utf8'), 'mode: rule');
  assert.equal((await restore(await preview())).statusCode, 200);
  assert.equal(await fs.readFile(file, 'utf8'), 'mode: direct');
});

test('editor requires a fresh digest and cannot overwrite a subscription from another tab', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const app = await gateway(t);
  const url = '/api/ops/config';
  const put = (baseDigest?: string) => app.inject({ method: 'PUT', url,
    payload: { baseDigest, content: 'mode: direct', reloadMode: 'none' } });
  const before = (await app.inject(url)).json();
  assert.equal((await put()).statusCode, 428);
  t.mock.method(globalThis, 'fetch', async () => new Response('mode: global'));
  const target = { url: 'https://example.invalid/profile' };
  const { digest } = await subs.previewSubscriptionUpdate(target);
  await subs.applySubscriptionUpdate({ ...target, digest }, 'none');
  assert.equal((await put(before.digest)).statusCode, 409);
  assert.equal(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), 'mode: global');
  const latest = (await app.inject(url)).json();
  assert.equal((await put(latest.digest)).statusCode, 200);
  assert.equal((await put(latest.digest)).statusCode, 409);
});

test('env subscription rotation and clearing migrate duplicate credentials without dropping manual entries', async (t) => {
  await setup(t);
  await ensureSandboxInitialized();
  const store = path.join(getStudioDataDir(), 'subscriptions.json');
  const user = { id: 'user', url: 'https://example.invalid/manual' };
  await fs.writeFile(store, JSON.stringify([user, { id: 'env-default', url: 'old1' }, { fromEnv: true, url: 'old2' }]));
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    return new Response('mode: rule');
  });
  for (const key of ['a', 'b', 'a', '']) {
    config.mihomoLink = key ? 'https://example.invalid/?secret=' + key : '';
    const list = await subs.listSubscriptions();
    assert.equal(list.filter((i) => i.fromEnv).length, key ? 1 : 0);
    if (key) {
      await subs.previewSubscriptionUpdate({ id: 'env-default' });
      assert.equal(urls.at(-1), config.mihomoLink);
    }
    assert.deepEqual(JSON.parse(await fs.readFile(store, 'utf8')), [user]);
  }
});

test('subscription supports direct one-click apply, edit, and verified preview digest', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const url = 'https://example.invalid/test';
  const file = path.join(dir, 'config.yaml');
  let content = 'mode: rule';
  t.mock.method(globalThis, 'fetch', async () => new Response(content));

  // Direct one-click apply without requiring a preview digest first
  await subs.applySubscriptionUpdate({ url });
  assert.equal(await fs.readFile(file, 'utf8'), content);

  // Edit existing subscription name & URL
  const added = await subs.addSubscription('Primary', url);
  const edited = await subs.updateSubscription(added.id, 'Primary Renamed', 'https://example.invalid/v2');
  assert.equal(edited.name, 'Primary Renamed');
  assert.equal(edited.url, 'https://example.invalid/v2');

  // If a preview digest IS provided, stale content/config still fails verification
  const { digest } = await subs.previewSubscriptionUpdate({ url });
  content = 'mode: global';
  await assert.rejects(subs.applySubscriptionUpdate({ url, digest }), /重新预览/);
  assert.equal(await fs.readFile(file, 'utf8'), 'mode: rule');
  const old = await subs.previewSubscriptionUpdate({ url });
  await assert.rejects(subs.applySubscriptionUpdate({ url: url + '-different', digest: old.digest }), /重新预览/);
  await saveConfigContent('mode: direct');
  await assert.rejects(subs.applySubscriptionUpdate({ url, digest: old.digest }), /重新预览/);
  assert.equal(await fs.readFile(file, 'utf8'), 'mode: direct');
  const fresh = await subs.previewSubscriptionUpdate({ url });
  await subs.applySubscriptionUpdate({ url, digest: fresh.digest });
  assert.equal(await fs.readFile(file, 'utf8'), content);
});

test('proxy timeout scales for geo/provider endpoints, dataFiles reports real files, and Route Lab matches local rule-sets', async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();

  // Timeout scaling
  assert.equal(computeProxyTimeoutMs('/mihomo/configs/geo'), 120_000);
  assert.equal(computeProxyTimeoutMs('/mihomo/upgrade/geo'), 120_000);
  assert.equal(computeProxyTimeoutMs('/mihomo/providers/rules/Google'), 120_000);
  assert.equal(computeProxyTimeoutMs('/mihomo/proxies/Node/delay?timeout=15000'), 25_000);
  assert.equal(computeProxyTimeoutMs('/mihomo/configs'), 12_000);

  // Local rule-set and Country.mmdb inspection + flush
  const crypto = await import('node:crypto');
  const ruleUrl = 'https://example.invalid/rules/google.list';
  const hash = crypto.createHash('md5').update(ruleUrl).digest('hex');
  await fs.mkdir(path.join(dir, 'rules'), { recursive: true });
  await fs.writeFile(path.join(dir, 'rules', hash), 'DOMAIN-SUFFIX,google.com\nDOMAIN,gemini.google\n');
  await fs.writeFile(path.join(dir, 'Country.mmdb'), 'dummy-mmdb');
  await fs.writeFile(
    path.join(dir, 'config.yaml'),
    `mode: rule\nrule-providers:\n  Google:\n    type: http\n    behavior: classical\n    format: text\n    url: ${ruleUrl}\n`,
  );

  const status = await getProcessStatus();
  const rulesEntry = status.dataFiles.find((d) => d.name === 'rules');
  const mmdbEntry = status.dataFiles.find((d) => d.name === 'Country.mmdb');
  assert.equal(rulesEntry?.exists, true);
  assert.equal(rulesEntry?.fileCount, 1);
  assert.equal(mmdbEntry?.exists, true);

  const matchRes = await matchRouteLocally(
    'mail.google.com',
    [
      { type: 'GEOIP', payload: 'LAN', proxy: 'DIRECT' },
      { type: 'RuleSet', payload: 'Google', proxy: 'Proxy' },
      { type: 'MATCH', payload: '', proxy: 'DIRECT' },
    ],
  );
  assert.equal(matchRes.matchedRule?.type, 'RuleSet');
  assert.equal(matchRes.matchedRule?.payload, 'Google');
  assert.match(matchRes.matchedSubRule || '', /DOMAIN-SUFFIX,google\.com/);
  assert.equal(matchRes.unresolvedBeforeMatch.length, 1);

  const custom = path.join(dir, 'rules', 'custom.yaml');
  await fs.writeFile(custom, 'payload: []');
  await fs.appendFile(path.join(dir, 'config.yaml'), '  Local:\n    type: file\n    path: ./rules/custom.yaml\n');
  const flushed = await flushCacheFiles();
  assert.ok(flushed.removed.includes(`rules/${hash}`));
  await assert.rejects(fs.access(path.join(dir, 'rules', hash)));
  assert.equal(await fs.readFile(custom, 'utf8'), 'payload: []');
  await fs.writeFile(custom, 'payload: ["DOMAIN,example.org"]');
  const inline = await matchRouteLocally('example.org', [
    { type: 'RULE-SET', payload: 'Local', proxy: 'Proxy' },
    { type: 'MATCH', payload: '', proxy: 'DIRECT' },
  ]);
  assert.equal(inline.confidence, 'possible-earlier-dynamic');
  assert.equal(inline.matchedRule?.proxy, 'DIRECT');
  assert.ok(flushed.removed.includes('Country.mmdb'));
});

test('Route Lab normalizes controller types, skips disabled rules and flags uncertain paths', async (t) => {
  await setup(t);
  const rules = [
    { type: 'Domain', payload: 'www.test.invalid', proxy: 'wrong', extra: { disabled: true } },
    { type: 'DOMAIN-SUFFIX', payload: 'invalid', proxy: 'wrong', disabled: true },
    { type: 'DomainSuffix', payload: 'test.invalid', proxy: 'suffix' },
    { type: 'DomainKeyword', payload: 'keyword', proxy: 'keyword' },
    { type: 'IPCIDR', payload: '10.1.0.0/16', proxy: 'ip' },
    { type: 'Match', payload: '', proxy: 'default' },
  ];
  for (const [domain, expected] of [['www.test.invalid', 'suffix'], ['keyword.invalid', 'keyword'], ['10.1.2.3', 'ip']]) {
    const result = await matchRouteLocally(domain, rules);
    assert.equal(result.matchedRule?.proxy, expected);
    assert.equal(result.confidence, 'exact');
  }
  assert.equal((await matchRouteLocally('unknown.invalid', rules)).confidence, 'possible-earlier-dynamic');
});

test('flush preserves shared file providers, symlinks and directories named like databases', linux, async (t) => {
  const dir = await setup(t);
  const url = 'https://example.invalid/rule';
  const { defaultRulePath } = await import('../src/ops/ruleCache.js');
  const relative = defaultRulePath(url);
  const target = path.join(dir, relative);
  await fs.mkdir(path.dirname(target));
  await fs.mkdir(path.join(dir, 'ASN.mmdb'));
  await fs.writeFile(target, 'local');
  const configFile = path.join(dir, 'config.yaml');
  const remote = `rule-providers:\n  remote: {type: http, url: "${url}"}\n`;
  await fs.writeFile(configFile, remote + `  local: {type: file, path: "./${relative}"}\n`);
  assert.deepEqual((await flushCacheFiles()).removed, []);
  await fs.writeFile(configFile, remote);
  await fs.rename(path.join(dir, 'rules'), path.join(dir, 'private'));
  await fs.symlink('private', path.join(dir, 'rules'));
  assert.deepEqual((await flushCacheFiles()).removed, []);
  assert.equal(await fs.readFile(target, 'utf8'), 'local');
});

test('log tail caps huge lines and preserves the final UTF-8 and CRLF lines', async (t) => {
  const dir = await setup(t);
  const log = path.join(dir, 'runtime.log');
  await fs.writeFile(log, 'x'.repeat(1024 * 1024) + '\r\n第一行\r\n末行\n');
  assert.deepEqual(await readRuntimeLogTail(2), ['第一行', '末行']);
  assert.ok((await readRuntimeLogTail()).join('').length <= 512 * 1024);
});

test('one POST, two progress readers, reconnect and rollback', { skip: !linux, timeout: 30000 }, async (t) => {
  const dir = await setup(t);
  await ensureSandboxInitialized();
  const app = await gateway(t);
  const root = await app.listen({ port: 0, host: '127.0.0.1' }) + '/api/ops/update';
  const post = () => fetch(root, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"version":"v2.0.1"}',
  });
  assert.equal((await fetch(root + '/stream?version=v2.0.1')).status, 404);
  const first = await post();
  assert.equal(first.status, 202);
  const { id } = await first.json();
  assert.equal((await post()).status, 409);
  assert.equal((await fetch(root.replace('/update', '/subscriptions'))).status, 200);
  assert.equal((await fetch(root + '/rollback', { method: 'POST' })).status, 409);
  const watch = async () => (await fetch(root + '/stream?id=' + id)).text();
  for (const stream of await Promise.all([watch(), watch()])) assert.match(stream, /"stage":"done"/);
  assert.match(await watch(), /"stage":"done"/);
  assert.equal(await mockVersion(path.join(dir, 'mihomo.bak')), 'v1.19.30');
  const rolledBack = await fetch(root + '/rollback', { method: 'POST' });
  assert.equal((await rolledBack.json()).version, 'v1.19.30');
});
