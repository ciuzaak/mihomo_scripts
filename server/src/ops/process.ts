import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import yaml from 'js-yaml';
import { mockVersion } from './sandbox.js';
import { config } from '../config.js';
import { flushRuleCache } from './ruleCache.js';

const execFileAsync = promisify(execFile);

export interface DataFileInfo {
  name: string;
  exists: boolean;
  size: number;
  mtime: string | null;
  fileCount?: number;
}

export interface ProcessInfo {
  running: boolean;
  pid: number | null;
  pids: number[];
  uptimeSec: number | null;
  rssBytes: number | null;
  version: string;
  opsMode: string;
  readOnlyProxy: boolean;
  mihomoDir: string;
  hasBackupBinary: boolean;
  cacheFiles: {
    ruleProvider: boolean;
    rulesDir: boolean;
    asnMmdb: boolean;
    countryMmdb: boolean;
    geoipMetadb: boolean;
    cacheDb: boolean;
  };
  dataFiles: DataFileInfo[];
}

/**
 * Find PIDs belonging strictly to `${config.mihomoDir}/mihomo`.
 * Never uses global `pkill mihomo`, preventing accidental cross-instance kills.
 */
export async function findTargetMihomoPids(): Promise<number[]> {
  const matched: number[] = [];
  if (process.platform !== 'linux') return matched;
  const targetDir = await fs.realpath(config.mihomoDir);
  const bin = path.join(config.mihomoDir, 'mihomo');
  const sandbox = config.opsMode === 'sandbox';
  const executable = await fs.realpath(sandbox ? '/bin/bash' : bin).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  if (!executable) return matched;
  for (const entry of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const base = `/proc/${entry}`;
      if (await fs.readlink(`${base}/exe`) !== executable) continue;
      const argv = (await fs.readFile(`${base}/cmdline`, 'utf8')).split('\0');
      if (sandbox && argv[1] !== bin) continue;
      const args = argv.slice(sandbox ? 2 : 1);
      const index = args.indexOf('-d');
      if (index < 0 || !args[index + 1] || args.includes('-t') || args.includes('-v')) continue;
      const dir = args[index + 1];
      const cwd = path.isAbsolute(dir) ? '/' : await fs.readlink(`${base}/cwd`);
      if (await fs.realpath(path.resolve(cwd, dir)) === targetDir) matched.push(Number(entry));
    } catch {
      // Process exited or belongs to another user.
    }
  }
  return matched.sort((a, b) => a - b);
}

async function getPidMetrics(pid: number): Promise<{ uptimeSec: number | null; rssBytes: number | null }> {
  let rssBytes: number | null = null;
  let uptimeSec: number | null = null;

  try {
    const status = await fs.readFile(`/proc/${pid}/status`, 'utf8');
    const rssMatch = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
    if (rssMatch) {
      rssBytes = Number(rssMatch[1]) * 1024;
    }
  } catch {
    // ignore
  }

  try {
    const [statRaw, uptimeRaw] = await Promise.all([
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      fs.readFile('/proc/uptime', 'utf8'),
    ]);
    const closeParen = statRaw.lastIndexOf(')');
    if (closeParen !== -1) {
      const fields = statRaw.slice(closeParen + 2).trim().split(/\s+/);
      // Field 22 in /proc/pid/stat is starttime (index 19 after comm)
      const startTicks = Number(fields[19]);
      const sysUptimeSec = Number(uptimeRaw.trim().split(/\s+/)[0]);
      const clkTck = 100; // standard Linux USER_HZ
      if (Number.isFinite(startTicks) && Number.isFinite(sysUptimeSec)) {
        uptimeSec = Math.max(0, Math.floor(sysUptimeSec - startTicks / clkTck));
      }
    }
  } catch {
    // ignore
  }

  return { uptimeSec, rssBytes };
}

