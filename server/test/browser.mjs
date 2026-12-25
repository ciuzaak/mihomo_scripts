import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { WebSocketServer } from 'ws';

test('built UI: retry auth, cookie streams, reconnect both views and apply a preview', { timeout: 300000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-browser-'));
  let mode = 'direct';
  let exit = 'test-node';
  let fallback = 'Proxy';
  let directOnly = true;
  let suffixDisabled = false;
  let proxySnapshot;
  let currentProvider = 'provider-before';
  const upstream = http.createServer((req, res) => {
    if (req.url === '/proxies' && proxySnapshot) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ proxies: proxySnapshot }));
    }
    if (req.url === '/subscription') return res.end('mode: global\n');
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/providers/proxies') return res.end(JSON.stringify({
      providers: { current: { name: currentProvider, vehicleType: 'HTTP', proxies: [] } },
    }));
    if (req.url.startsWith('/proxies/switch-target/delay?')) return res.end(JSON.stringify({ delay: 157 }));
    if (req.url === '/rules' && directOnly) return res.end(JSON.stringify({
      rules: [{ type: 'MATCH', payload: '', proxy: 'DIRECT' }],
    }));
    if (req.url === '/rules') return res.end(JSON.stringify({ rules: [
      { type: 'DomainSuffix', payload: 'static.invalid', proxy: 'DIRECT', index: 0, extra: { disabled: suffixDisabled } },
      { type: 'RULE-SET', payload: 'external', proxy: 'DIRECT' },
      { type: 'MATCH', payload: '', proxy: fallback },
    ] }));
    res.end(JSON.stringify({ proxies: { Proxy: { type: 'Selector', name: 'Proxy', now: exit, all: [...new Set([exit, 'switch-target', 'alternate-node'])] } },
      mode, version: 'test' }));
  });
  const ws = new WebSocketServer({ server: upstream });
  let generation = 0;
  ws.on('connection', (client, req) => {
    client.endpoint = req.url.split('?')[0];
    if (client.endpoint === '/traffic') client.send(JSON.stringify({ up: 4096, down: 8192 }));
    if (client.endpoint === '/memory') client.send(JSON.stringify({ inuse: 4096 }));
    if (client.endpoint === '/connections') {
      client.frame = (seq) => client.send(JSON.stringify({
        downloadTotal: 1, uploadTotal: 0,
        connections: [{
          id: '1', chains: ['DIRECT'], download: 1 + seq * 8192, upload: seq * 4096, rule: 'MATCH',
          start: new Date().toISOString(),
          metadata: { host: `conn-${seq}.invalid`, network: 'tcp', sourceIP: '127.0.0.1', destinationPort: 80 },
        }],
      }));
      client.frame(generation);
    }
    if (client.endpoint === '/logs') client.send(JSON.stringify({ type: 'info', payload: 'log-' + generation }));
  });
  function disconnect(endpoint) {
    generation++;
    for (const client of ws.clients) if (client.endpoint === endpoint) client.terminate();
  }
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const api = 'http://127.0.0.1:' + upstream.address().port;
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0', OPS_MODE: 'sandbox', READ_ONLY_PROXY: 'true', SANDBOX_DIR: dir,
      WEB_DIST_DIR: path.resolve('../web/dist'), LOG_LEVEL: 'info', PANEL_SECRET: 'test-only',
      MIHOMO_LINK: api + '/subscription', MIHOMO_API_URL: api, MIHOMO_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (child.exitCode === null && child.kill()) await once(child, 'exit');
    for (const client of ws.clients) client.terminate();
    ws.close();
    upstream.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const origin = await new Promise((resolve, reject) => {
    let text = '';
    child.stdout.on('data', (chunk) => {
      text = (text + chunk).slice(-4096);
      const value = text.match(/Server listening at (http:\/\/127\.0\.0\.1:\d+)/);
      if (value) resolve(value[1]);
    });
    child.once('exit', () => reject(new Error('Gateway failed to start')));
  });
  browser = await chromium.launch(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: 'chrome' });
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(9500);
  const errors = [];
  const urls = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('request', (req) => urls.push(req.url()));
  page.on('websocket', (socket) => urls.push(socket.url()));
  await page.route('**/*', (route) => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.route('**/api/auth/status', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.addInitScript(() => localStorage.setItem('mihomo-studio-token', 'old-token'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const nav = (label) => page.locator('aside nav button').filter({ hasText: label }).click();
  await page.goto(origin);
  await page.getByRole('alert').waitFor();
  assert.ok(!urls.some((url) => url.includes('/api/ops/')));
  await button('Refresh all state').click();
  await page.locator('input[type=password]').fill('test-only');
  await button('Unlock Studio').click();
  await page.locator('html[data-mode="direct"]').waitFor();
  await page.getByText('Active Exit:', { exact: true }).locator('..').getByText('DIRECT', { exact: true }).waitFor();
  await page.getByText('8.0 KB/s', { exact: true }).first().waitFor();
  // Use the real gateway here. A local read-only refusal preserves confirmed state.
  for (const choice of ['Direct', 'Rule']) {
    const [blocked] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/mihomo/configs') && r.request().method() === 'PATCH'),
      button(choice).click(),
    ]);
    assert.equal(blocked.status(), 403);
    assert.equal((await blocked.json()).readOnlyBlocked, true);
    await page.getByRole('button', { name: choice, exact: true, disabled: false }).waitFor();
    assert.equal(await page.getByText('Mode unknown', { exact: true }).count(), 0);
    assert.ok(await page.getByText('Active Exit:', { exact: true }).locator('..').getByText('DIRECT', { exact: true }).isVisible());
  }
  for (const client of ws.clients) if (client.endpoint === '/traffic') client.terminate();
  const down = page.getByText(/Live metrics interrupted/);
  await down.waitFor();
  await page.getByText('8.0 KB/s', { exact: true }).first().waitFor({ state: 'hidden' });
  await down.waitFor({ state: 'hidden' });
  await page.getByText('8.0 KB/s', { exact: true }).first().waitFor();
  mode = 'rule';
  exit = 'new-exit';
  await button('Hot Reload').click();
  await page.locator('html[data-mode="rule"]').waitFor();
  // MATCH,DIRECT routes every connection directly even though Proxy selects a node.
  const groupSelection = page.getByText('Group selection', { exact: true }).locator('..');
  await groupSelection.getByText('new-exit', { exact: true }).waitFor();
  await groupSelection.getByText('Proxy →', { exact: true }).waitFor();
  await page.getByText('Selected Node', { exact: true }).waitFor();
  await page.getByText(/See Connections for actual exits/).waitFor();
  assert.equal(await page.getByText(/^Active Exit/).count(), 0);
  assert.equal(await page.getByText('Live Packet Flow', { exact: true }).count(), 0);
  // The kernel can reload without disconnecting WS, even if the caller sees a timeout.
  await page.route('**/api/ops/reload', (route) => {
    exit = 'applied-before-timeout';
    return route.fulfill({ status: 504, json: { error: 'timeout' } });
  }, { times: 1 });
  await button('Hot Reload').click();
  await page.getByText('Hot reload could not be confirmed').waitFor();
  await groupSelection.getByText('applied-before-timeout').waitFor();
  // Hold one member of the refresh after /configs has returned the old mode.
  let unblock;
  const held = new Promise((resolve) => { unblock = resolve; });
  await page.route('**/api/ops/status', async (route) => {
    await held;
    await route.continue();
  }, { times: 1 });
  const oldConfig = page.waitForResponse((r) => r.url().endsWith('/mihomo/configs'));
  await page.getByTitle('Refresh all state').click();
  await oldConfig;
  await page.route('**/mihomo/configs', (route) => {
    mode = route.request().postDataJSON().mode;
    return route.fulfill({ status: 204 });
  }, { times: 1 });
  await button('Direct').click();
  await page.locator('html[data-mode="direct"]').waitFor();
  unblock();
  await page.getByText('State synced', { exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-mode'), 'direct');
  await page.route('**/mihomo/configs', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.getByTitle('Refresh all state').click();
  await page.getByText('Mode unknown', { exact: true }).waitFor();
  assert.equal(await page.getByText('Direct Engine', { exact: true }).count(), 0);
  assert.equal(await page.getByText('Exit unknown', { exact: true }).count(), 2);
  assert.equal(await page.locator('html').getAttribute('data-mode'), 'direct');
  await page.route('**/mihomo/configs', (route) => {
    assert.equal(route.request().method(), 'PATCH');
    mode = route.request().postDataJSON().mode;
    return route.fulfill({ status: 204 });
  }, { times: 1 });
  await button('Rule').click();
  await page.locator('html[data-mode="rule"]').waitFor();
  await page.getByText('Mode unknown', { exact: true }).waitFor({ state: 'hidden' });
  for (const body of ['<!doctype html><p>Login</p>', '{}', '{"proxies":{"Proxy":null}}',
    ...[{ now: [] }, { history: [null] }].map((extra) =>
      JSON.stringify({ proxies: { Proxy: { type: 'Selector', name: 'Proxy', ...extra } } }))]) {
    await page.route('**/mihomo/proxies', (route) => route.fulfill({ status: 200, body }), { times: 1 });
    await page.getByTitle('Refresh all state').click();
    await page.locator('button[title="Refresh all state"] svg:not(.animate-spin)').waitFor();
    await page.getByText(/Refresh incomplete/).first().waitFor();
    assert.equal(await page.locator('aside').count(), 1);
    assert.equal(await page.getByText('Selection unavailable', { exact: true }).count(), 2);
    assert.equal(await page.getByText('DIRECT', { exact: true }).count(), 0);
  }
  await page.getByTitle('Refresh all state').click();
  await page.locator('button[title="Refresh all state"] svg:not(.animate-spin)').waitFor();
  const command = async (query) => {
    await page.keyboard.press('Control+k');
    const input = page.getByPlaceholder(/Search pages/);
    await input.and(page.locator('input:placeholder-shown')).waitFor();
    await input.fill(query);
    await page.getByRole('button').filter({ hasText: query }).last().waitFor();
    assert.equal(await input.inputValue(), query);
    await input.press('Enter');
    await input.waitFor({ state: 'hidden' });
  };
  const reloadCommand = async () => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/ops/reload') && r.request().method() === 'POST'),
      command('Hot-reload config.yaml'),
    ]);
    assert.ok(response.ok(), 'reload returned ' + response.status());
  };
  // Delay the first acknowledgment after the kernel has applied Global.
  const writes = [];
  let acknowledge;
  const first = new Promise((resolve) => { acknowledge = resolve; });
  let applied;
  const started = new Promise((resolve) => { applied = resolve; });
  const patchMode = async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    mode = route.request().postDataJSON().mode;
    writes.push(mode);
    if (mode === 'global') {
      applied();
      await first;
    }
    await route.fulfill({ status: 204 });
  };
  await page.route('**/mihomo/configs', patchMode);
  await command('Switch to Global mode');
  await started;
  await button('Direct').click();
  assert.deepEqual(writes, ['global']);
  acknowledge();
  await page.locator('html[data-mode="direct"]').waitFor();
  assert.deepEqual(writes, ['global', 'direct']);
  // Simulate a different tab changing the mode while the UI still says Direct.
  mode = 'global';
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/mihomo/configs') && r.request().method() === 'PATCH'),
    command('Switch to Direct mode'),
  ]);
  assert.equal(mode, 'direct');
  assert.deepEqual(writes, ['global', 'direct', 'direct']);
  await button('Rule').click();
  await page.locator('html[data-mode="rule"]').waitFor();
  await page.unroute('**/mihomo/configs', patchMode);
  // A GLOBAL selection must resolve to a terminal. Merely naming a node
  // absent from the snapshot does not establish the current exit.
  const refresh = async () => {
    await page.getByTitle('Refresh all state').click();
    await page.locator('button[title="Refresh all state"] svg:not(.animate-spin)').waitFor();
  };
  mode = 'global';
  proxySnapshot = { GLOBAL: { name: 'GLOBAL', type: 'Selector', now: 'Missing', all: ['Missing'] } };
  await refresh();
  const activeExit = page.getByText('Active Exit:', { exact: true }).locator('..');
  await activeExit.getByText('Exit unknown').waitFor();
  assert.equal(await activeExit.getByText('Missing').count(), 0);
  proxySnapshot.Missing = { name: 'Missing', type: 'Shadowsocks' };
  await refresh();
  await activeExit.getByText('Missing').waitFor();
  mode = 'rule';
  // Only actual selectors should receive palette writes, even if Proxy is
  // a leaf or an automatic group.
  for (const type of ['Shadowsocks', 'LoadBalance']) {
    const target = 'alternate-' + type;
    proxySnapshot = {
      Proxy: { type, name: 'Proxy', ...(type === 'LoadBalance' ? { all: ['wrong'] } : {}) },
      Select: { type: 'Selector', name: 'Select', all: ['first', target], now: 'first' },
    };
    await refresh();
    await groupSelection.getByText('Select →', { exact: true }).waitFor();
    await page.route('**/mihomo/proxies/Select', (route) => {
      assert.equal(route.request().method(), 'PUT');
      proxySnapshot.Select.now = route.request().postDataJSON().name;
      return route.fulfill({ status: 204 });
    }, { times: 1 });
    await command(target);
    await groupSelection.getByText(target, { exact: true }).waitFor();
  }
  proxySnapshot = undefined;
  await refresh();
  await groupSelection.getByText('Proxy →', { exact: true }).waitFor();
  // A 200 response carrying arbitrary JSON must not confirm a PATCH.
  let releaseStatus;
  const pauseStatus = new Promise((resolve) => { releaseStatus = resolve; });
  await page.route('**/api/ops/status', async (route) => {
    await pauseStatus;
    await route.continue();
  }, { times: 1 });
  const initialRead = page.waitForResponse((r) => r.url().endsWith('/mihomo/configs'));
  await page.getByTitle('Refresh all state').click();
  await initialRead;
  await page.route('**/mihomo/configs', (route) => route.fulfill({ status: 200, json: {} }), { times: 1 });
  await button('Direct').click();
  await page.getByText('Mode unknown', { exact: true }).waitFor();
  releaseStatus();
  await page.locator('button[title="Refresh all state"] svg:not(.animate-spin)').waitFor();
  assert.equal(await page.getByText('Mode unknown', { exact: true }).isVisible(), true);
  await page.getByTitle('Refresh all state').click();
  await page.getByText('Mode unknown', { exact: true }).waitFor({ state: 'hidden' });
  await page.route('**/mihomo/proxies/Proxy', (route) => {
    assert.equal(route.request().method(), 'PUT');
    exit = route.request().postDataJSON().name;
    return route.fulfill({ status: 204 });
  }, { times: 1 });
  await page.route('**/mihomo/proxies', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await command('switch-target');
  await page.getByText(/Selection accepted for Proxy/).waitFor();
  await groupSelection.getByText('Selection unavailable').waitFor();
  assert.equal(exit, 'switch-target');
  await page.getByTitle('Refresh all state').click();
  await groupSelection.getByText('switch-target').waitFor();
  // An applied switch with a lost acknowledgment must invalidate a pending
  // dashboard read and refetch the real selection even if the PUT fails.
  let unblockProxies;
  const proxyBarrier = new Promise((resolve) => { unblockProxies = resolve; });
  await page.route('**/api/ops/status', async (route) => {
    await proxyBarrier;
    await route.continue();
  }, { times: 1 });
  const prior = page.waitForResponse((r) => r.url().endsWith('/mihomo/proxies'));
  await page.getByTitle('Refresh all state').click();
  await prior;
  await page.route('**/mihomo/proxies/Proxy', (route) => {
    exit = route.request().postDataJSON().name;
    return route.fulfill({ status: 200, json: {} });
  }, { times: 2 });
  await command('alternate-node');
  await groupSelection.getByText('alternate-node').waitFor();
  await page.getByText('Node switch was not acknowledged').waitFor();
  unblockProxies();
  await page.locator('button[title="Refresh all state"] svg:not(.animate-spin)').waitFor();
  assert.ok(await groupSelection.getByText('alternate-node').isVisible());
  await page.route('**/mihomo/proxies', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await command('switch-target');
  await groupSelection.getByText('Selection unavailable').waitFor();
  await page.getByTitle('Refresh all state').click();
  await groupSelection.getByText('switch-target').waitFor();
  await nav('Proxies');
  await button('Providers (1)').click();
  await page.getByText('provider-before', { exact: true }).waitFor();
  await page.getByTitle('Click to ping node').first().click();
  await page.getByText('157 ms', { exact: true }).first().waitFor();
  currentProvider = 'provider-after';
  await reloadCommand();
  await page.getByText('provider-after', { exact: true }).waitFor();
  assert.equal(await page.getByText('157 ms', { exact: true }).count(), 0);
  assert.equal(await page.getByText('provider-before', { exact: true }).count(), 0);
  await button('Close Old Conns').click();
  const switches = [];
  await page.route('**/mihomo/connections', (route) => {
    switches.push('snapshot');
    return route.fulfill({ json: { connections: [
      { id: 'old', chains: ['switch-target', 'Proxy'] },
      { id: 'failed', chains: ['switch-target', 'Proxy'] },
      { id: 'other', chains: ['DIRECT'] },
    ] } });
  }, { times: 1 });
  await page.route('**/mihomo/proxies/Proxy', (route) => {
    switches.push('switch');
    exit = route.request().postDataJSON().name;
    return route.fulfill({ status: 204 });
  }, { times: 1 });
  await page.route('**/mihomo/connections/*', (route) => {
    const id = route.request().url().split('/').pop();
    switches.push(id);
    return route.fulfill({ status: id === 'old' ? 204 : 500 });
  });
  await command('alternate-node');
  await page.getByText('Old connections closed: 1').waitFor();
  assert.deepEqual(switches.slice(0, 2), ['snapshot', 'switch']);
  assert.deepEqual(switches.slice(2).sort(), ['failed', 'old']);
  await page.unroute('**/mihomo/connections/*');
  await button('Close Old Conns').click();
  await nav('Rules');
  const ruleRows = page.getByRole('listitem');
  await ruleRows.getByText('MATCH', { exact: true }).first().waitFor();
  // A definite MATCH may still have no known terminal. Exercise a failed
  // proxy read, a balancing group, a cyclic chain and a valid nested chain.
  const selector = (name, now) => ({ type: 'Selector', name, now, all: [now] });
  for (const [policy, nodes] of [
    ['Missing', null],
    ['Balanced', { Balanced: { type: 'LoadBalance', name: 'Balanced', all: ['one', 'two'] } }],
    ['Cycle', { Cycle: selector('Cycle', 'Next'), Next: selector('Next', 'Cycle') }],
    ['Known', { Known: selector('Known', 'Leaf'), Leaf: { type: 'Shadowsocks', name: 'Leaf' } }],
  ]) {
    await page.route('**/mihomo/proxies', (route) => route.fulfill(
      nodes ? { status: 200, json: { proxies: nodes } } : { status: 503, json: {} },
    ), { times: 1 });
    await page.route('**/mihomo/rules', (route) => route.fulfill({ status: 200,
      json: { rules: [{ type: 'MATCH', payload: '', proxy: policy }] } }), { times: 1 });
    await page.getByTitle('Refresh all state').click();
    await ruleRows.getByText(policy, { exact: true }).first().waitFor();
    await button('Simulate').click();
    if (policy === 'Known') {
      await page.getByText(/Resolved Exit Chain/).locator('..').getByText('Leaf', { exact: true }).waitFor();
    } else {
      const path = page.getByText(/Known Policy Path/).locator('..');
      await path.getByText('Exit unknown', { exact: true }).waitFor();
      await path.getByText(policy, { exact: true }).waitFor();
      assert.equal(await page.getByText(/Resolved Exit Chain/).count(), 0);
    }
  }
  directOnly = false;
  await page.getByTitle('Refresh all state').click();
  await ruleRows.getByText('RULE-SET', { exact: true }).waitFor();
  await button('Simulate').click();
  await page.getByText(/Earlier rules such as RULE-SET/).waitFor();
  await page.getByText(/Possible Exit Chain/).waitFor();
  await page.locator('form select').selectOption('AAAA');
  await page.getByPlaceholder(/e.g. github.com/).fill('www.static.invalid');
  await page.getByText('STEP 1 · DNS Resolution (A)', { exact: true }).waitFor();
  await page.getByText('github.com', { exact: true }).first().waitFor();
  await button('Simulate').click();
  await page.getByText(/Resolved Exit Chain/).waitFor();
  await page.getByText('STEP 1 · DNS Resolution (AAAA)', { exact: true }).waitFor();
  await page.getByText('www.static.invalid', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Earlier rules/).count(), 0);
  await page.route('**/mihomo/rules/disable', (route) => {
    suffixDisabled = route.request().postDataJSON()['0'];
    return route.fulfill({ status: 204 });
  });
  const suffixRow = ruleRows.filter({ hasText: 'static.invalid' });
  await suffixRow.getByTitle('Click to disable rule temporarily').click();
  await suffixRow.getByTitle('Click to enable rule temporarily').waitFor();
  await button('Simulate').click();
  await page.getByText(/Possible Exit Chain/).waitFor();
  await suffixRow.getByTitle('Click to enable rule temporarily').click();
  await suffixRow.getByTitle('Click to disable rule temporarily').waitFor();
  fallback = 'new-policy';
  await reloadCommand();
  await ruleRows.getByText('new-policy', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/Resolved Exit Chain/).count(), 0);
  await page.getByPlaceholder(/e.g. github.com/).fill('fresh.invalid');
  await button('Simulate').click();
  await page.getByText(/Possible Exit Chain/).locator('..').getByText('new-policy', { exact: true }).waitFor();
  await page.route('**/api/ops/reload', (route) => {
    fallback = 'applied-without-ack';
    return route.fulfill({ status: 200, json: {} });
  }, { times: 1 });
  await Promise.all([
    reloadCommand(),
    page.getByText('Hot reload could not be confirmed').waitFor(),
  ]);
  await ruleRows.getByText('applied-without-ack', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/Possible Exit Chain/).count(), 0);
  await button('Simulate').click();
  await page.getByText(/Possible Exit Chain/).waitFor();
  fallback = 'after-refresh';
  await page.getByTitle('Refresh all state').click();
  await ruleRows.getByText('after-refresh', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/Possible Exit Chain/).count(), 0);
  await button('Simulate').click();
  await page.getByText(/Possible Exit Chain/).waitFor();
  await page.route('**/mihomo/configs', patchMode);
  for (const target of ['Direct', 'Global']) {
    await button(target).click();
    await page.getByText(target + ' · This simulation applies only to Rule mode', { exact: false }).waitFor();
    await page.getByText(/Possible Exit Chain/).waitFor({ state: 'hidden' });
    await button('Simulate').click();
    await page.getByText(/Possible Exit Chain/).waitFor();
  }
  await page.route('**/mihomo/configs', (route) => route.fulfill({ status: 502 }), { times: 1 });
  await button('Rule').click();
  await page.getByText(/Mode unknown · This simulation applies only to Rule mode/).waitFor();
  await page.getByText(/Possible Exit Chain/).waitFor({ state: 'hidden' });
  await button('Rule').click();
  await page.locator('html[data-mode="rule"]').waitFor();
  await page.getByText(/This simulation applies only/).waitFor({ state: 'hidden' });
  await page.unroute('**/mihomo/configs', patchMode);
  await nav('Connections');
  await page.getByText('conn-0.invalid:80').waitFor();
  disconnect('/connections');
  await page.getByText(/Disconnected/).waitFor();
  await page.getByText('conn-1.invalid:80').waitFor();
  const zeroRates = async () => {
    await page.getByText('↓ 0 B/s', { exact: true }).first().waitFor();
    await page.getByText('↑ 0 B/s', { exact: true }).first().waitFor();
  };
  await zeroRates();
  await button('Freeze').click();
  for (const client of ws.clients) client.frame?.(3);
  await button('Resume').click();
  for (const client of ws.clients) client.frame?.(5);
  await page.getByText('conn-5.invalid:80').waitFor();
  await zeroRates();
  await page.getByText('conn-5.invalid:80').click();
  const disconnectButton = button('Close Connection');
  await disconnectButton.waitFor();
  for (const client of ws.clients) client.frame?.(7);
  await page.getByText('56.0 KB / 28.0 KB', { exact: true }).waitFor();
  for (const client of ws.clients) if (client.endpoint === '/connections') {
    client.send(JSON.stringify({ downloadTotal: 0, uploadTotal: 0, connections: [] }));
  }
  await disconnectButton.waitFor({ state: 'hidden' });
  const detailTitle = page.getByText('Connection Details', { exact: true });
  await detailTitle.waitFor();
  await detailTitle.locator('..').getByRole('button').click();
  await nav('Logs');
  await page.getByText('log-1', { exact: true }).waitFor();
  disconnect('/logs');
  await page.getByText(/Disconnected/).waitFor();
  await page.getByText('log-2', { exact: true }).waitFor();
  const logPath = path.join(dir, 'runtime.log');
  const splitLine = Buffer.from('split-测试\n');
  await fs.appendFile(logPath, splitLine.subarray(0, 7));
  await button('Host runtime.log').click();
  await page.getByText(/Initialized at/).waitFor();
  await fs.appendFile(logPath, splitLine.subarray(7));
  await page.getByText('split-测试', { exact: true }).waitFor();
  await fs.appendFile(logPath, 'new-line\n');
  await page.getByText('new-line', { exact: true }).waitFor();
  let finishStale;
  const delayed = new Promise((resolve) => { finishStale = resolve; });
  const pending = page.waitForRequest((r) => r.url().endsWith('/api/ops/status'));
  await page.route('**/api/ops/status', async (route) => {
    await delayed;
    await route.fulfill({ json: { opsMode: 'sandbox', mihomoDir: dir, version: 'v1.0.0',
      running: true, pid: 123456789, cacheFiles: {} } });
  }, { times: 1 });
  await nav('Server Ops');
  await pending;
  const ipv6 = page.getByRole('switch', { name: /IPv6/ });
  const lan = page.getByRole('switch', { name: /LAN/ });
  const flagState = async (switchLabel, checked) => {
    await page.locator(`button[role="switch"][aria-label*="${switchLabel}"][aria-checked="${checked}"]`).waitFor();
  };
  await ipv6.click();
  await flagState('IPv6', false);
  await page.locator('button[role="switch"]:enabled').first().waitFor();
  const stale = page.waitForResponse((r) => r.url().endsWith('/api/ops/status'));
  finishStale();
  await (await stale).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await button('Start Mihomo').isVisible(), true);
  assert.equal(await page.getByText(/123456789/).count(), 0);
  // A controller timeout can leave a newly launched kernel running.
  await page.route('**/api/ops/start', (route) => route.fulfill({
    status: 500, json: { error: 'Controller not ready' },
  }), { times: 1 });
  await page.route('**/api/ops/status', (route) => route.fulfill({
    json: { opsMode: 'sandbox', mihomoDir: dir, version: 'v1.0.0', running: true, pid: 23456, cacheFiles: {} },
  }), { times: 1 });
  await button('Start Mihomo').click();
  await page.getByText('Running (PID 23456)', { exact: true }).waitFor();
  assert.equal(await button('Start Mihomo').count(), 0);
  await page.route('**/api/ops/status', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.getByTitle('Refresh all state').click();
  await page.getByText('Process status unknown', { exact: true }).waitFor();
  assert.equal(await button('Start Mihomo').count(), 0);
  await button('Refresh').click();
  await button('Start Mihomo').waitFor();
  await page.route('**/api/ops/runtime-flags', (route) => route.fulfill({
    json: { values: { 'allow-lan': true, ipv6: false, 'tcp-concurrent': true, 'unified-delay': true },
      overrides: { 'allow-lan': true, ipv6: false }, defaults: { 'allow-lan': false, ipv6: true } },
  }), { times: 1 });
  await page.getByTitle('Refresh all state').click();
  await flagState('LAN', true);
  await button('Reset allow-lan').waitFor();
  await page.getByTitle('Refresh all state').click();
  await flagState('LAN', false);
  await lan.click();
  await flagState('LAN', true);
  await page.reload();
  await nav('Server Ops');
  await flagState('IPv6', false);
  await flagState('LAN', true);
  await button('Subscriptions').click();
  const apply = button('Update & Hot Reload');
  assert.equal(await apply.isDisabled(), false);
  await button('Preview Diff').click();
  await page.getByText(/Preview includes pinned settings/).waitFor();
  await button('Apply Preview').click();
  await page.waitForFunction(() => document.body.textContent.includes('config-'));
  const saved = await fs.readFile(path.join(dir, 'config.yaml'), 'utf8');
  assert.match(saved, /ipv6: false/);
  assert.match(saved, /allow-lan: true/);
  await button('Service & Runtime').click();
  await button('Reset ipv6').click();
  await flagState('IPv6', true);
  await flagState('LAN', true);
  await button('Restore subscription defaults').click();
  await flagState('LAN', false);
  assert.equal(await fs.readFile(path.join(dir, 'config.yaml'), 'utf8'), 'mode: global\n');
  await button('Subscriptions').click();
  let finishPreview;
  const blockedPreview = new Promise((resolve) => { finishPreview = resolve; });
  await page.route('**/api/ops/subscriptions/preview', async (route) => {
    await blockedPreview;
    await route.continue();
  }, { times: 1 });
  await button('Preview Diff').click();
  await button('YAML & Backups').click();
  finishPreview();
  const editor = page.locator('.cm-content');
  await editor.getByText('global', { exact: false }).first().waitFor();
  const saveOnly = page.getByRole('checkbox', { name: /Save to disk/ });
  await saveOnly.check();
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('mode: direct');
  await button('Service & Runtime').click();
  await button('YAML & Backups').click();
  assert.match(await editor.innerText(), /direct/);
  await nav('Logs');
  await page.getByText('log-2', { exact: true }).waitFor();
  await nav('Server Ops');
  await button('YAML & Backups').click();
  assert.match(await editor.innerText(), /direct/);
  assert.equal(await page.getByRole('checkbox', { name: /Save to disk/ }).isChecked(), true);
  const configFile = path.join(dir, 'config.yaml');
  await fs.writeFile(configFile, 'mode: rule\n');
  const conflict = page.waitForResponse((res) => res.url().endsWith('/api/ops/config') && res.request().method() === 'PUT');
  await button('Save Only').click();
  assert.equal((await conflict).status(), 409);
  assert.match(await editor.innerText(), /direct/);
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: rule\n');
  page.once('dialog', (d) => d.accept());
  await button('Refresh').click();
  await editor.getByText('rule', { exact: false }).first().waitFor();
  const logBefore = await fs.readFile(logPath, 'utf8');
  const diskOnly = async (btn, endpoint) => {
    const response = page.waitForResponse((r) => r.url().endsWith(endpoint) && ['PUT','POST'].includes(r.request().method()));
    await btn.click();
    const res = await response;
    assert.equal(res.status(), 200);
    assert.equal(res.request().postDataJSON().reloadMode, 'none');
  };
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('mode: direct');
  let releaseSave;
  const waitForRelease = new Promise((resolve) => { releaseSave = resolve; });
  await page.route('**/api/ops/config', async (route) => {
    if (route.request().method() === 'PUT') await waitForRelease;
    await route.continue();
  });
  const saving = diskOnly(button('Save Only'), '/api/ops/config');
  await page.locator('[inert] .cm-content').waitFor({ state: 'attached' });
  releaseSave();
  await saving;
  await page.locator('[inert] .cm-content').waitFor({ state: 'detached' });
  assert.match(await fs.readFile(configFile, 'utf8'), /mode: direct/);
  const legacyRow = page.getByText('config.yaml.bak', { exact: true }).locator('..');
  const restore = legacyRow.getByRole('button', { name: 'Restore File Only' });
  assert.equal(await restore.isDisabled(), true);
  await legacyRow.getByRole('button', { name: 'Diff', exact: true }).click();
  await diskOnly(restore, '/restore');
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: rule\n');
  await button('Subscriptions').click();
  await button('Preview Diff').click();
  await diskOnly(button('Fetch & Save'), '/api/ops/subscriptions/apply');
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: global\n');
  // Wait for runOp's status refresh before simulating a new expired session.
  await page.locator('button:enabled').filter({ hasText: /^Preview Diff$/ }).waitFor();
  assert.equal(await fs.readFile(logPath, 'utf8'), logBefore);
  await page.route('**/api/ops/update/check', (route) => route.fulfill({
    json: { latestVersion: 'v2.0.0', currentVersion: 'v1.0.0', updateAvailable: true },
  }));
  let version = 'v1.0.0';
  await page.route('**/api/ops/status', (route) => route.fulfill({
    json: { opsMode: 'sandbox', mihomoDir: dir, version, running: false, cacheFiles: {} },
  }));
  await button('Kernel Updater').click();
  await button('Check Latest').click();
  await page.getByText('Upgrade available: v2.0.0', { exact: true }).waitFor();
  version = 'v2.0.0';
  await page.getByTitle('Refresh all state').click();
  await page.getByText('Up to date', { exact: true }).waitFor();
  version = 'v1.0.0';
  await page.getByTitle('Refresh all state').click();
  await page.getByText('Upgrade available: v2.0.0', { exact: true }).waitFor();
  await page.route('**/api/ops/status', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.getByTitle('Refresh all state').click();
  await page.getByText(/Refresh incomplete/).first().waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('mihomo-studio-token')), null);
  assert.ok(!urls.some((url) => /[?&]token=/.test(url)));
  await page.route('**/api/ops/status', (route) => route.fulfill({ status: 401, json: { authRequired: true } }));
  await page.getByTitle('Refresh all state').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('aside').count(), 0);
  assert.deepEqual(errors, []);
});
