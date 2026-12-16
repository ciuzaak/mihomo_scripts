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

test('built UI: retry auth, cookie streams, reconnect both views and apply only a preview', { timeout: 90000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-browser-'));
  const upstream = http.createServer((req, res) => {
    if (req.url === '/subscription') return res.end('mode: global\n');
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/rules') return res.end(JSON.stringify({ rules: [
      { type: 'DomainSuffix', payload: 'static.invalid', proxy: 'DIRECT' },
      { type: 'RULE-SET', payload: 'external', proxy: 'DIRECT' },
      { type: 'MATCH', payload: '', proxy: 'Proxy' },
    ] }));
    res.end(JSON.stringify({ proxies: { Proxy: { type: 'Selector', name: 'Proxy', now: 'test-node' } },
      mode: 'direct', version: 'test' }));
  });
  const ws = new WebSocketServer({ server: upstream });
  let generation = 0;
  ws.on('connection', (client, req) => {
    client.endpoint = req.url.split('?')[0];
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
      ...process.env, HOST: '127.0.0.1', PORT: '0', OPS_MODE: 'sandbox', SANDBOX_DIR: dir,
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
  await nav('Rules');
  await page.getByText('RULE-SET', { exact: true }).waitFor();
  await button('Simulate').click();
  await page.getByText(/Earlier rules such as RULE-SET/).waitFor();
  await page.getByText(/Possible Exit Chain/).waitFor();
  await page.getByPlaceholder(/e.g. github.com/).fill('www.static.invalid');
  await button('Simulate').click();
  await page.getByText(/Resolved Exit Chain/).waitFor();
  assert.equal(await page.getByText(/Earlier rules/).count(), 0);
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
  await nav('Server Ops');
  const ipv6 = page.getByRole('switch', { name: /IPv6/ });
  const lan = page.getByRole('switch', { name: /LAN/ });
  const flagState = async (switchLabel, checked) => {
    await page.locator(`button[role="switch"][aria-label*="${switchLabel}"][aria-checked="${checked}"]`).waitFor();
  };
  await ipv6.click();
  await flagState('IPv6', false);
  await lan.click();
  await flagState('LAN', true);
  await page.reload();
  await nav('Server Ops');
  await flagState('IPv6', false);
  await flagState('LAN', true);
  await button('Subscriptions').click();
  const apply = button('Fetch & Hot Reload');
  assert.equal(await apply.isDisabled(), true);
  await button('Preview Diff').click();
  await page.getByText(/Preview includes pinned settings/).waitFor();
  await apply.click();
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
  await button('YAML & Backups').click();
  const editor = page.locator('.cm-content');
  await editor.getByText('global', { exact: false }).first().waitFor();
  const saveOnly = page.getByRole('checkbox', { name: /Save to disk/ });
  await saveOnly.check();
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('mode: direct');
  const configFile = path.join(dir, 'config.yaml');
  await fs.writeFile(configFile, 'mode: rule\n');
  const conflict = page.waitForResponse((res) => res.url().endsWith('/api/ops/config') && res.request().method() === 'PUT');
  await button('Save Only').click();
  assert.equal((await conflict).status(), 409);
  assert.match(await editor.innerText(), /direct/);
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: rule\n');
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
  await diskOnly(button('Save Only'), '/api/ops/config');
  assert.match(await fs.readFile(configFile, 'utf8'), /mode: direct/);
  await diskOnly(button('Restore File Only').first(), '/restore');
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: rule\n');
  await button('Subscriptions').click();
  await button('Preview Diff').click();
  await diskOnly(button('Fetch & Save'), '/api/ops/subscriptions/apply');
  assert.equal(await fs.readFile(configFile, 'utf8'), 'mode: global\n');
  // Wait for runOp's status refresh before simulating a new expired session.
  await page.locator('button:enabled').filter({ hasText: /^Preview Diff$/ }).waitFor();
  assert.equal(await fs.readFile(logPath, 'utf8'), logBefore);
  assert.equal(await page.evaluate(() => localStorage.getItem('mihomo-studio-token')), null);
  assert.ok(!urls.some((url) => /[?&]token=/.test(url)));
  await page.route('**/api/ops/status', (route) => route.fulfill({ status: 401, json: { authRequired: true } }));
  await page.getByTitle('Refresh all state').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('aside').count(), 0);
  assert.deepEqual(errors, []);
});