export async function getBinaryVersion(binPath = path.join(config.mihomoDir, 'mihomo')): Promise<string> {
  try {
    if (config.opsMode === 'sandbox') return await mockVersion(binPath);
    const { stdout } = await execFileAsync(binPath, ['-v'], { timeout: 5000 });
    const match = stdout.match(/Mihomo\s+\S+\s+(v[0-9]+\.[0-9]+\.[0-9]+[^\s]*)/i);
    if (match) return match[1];
    return stdout.trim().split('\n')[0] || 'unknown';
  } catch {
    return 'unknown';
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function statDataFile(relName: string, altNames: string[] = []): Promise<DataFileInfo> {
  for (const name of [relName, ...altNames]) {
    const full = path.join(config.mihomoDir, name);
    try {
      const st = await fs.stat(full);
      if (st.isDirectory()) {
        const entries = await fs.readdir(full);
        let totalSize = 0;
        let latestMs = st.mtimeMs;
        let fileCount = 0;
        for (const entry of entries) {
          try {
            const fst = await fs.stat(path.join(full, entry));
            if (fst.isFile()) {
              fileCount++;
              totalSize += fst.size;
              if (fst.mtimeMs > latestMs) latestMs = fst.mtimeMs;
            }
          } catch {
            // ignore vanishing files
          }
        }
        return {
          name,
          exists: true,
          size: totalSize,
          mtime: new Date(latestMs).toISOString(),
          fileCount,
        };
      }
      return {
        name,
        exists: true,
        size: st.size,
        mtime: st.mtime.toISOString(),
      };
    } catch {
      // try next alias
    }
  }
  return { name: relName, exists: false, size: 0, mtime: null };
}

export async function getProcessStatus(): Promise<ProcessInfo> {
  const [
    pids,
    version,
    hasBackupBinary,
    rulesDirInfo,
    ruleProviderInfo,
    countryMmdbInfo,
    asnMmdbInfo,
    geoipMetadbInfo,
    geoipDatInfo,
    geositeDatInfo,
    cacheDbInfo,
  ] = await Promise.all([
    findTargetMihomoPids(),
    getBinaryVersion(),
    pathExists(path.join(config.mihomoDir, 'mihomo.bak')),
    statDataFile('rules'),
    statDataFile('rule_provider'),
    statDataFile('Country.mmdb', ['country.mmdb']),
    statDataFile('ASN.mmdb'),
    statDataFile('geoip.metadb'),
    statDataFile('GeoIP.dat', ['geoip.dat']),
    statDataFile('GeoSite.dat', ['geosite.dat']),
    statDataFile('cache.db'),
  ]);

  const primaryPid = pids[0] ?? null;
  const metrics = primaryPid ? await getPidMetrics(primaryPid) : { uptimeSec: null, rssBytes: null };

  const dataFiles: DataFileInfo[] = [
    rulesDirInfo,
    ...(ruleProviderInfo.exists ? [ruleProviderInfo] : []),
    countryMmdbInfo,
    asnMmdbInfo,
    ...(geoipMetadbInfo.exists ? [geoipMetadbInfo] : []),
    ...(geoipDatInfo.exists ? [geoipDatInfo] : []),
    ...(geositeDatInfo.exists ? [geositeDatInfo] : []),
    cacheDbInfo,
  ];

  return {
    running: pids.length > 0,
    pid: primaryPid,
    pids,
    uptimeSec: metrics.uptimeSec,
    rssBytes: metrics.rssBytes,
    version,
    opsMode: config.opsMode,
    readOnlyProxy: config.readOnlyProxy,
    mihomoDir: config.mihomoDir,
    hasBackupBinary,
    cacheFiles: {
      ruleProvider: ruleProviderInfo.exists,
      rulesDir: rulesDirInfo.exists,
      asnMmdb: asnMmdbInfo.exists,
      countryMmdb: countryMmdbInfo.exists,
      geoipMetadb: geoipMetadbInfo.exists,
      cacheDb: cacheDbInfo.exists,
    },
    dataFiles,
  };
}

function requireProcessControl() {
  if (process.platform !== 'linux') {
    throw new Error('Mihomo 进程管理仅支持 Linux，已取消操作');
  }
}

export async function stopMihomo(): Promise<{ stopped: number[]; message: string }> {
  requireProcessControl();
  const pids = await findTargetMihomoPids();
  if (pids.length === 0) {
    return { stopped: [], message: 'Mihomo 进程当前未运行' };
  }

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }

  // Wait up to 4s for graceful shutdown
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const remaining = await findTargetMihomoPids();
    if (remaining.length === 0) {
      return { stopped: pids, message: `已停止 Mihomo 进程 (PID: ${pids.join(', ')})` };
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  // Force kill stragglers
  const remaining = await findTargetMihomoPids();
  for (const pid of remaining) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
  await new Promise((r) => setTimeout(r, 200));
  if ((await findTargetMihomoPids()).length) throw new Error('Mihomo 未能停止');
  return { stopped: pids, message: `已强制停止 Mihomo 进程 (PID: ${pids.join(', ')})` };
}

export async function testKernelConfig(binary: string, file: string): Promise<void> {
  if (config.opsMode === 'sandbox') return;
  try {
    await execFileAsync(binary, ['-t', '-d', config.mihomoDir, '-f', file], {
      cwd: config.mihomoDir, timeout: 30000,
    });
  } catch {
    throw new Error('Mihomo 校验候选配置失败，请检查内核和配置文件');
  }
}

async function usesController(): Promise<boolean> {
  if (config.opsMode !== 'production') return false;
  const file = path.join(config.mihomoDir, 'config.yaml');
  if (!await pathExists(file)) return false;
  const cfg = yaml.load(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  return Boolean(cfg?.['external-controller'] || cfg?.['external-controller-tls']);
}

function normalizeVersion(version: string) {
  return version.trim().replace(/^v(?=\d)/i, '');
}

async function controllerReady(expected: string): Promise<boolean> {
  try {
    const response = await fetch(`${config.mihomoApiUrl}/version`, {
      headers: config.mihomoSecret ? { Authorization: `Bearer ${config.mihomoSecret}` } : {},
      signal: AbortSignal.timeout(1200),
    });
    const status = await response.json() as { version?: string };
    return response.ok && expected !== 'unknown' && typeof status.version === 'string'
      && normalizeVersion(status.version) === normalizeVersion(expected);
  } catch {
    return false;
  }
}

// Check the *old* configuration before a transactional stop. An unreachable
// controller must not turn a functioning proxy into a failed deployment.
export async function preflightReplacement(): Promise<boolean> {
  requireProcessControl();
  const running = (await findTargetMihomoPids()).length > 0;
  if (running && await usesController() && !await controllerReady(await getBinaryVersion())) {
    throw new Error('当前控制器不可达或版本不匹配，已取消切换并保留原进程');
  }
  return running;
}

async function waitForStartup(pid: number, expectedVersion?: string) {
  const production = config.opsMode === 'production';
  const expected = await usesController() ? expectedVersion ?? await getBinaryVersion() : null;
  // Headless installs have no readiness endpoint. Require a stability window
  // even when another process is already answering the configured API URL.
  const start = Date.now();
  const stableMs = production ? 2000 : 500;
  do {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (!(await findTargetMihomoPids()).includes(pid)) {
      throw new Error('Mihomo 启动失败，进程已退出，请查看 runtime.log');
    }
    if (Date.now() - start < stableMs) continue;
    if (expected === null) return;
    if (await controllerReady(expected) && (await findTargetMihomoPids()).includes(pid)) return;
  } while (Date.now() - start < 15000);
  throw new Error('Mihomo 控制器未就绪，请检查 API 地址、密钥和 runtime.log');
}

type Replacement = 'apply' | 'recover';

export async function startMihomo(options?: {
  expectedVersion?: string;
  replacement?: Replacement;
}): Promise<{ started: boolean; pid: number | null; message: string }> {
  requireProcessControl();
  const existing = await findTargetMihomoPids();
  if (existing.length > 0) {
    return {
      started: false,
      pid: existing[0],
      message: `Mihomo 已在运行中 (PID: ${existing[0]})`,
    };
  }

  const binPath = path.join(config.mihomoDir, 'mihomo');
  const logPath = path.join(config.mihomoDir, 'runtime.log');

  if (config.opsMode === 'sandbox') await mockVersion(binPath);
  const logFd = openSync(logPath, 'a', 0o600);
  let pid: number;
  try {
    const child = spawn(binPath, ['-d', config.mihomoDir], {
      cwd: config.mihomoDir,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    pid = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => resolve(child.pid!));
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }
  try {
    await waitForStartup(pid, options?.expectedVersion);
  } catch (error) {
    if ((await findTargetMihomoPids()).includes(pid)) {
      // Only a transaction with a fallback can safely stop a live candidate.
      if (options?.replacement !== 'apply') {
        const state = options?.replacement === 'recover' ? '原进程已恢复' : '进程仍在运行';
        throw new Error(`${state} (PID: ${pid})，尚未确认控制器就绪: ${error}`);
      }
      await stopMihomo();
    }
    throw error;
  }
  return { started: true, pid, message: `已启动 Mihomo (PID: ${pid})` };
}

export async function flushCacheFiles(): Promise<{ removed: string[] }> {
  const targets = [
    'ASN.mmdb',
    'Country.mmdb',
    'country.mmdb',
    'geoip.metadb',
    'GeoIP.dat',
    'geoip.dat',
    'GeoSite.dat',
    'geosite.dat',
  ];
  const removed = await flushRuleCache(config.mihomoDir);

  for (const name of targets) {
    const full = path.join(config.mihomoDir, name);
    if ((await fs.lstat(full).catch(() => null))?.isFile()) {
      await fs.unlink(full);
      removed.push(name);
    }
  }
  return { removed };
}

export async function restartMihomo(options?: {
  flushCache?: boolean;
  replacement?: Replacement;
}): Promise<{ message: string; removedCache: string[]; pid: number | null }> {
  // Config transactions preflight the old file before swapping it. A manual
  // restart must make the same check before clearing caches or sending signals.
  requireProcessControl();
  if (!options?.replacement) {
    await preflightReplacement();
    await testKernelConfig(path.join(config.mihomoDir, 'mihomo'), path.join(config.mihomoDir, 'config.yaml'));
  }
  let removedCache: string[] = [];
  if (options?.flushCache) {
    const res = await flushCacheFiles();
    removedCache = res.removed;
  }

  await stopMihomo();
  await new Promise((r) => setTimeout(r, 250));
  const started = await startMihomo({ replacement: options?.replacement });
  if (!started.started) throw new Error(started.message);

  const suffix =
    removedCache.length > 0 ? `，并清理了缓存 (${removedCache.join(', ')})` : '';
  return {
    message: `${started.message}${suffix}`,
    removedCache,
    pid: started.pid,
  };
}

export async function hotReloadConfig(): Promise<{ ok: boolean; message: string }> {
  if (config.opsMode === 'sandbox') {
    const logPath = path.join(config.mihomoDir, 'runtime.log');
    const line = `time="${new Date().toISOString()}" level=info msg="[Sandbox] Hot-reloaded config.yaml without process restart"\n`;
    await fs.appendFile(logPath, line, 'utf8');
    return { ok: true, message: '[Sandbox] 已模拟热重载 config.yaml' };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.mihomoSecret) {
    headers['Authorization'] = `Bearer ${config.mihomoSecret}`;
  }
  const res = await fetch(`${config.mihomoApiUrl}/configs?force=true`, {
    method: 'PUT',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers,
    body: JSON.stringify({ path: path.join(config.mihomoDir, 'config.yaml') }),
  });
  // Mihomo acknowledges PUT /configs with 204. An upstream login page or
  // redirect is not an acknowledgement, even when it reports HTTP 200.
  if (res.status !== 204 || res.redirected) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`内核未确认热重载 (HTTP ${res.status})，请检查控制器地址及认证`);
  }
  return { ok: true, message: '已无中断热重载 config.yaml' };
}

// Bound both memory and I/O, including logs with no newline for many megabytes.
export async function runtimeLogSnapshot(lines: number, streaming = false) {
  const file = await fs.open(path.join(config.mihomoDir, 'runtime.log'), 'r').catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  if (!file) return { lines: [] as string[], size: 0, ino: 0, pending: Buffer.alloc(0) };
  try {
    const { size, ino } = await file.stat();
    const count = Math.max(1, Math.min(Math.floor(lines), 2000));
    const limit = Math.max(0, size - 512 * 1024);
    const chunks: Buffer[] = [];
    let found = 0;
    let end = size;
    while (end > limit && found <= count) {
      const start = Math.max(limit, end - 16384);
      const { buffer, bytesRead } = await file.read(Buffer.alloc(end - start), 0, end - start, start);
      const chunk = buffer.subarray(0, bytesRead);
      chunks.unshift(chunk);
      for (const byte of chunk) if (byte === 10) found++;
      end = start;
    }
    const raw = Buffer.concat(chunks);
    const split = streaming ? raw.lastIndexOf(10) + 1 : raw.length;
    const pending = Buffer.from(raw.subarray(split));
    const result = raw.subarray(0, split).toString('utf8').split(/\r?\n/);
    if (result.at(-1) === '') result.pop();
    return { lines: result.slice(-count), size, ino, pending };
  } finally {
    await file.close();
  }
}

export async function readRuntimeLogTail(lines = 200): Promise<string[]> {
  return (await runtimeLogSnapshot(lines)).lines;
}
