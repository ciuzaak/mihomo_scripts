import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { config } from '../config.js';
import { getBinaryVersion, startMihomo, stopMihomo } from './process.js';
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

export async function runKernelUpdate(
  emit: (ev: UpdateProgressEvent) => void,
  targetVersion?: string,
): Promise<void> {
  try {
    emit({ stage: 'checking', percent: 5, message: '正在检测 GitHub 最新稳定版...' });
    const check = await checkLatestRelease();
    const version = targetVersion || check.latestVersion;
    if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) {
      throw new Error(`非法版本号格式: ${version}`);
    }
    const binPath = path.join(config.mihomoDir, 'mihomo');
    const backupPath = path.join(config.mihomoDir, 'mihomo.bak');

    if (config.opsMode === 'sandbox') {
      // Simulate streaming download & install safely in sandbox dir
      emit({
        stage: 'downloading',
        percent: 15,
        message: `[Sandbox] 开始下载 mihomo-linux-${check.arch}-${version}.gz`,
        bytesDownloaded: 0,
        bytesTotal: 18_500_000,
        version,
      });

      for (let pct = 25; pct <= 75; pct += 15) {
        await new Promise((r) => setTimeout(r, 280));
        emit({
          stage: 'downloading',
          percent: pct,
          message: `[Sandbox] 模拟下载中 (${pct}%)...`,
          bytesDownloaded: Math.floor((18_500_000 * pct) / 100),
          bytesTotal: 18_500_000,
          version,
        });
      }

      emit({ stage: 'extracting', percent: 82, message: '[Sandbox] 正在解压并校验二进制...', version });
      await new Promise((r) => setTimeout(r, 250));

      emit({ stage: 'installing', percent: 90, message: '[Sandbox] 备份旧内核为 mihomo.bak 并替换...', version });
      try {
        await fs.copyFile(binPath, backupPath);
      } catch {
        // ignore if missing
      }
      await stopMihomo();
      await fs.writeFile(binPath, buildMockMihomoBinary(version), { mode: 0o755 });

      emit({ stage: 'restarting', percent: 95, message: '[Sandbox] 正在重启沙箱 Mihomo 进程...', version });
      const started = await startMihomo();
      emit({
        stage: 'done',
        percent: 100,
        message: `[Sandbox] 更新完成！当前版本 ${version} (${started.message})`,
        version,
      });
      return;
    }

    // Production real download & atomic install
    const fileName = `mihomo-linux-${check.arch}-${version}.gz`;
    const downloadUrl = `${RELEASES_URL}/download/${version}/${fileName}`;
    emit({
      stage: 'downloading',
      percent: 10,
      message: `正在下载 ${fileName}...`,
      version,
    });

    const res = await fetch(downloadUrl);
    if (!res.ok || !res.body) {
      throw new Error(`下载失败: HTTP ${res.status}`);
    }

    const totalBytes = Number(res.headers.get('content-length') || 0);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mihomo-update-'));
    const gzPath = path.join(tmpDir, fileName);
    const binTmpPath = path.join(tmpDir, 'mihomo');

    try {
      let downloaded = 0;
      const fileStream = createWriteStream(gzPath);
      const reader = res.body.getReader();
      let lastReport = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        fileStream.write(value);
        downloaded += value.byteLength;
        const now = Date.now();
        if (now - lastReport > 200) {
          lastReport = now;
          const pct = totalBytes > 0 ? Math.min(75, 10 + Math.floor((downloaded / totalBytes) * 65)) : 45;
          emit({
            stage: 'downloading',
            percent: pct,
            message: `正在下载 ${fileName}...`,
            bytesDownloaded: downloaded,
            bytesTotal: totalBytes || undefined,
            version,
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        fileStream.end(() => resolve());
        fileStream.on('error', reject);
      });

      emit({ stage: 'extracting', percent: 80, message: '正在解压 .gz 安装包...', version });
      const gzHandle = await fs.open(gzPath, 'r');
      const srcStream = Readable.from(gzHandle.createReadStream());
      await pipeline(srcStream, zlib.createGunzip(), createWriteStream(binTmpPath));
      await fs.chmod(binTmpPath, 0o755);

      emit({ stage: 'installing', percent: 90, message: '正在备份旧内核并原子替换...', version });
      try {
        await fs.copyFile(binPath, backupPath);
      } catch {
        // ignore if no existing binary
      }

      await stopMihomo();
      await fs.copyFile(binTmpPath, binPath);
      await fs.chmod(binPath, 0o755);

      emit({ stage: 'restarting', percent: 96, message: '正在启动新版本 Mihomo...', version });
      const started = await startMihomo();

      emit({
        stage: 'done',
        percent: 100,
        message: `内核已更新至 ${version}！${started.message}`,
        version,
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emit({ stage: 'error', percent: 0, message: `更新失败: ${message}` });
  }
}

export async function rollbackKernelBinary(): Promise<{ ok: boolean; version: string; message: string }> {
  const binPath = path.join(config.mihomoDir, 'mihomo');
  const backupPath = path.join(config.mihomoDir, 'mihomo.bak');

  try {
    await fs.access(backupPath);
  } catch {
    throw new Error('未找到 mihomo.bak 备份文件，无法回退');
  }

  await stopMihomo();
  await fs.copyFile(backupPath, binPath);
  await fs.chmod(binPath, 0o755);
  const started = await startMihomo();
  const version = await getBinaryVersion();

  return {
    ok: true,
    version,
    message: `已回退内核至 ${version} (${started.message})`,
  };
}
