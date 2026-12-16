import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config.js';

const execFileAsync = promisify(execFile);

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
    asnMmdb: boolean;
    geoipMetadb: boolean;
    cacheDb: boolean;
  };
}

/**
 * Find PIDs belonging strictly to `${config.mihomoDir}/mihomo`.
 * Never uses global `pkill mihomo`, preventing accidental cross-instance kills.
 */
export async function findTargetMihomoPids(): Promise<number[]> {
  const targetBin = path.resolve(config.mihomoDir, 'mihomo');
  const targetDir = path.resolve(config.mihomoDir);
  const matched: number[] = [];

  try {
    const entries = await fs.readdir('/proc');
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid === process.pid) continue;

      try {
        const raw = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
        if (!raw) continue;
        const args = raw.split('\0').filter(Boolean);
        if (args.length === 0) continue;

        // Match either direct execution (`<dir>/mihomo -d <dir>`) or bash script (`bash <dir>/mihomo -d <dir>`)
        const matchesBinary = args.some((a) => path.resolve(a) === targetBin || a === targetBin);
        const matchesDirArg = args.some((a) => path.resolve(a) === targetDir || a === targetDir);
        if (matchesBinary && matchesDirArg) {
          matched.push(pid);
        }
      } catch {
        // Process exited or unreadable
      }
    }
  } catch {
    // Non-linux fallback not needed here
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

export async function getBinaryVersion(): Promise<string> {
  const binPath = path.join(config.mihomoDir, 'mihomo');
  try {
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

export async function getProcessStatus(): Promise<ProcessInfo> {
  const [pids, version, hasBackupBinary, ruleProvider, asnMmdb, geoipMetadb, cacheDb] =
    await Promise.all([
      findTargetMihomoPids(),
      getBinaryVersion(),
      pathExists(path.join(config.mihomoDir, 'mihomo.bak')),
      pathExists(path.join(config.mihomoDir, 'rule_provider')),
      pathExists(path.join(config.mihomoDir, 'ASN.mmdb')),
      pathExists(path.join(config.mihomoDir, 'geoip.metadb')),
      pathExists(path.join(config.mihomoDir, 'cache.db')),
    ]);

  const primaryPid = pids[0] ?? null;
  const metrics = primaryPid ? await getPidMetrics(primaryPid) : { uptimeSec: null, rssBytes: null };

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
      ruleProvider,
      asnMmdb,
      geoipMetadb,
      cacheDb,
    },
  };
}

export async function stopMihomo(): Promise<{ stopped: number[]; message: string }> {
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
  return { stopped: pids, message: `已强制停止 Mihomo 进程 (PID: ${pids.join(', ')})` };
}

export async function startMihomo(): Promise<{ started: boolean; pid: number | null; message: string }> {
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

  await fs.access(binPath);
  const outFd = openSync(logPath, 'a');
  const errFd = openSync(logPath, 'a');

  const child = spawn(binPath, ['-d', config.mihomoDir], {
    cwd: config.mihomoDir,
    detached: true,
    stdio: ['ignore', outFd, errFd],
  });
  child.unref();
  closeSync(outFd);
  closeSync(errFd);

  await new Promise((r) => setTimeout(r, 350));
  const running = await findTargetMihomoPids();
  const pid = running[0] ?? child.pid ?? null;

  return {
    started: running.length > 0,
    pid,
    message:
      running.length > 0
        ? `已启动 Mihomo (PID: ${pid})`
        : '启动命令已执行，但未检测到常驻进程，请查看 runtime.log',
  };
}

export async function flushCacheFiles(): Promise<{ removed: string[] }> {
  const targets = ['rule_provider', 'ASN.mmdb', 'geoip.metadb'];
  const removed: string[] = [];

  for (const name of targets) {
    const full = path.join(config.mihomoDir, name);
    if (await pathExists(full)) {
      await fs.rm(full, { recursive: true, force: true });
      removed.push(name);
    }
  }
  return { removed };
}

export async function restartMihomo(options?: {
  flushCache?: boolean;
}): Promise<{ message: string; removedCache: string[]; pid: number | null }> {
  let removedCache: string[] = [];
  if (options?.flushCache) {
    const res = await flushCacheFiles();
    removedCache = res.removed;
  }

  await stopMihomo();
  await new Promise((r) => setTimeout(r, 250));
  const started = await startMihomo();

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
    headers,
    body: JSON.stringify({ path: path.join(config.mihomoDir, 'config.yaml') }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`热重载失败 (${res.status}): ${text}`);
  }
  return { ok: true, message: '已无中断热重载 config.yaml' };
}

export async function readRuntimeLogTail(lines = 200): Promise<string[]> {
  const logPath = path.join(config.mihomoDir, 'runtime.log');
  try {
    const content = await fs.readFile(logPath, 'utf8');
    const all = content.split(/\r?\n/);
    if (all.length > 0 && all[all.length - 1] === '') all.pop();
    return all.slice(-Math.max(1, Math.min(lines, 2000)));
  } catch {
    return [];
  }
}
