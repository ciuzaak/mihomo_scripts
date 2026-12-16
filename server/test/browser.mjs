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

test('built UI: retry auth, cookie streams, reconnect both views and apply only a preview', { timeout: 60000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-browser-'));
  const upstream = http.createServer((req, res) => {
    if (req.url === '/subscription') return res.end('mode: global\n');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ proxies: {}, mode: 'rule', version: 'test' }));
  });
  const ws = new WebSocketServer({ server: upstream });
  let generation = 0;
  ws.on('connection', (client, req) => {
    client.endpoint = req.url.split('?')[0];
    if (client.endpoint === '/connections') {
      client.send(JSON.stringify({
        downloadTotal: 1, uploadTotal: 0,
        connections: [{
          id: '1', chains: ['DIRECT'], download: 1, upload: 0, rule: 'MATCH',
          start: new Date().toISOString(),
          metadata: { host: `conn-${generation}.invalid`, network: 'tcp', sourceIP: '127.0.0.1', destinationPort: 80 },
        }],
      }));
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
  await nav('Connections');
  await page.getByText('conn-0.invalid:80').waitFor();
  disconnect('/connections');
  await page.getByText(/Disconnected/).waitFor();
  await page.getByText('conn-1.invalid:80').waitFor();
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
  assert.equal(await page.evaluate(() => localStorage.getItem('mihomo-studio-token')), null);
  assert.ok(!urls.some((url) => /[?&]token=/.test(url)));
  await page.route('**/api/ops/status', (route) => route.fulfill({ status: 401, json: { authRequired: true } }));
  await page.getByTitle('Refresh all state').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('aside').count(), 0);
  assert.deepEqual(errors, []);
});
