import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { createTwoFilesPatch } from 'diff';
import { config, getBackupsDir } from '../config.js';
import { hotReloadConfig, restartMihomo } from './process.js';

export interface ConfigValidation {
  valid: boolean;
  error?: string;
  stats?: {
    proxies: number;
    proxyGroups: number;
    rules: number;
    mode?: string;
    port?: number;
  };
}

export interface BackupEntry {
  name: string;
  size: number;
  mtime: string;
  isPrimaryBackup: boolean;
}

export function getConfigPath(): string {
  return path.join(config.mihomoDir, 'config.yaml');
}

export function validateYamlContent(content: string): ConfigValidation {
  if (!content.trim()) {
    return { valid: false, error: '配置内容不能为空' };
  }
  try {
    const parsed = yaml.load(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, error: '顶层 YAML 必须为键值对对象' };
    }
    const obj = parsed as Record<string, unknown>;
    const proxies = Array.isArray(obj.proxies) ? obj.proxies.length : 0;
    const proxyGroups = Array.isArray(obj['proxy-groups']) ? obj['proxy-groups'].length : 0;
    const rules = Array.isArray(obj.rules) ? obj.rules.length : 0;

    return {
      valid: true,
      stats: {
        proxies,
        proxyGroups,
        rules,
        mode: typeof obj.mode === 'string' ? obj.mode : undefined,
        port: typeof obj.port === 'number' ? obj.port : undefined,
      },
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function readCurrentConfig(): Promise<{
  content: string;
  size: number;
  mtime: string | null;
  validation: ConfigValidation;
}> {
  const cfgPath = getConfigPath();
  try {
    const [content, stat] = await Promise.all([fs.readFile(cfgPath, 'utf8'), fs.stat(cfgPath)]);
    return {
      content,
      size: stat.size,
      mtime: stat.mtime.toISOString(),
      validation: validateYamlContent(content),
    };
  } catch {
    return {
      content: '',
      size: 0,
      mtime: null,
      validation: { valid: false, error: 'config.yaml 不存在' },
    };
  }
}

export async function createConfigBackup(label = 'manual'): Promise<string | null> {
  const cfgPath = getConfigPath();
  try {
    const content = await fs.readFile(cfgPath, 'utf8');
    // Keep compatibility with legacy config.yaml.bak
    await fs.writeFile(path.join(config.mihomoDir, 'config.yaml.bak'), content, 'utf8');

    const backupsDir = getBackupsDir();
    await fs.mkdir(backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'backup';
    const filename = `config-${stamp}-${safeLabel}.yaml`;
    await fs.writeFile(path.join(backupsDir, filename), content, 'utf8');

    // Keep last 20 snapshots
    const files = (await fs.readdir(backupsDir))
      .filter((f) => f.endsWith('.yaml'))
      .sort()
      .reverse();
    for (const stale of files.slice(20)) {
      await fs.rm(path.join(backupsDir, stale), { force: true });
    }
    return filename;
  } catch {
    return null;
  }
}

export async function computeConfigDiff(newContent: string, newLabel = 'new-config.yaml'): Promise<{
  patch: string;
  addedLines: number;
  removedLines: number;
  changed: boolean;
}> {
  const current = await readCurrentConfig();
  const patch = createTwoFilesPatch('config.yaml (current)', newLabel, current.content, newContent, '', '', {
    context: 3,
  });

  let addedLines = 0;
  let removedLines = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines++;
    else if (line.startsWith('-') && !line.startsWith('---')) removedLines++;
  }

  return {
    patch,
    addedLines,
    removedLines,
    changed: addedLines > 0 || removedLines > 0,
  };
}

export async function saveConfigContent(
  content: string,
  options?: { reloadMode?: 'none' | 'hot' | 'restart'; backupLabel?: string },
): Promise<{
  saved: boolean;
  backupName: string | null;
  validation: ConfigValidation;
  reloadMessage?: string;
}> {
  const validation = validateYamlContent(content);
  if (!validation.valid) {
    throw new Error(`YAML 校验失败: ${validation.error}`);
  }

  const backupName = await createConfigBackup(options?.backupLabel || 'edit');
  const cfgPath = getConfigPath();
  const tmpPath = `${cfgPath}.tmp-${Date.now()}`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, cfgPath);

  let reloadMessage: string | undefined;
  const reloadMode = options?.reloadMode ?? 'none';
  if (reloadMode === 'hot') {
    const res = await hotReloadConfig();
    reloadMessage = res.message;
  } else if (reloadMode === 'restart') {
    const res = await restartMihomo();
    reloadMessage = res.message;
  }

  return {
    saved: true,
    backupName,
    validation,
    reloadMessage,
  };
}

export async function listConfigBackups(): Promise<BackupEntry[]> {
  const entries: BackupEntry[] = [];

  const legacyPath = path.join(config.mihomoDir, 'config.yaml.bak');
  try {
    const st = await fs.stat(legacyPath);
    entries.push({
      name: 'config.yaml.bak',
      size: st.size,
      mtime: st.mtime.toISOString(),
      isPrimaryBackup: true,
    });
  } catch {
    // ignore
  }

  const backupsDir = getBackupsDir();
  try {
    const files = await fs.readdir(backupsDir);
    for (const file of files) {
      if (!file.endsWith('.yaml')) continue;
      const st = await fs.stat(path.join(backupsDir, file));
      entries.push({
        name: file,
        size: st.size,
        mtime: st.mtime.toISOString(),
        isPrimaryBackup: false,
      });
    }
  } catch {
    // ignore
  }

  return entries.sort((a, b) => b.mtime.localeCompare(a.mtime));
}

function resolveBackupPath(name: string): string {
  const safeName = path.basename(name);
  if (safeName === 'config.yaml.bak') {
    return path.join(config.mihomoDir, 'config.yaml.bak');
  }
  if (!/^config-[A-Za-z0-9_.-]+\.yaml$/.test(safeName)) {
    throw new Error('非法的备份文件名');
  }
  return path.join(getBackupsDir(), safeName);
}

export async function readBackupContent(name: string): Promise<string> {
  return fs.readFile(resolveBackupPath(name), 'utf8');
}

export async function restoreConfigBackup(
  name: string,
  reloadMode: 'none' | 'hot' | 'restart' = 'hot',
): Promise<{ restored: string; reloadMessage?: string }> {
  const content = await readBackupContent(name);
  const res = await saveConfigContent(content, {
    reloadMode,
    backupLabel: 'pre-restore',
  });
  return {
    restored: path.basename(name),
    reloadMessage: res.reloadMessage,
  };
}
