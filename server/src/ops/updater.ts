import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { config } from '../config.js';
import { preflightReplacement, getBinaryVersion, startMihomo, stopMihomo, testKernelConfig } from './process.js';
import { buildMockMihomoBinary } from './sandbox.js';

const RELEASES_URL = 'https://github.com/MetaCubeX/mihomo/releases';

export interface ReleaseCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl: string;
  arch: string;
  opsMode: string;
}

function getMihomoArch(): string {
  const arch = os.arch();
  if (arch === 'x64') return 'amd64';
  if (arch === 'arm64') return 'arm64';
  return 'amd64';
}

/**
 * Checks latest stable Mihomo release via GitHub's public redirect (no API rate limit!).
 */
export async function checkLatestRelease(): Promise<ReleaseCheckResult> {
  const currentVersion = await getBinaryVersion();
  const arch = getMihomoArch();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${RELEASES_URL}/latest`, {
      redirect: 'manual',
      signal: controller.signal,
    });
    const location = res.headers.get('location') || '';
    const prefix = `${RELEASES_URL}/tag/`;
    const latestVersion = location.startsWith(prefix) ? location.slice(prefix.length) : '';

    if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(latestVersion)) {
      throw new Error(`无法解析最新稳定版标签 (redirect: ${location || res.status})`);
    }

    const fileName = `mihomo-linux-${arch}-${latestVersion}.gz`;
    return {
      currentVersion,
      latestVersion,
      updateAvailable: currentVersion !== latestVersion,
      releaseUrl: location,
      downloadUrl: `${RELEASES_URL}/download/${latestVersion}/${fileName}`,
      arch,
      opsMode: config.opsMode,
    };
  } finally {
    clearTimeout(timer);
  }
}

export type UpdateProgressEvent = {
  stage: 'checking' | 'downloading' | 'extracting' | 'installing' | 'restarting' | 'done' | 'error';
  percent: number;
  message: string;
  bytesDownloaded?: number;
  bytesTotal?: number;
  version?: string;
};

type Emit = (event: UpdateProgressEvent) => void;

async function downloadKernel(version: string, candidate: string, emit: Emit) {
  if (config.opsMode === 'sandbox') {
    emit({ stage: 'downloading', percent: 40, message: '[Sandbox] 模拟下载中', version });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await fs.writeFile(candidate, buildMockMihomoBinary(version), { mode: 0o700 });
    return;
  }

  const fileName = `mihomo-linux-${getMihomoArch()}-${version}.gz`;
  const url = `${RELEASES_URL}/download/${version}/${fileName}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok || !res.body) throw new Error(`下载失败: HTTP ${res.status}`);
  const bytesTotal = Number(res.headers.get('content-length') || 0);
  const archive = `${candidate}.gz`;
  let bytesDownloaded = 0;
  let lastReport = 0;
  const body = res.body;
  async function* chunks() {
    for await (const chunk of body!) {
      bytesDownloaded += chunk.byteLength;
      if (Date.now() - lastReport > 200) {
        lastReport = Date.now();
        emit({
          stage: 'downloading', version, bytesDownloaded, bytesTotal,
          percent: bytesTotal ? Math.min(75, 10 + Math.floor(bytesDownloaded / bytesTotal * 65)) : 45,
          message: `正在下载 ${fileName}...`,
        });
      }
      yield chunk;
    }
  }
  await pipeline(chunks(), createWriteStream(archive));
  emit({ stage: 'extracting', percent: 80, message: '正在解压安装包...', version });
  await pipeline(createReadStream(archive), zlib.createGunzip(), createWriteStream(candidate));
  await fs.chmod(candidate, 0o755);
}

// Both upgrade and rollback use a same-filesystem staging directory. Prepare a
// recovery copy before stopping anything. A failed rollback keeps its source.
async function installKernel(target: string | null, emit: Emit) {
  const bin = path.join(config.mihomoDir, 'mihomo');
  const backup = path.join(config.mihomoDir, 'mihomo.bak');
  const dir = await fs.mkdtemp(path.join(config.mihomoDir, '.mihomo-update-'));
  const candidate = path.join(dir, 'candidate');
  const previous = path.join(dir, 'previous');
  let keepRecovery = false;
  try {
    if (target && await getBinaryVersion() === target) {
      return { ok: true, version: target, message: `已安装 ${target}，保留现有备份` };
    }
    if (target) await downloadKernel(target, candidate, emit);
    else await fs.copyFile(backup, candidate);
    const version = await getBinaryVersion(candidate);
    if (!/^v\d+\.\d+\.\d+[^\s]*$/.test(version) || (target && target !== version)) {
      throw new Error('内核版本校验失败');
    }
    await testKernelConfig(candidate, path.join(config.mihomoDir, 'config.yaml'));
    emit({ stage: 'installing', percent: 90, message: '正在备份旧内核...', version });
    let hasOriginal = true;
    try {
      await fs.copyFile(bin, previous);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      hasOriginal = false;
    }
    if (target && hasOriginal) {
      const existing = await fs.lstat(backup).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (existing && !existing.isFile()) throw new Error('mihomo.bak 不是普通文件');
    }
    const wasRunning = await preflightReplacement();
    await stopMihomo();
    let replaced = false;
    try {
      await fs.rename(candidate, bin);
      replaced = true;
      emit({ stage: 'restarting', percent: 96, message: '正在启动并验证内核...', version });
      const started = await startMihomo({ expectedVersion: version, replacement: 'apply' });
      if (!started.started) throw new Error(started.message);
      // Commit the new backup only once the candidate is ready.
      if (target && hasOriginal) await fs.rename(previous, backup);
      return { ok: true, version, message: `内核已切换至 ${version}，${started.message}` };
    } catch (error) {
      try {
        if (replaced) {
          await stopMihomo();
          if (hasOriginal) await fs.rename(previous, bin);
          else await fs.unlink(bin);
        }
        if (wasRunning) {
          const restored = await startMihomo({ replacement: 'recover' });
          if (!restored.started) throw new Error(restored.message);
        }
      } catch (recovery) {
        keepRecovery = true;
        throw new Error(`内核切换失败 (${error})，恢复未完成: ${recovery}，暂存文件位于 ${dir}`);
      }
      throw new Error(`内核切换失败，已恢复原状态: ${error}`);
    }
  } finally {
    if (!keepRecovery) await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function runKernelUpdate(emit: Emit, targetVersion?: string): Promise<void> {
  try {
    emit({ stage: 'checking', percent: 5, message: '正在检查目标版本...' });
    const version = targetVersion ?? (await checkLatestRelease()).latestVersion;
    if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('非法版本号格式');
    const result = await installKernel(version, emit);
    emit({ stage: 'done', percent: 100, message: result.message, version });
  } catch (err) {
    emit({ stage: 'error', percent: 0, message: `更新失败: ${err}` });
  }
}

export function rollbackKernelBinary() {
  return installKernel(null, () => {});
}
