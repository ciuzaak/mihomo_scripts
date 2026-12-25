import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { createTwoFilesPatch } from 'diff';
import { config, getBackupsDir, getStudioDataDir } from '../config.js';
import { preflightReplacement, hotReloadConfig, restartMihomo, stopMihomo, testKernelConfig } from './process.js';
import {
  flagStatus, planFlagChange, preferencesPath, prepareLiveChange, syncEditorPreferences, withOverrides,
  type Flag, type Preferences,
} from './runtimeFlags.js';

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

export class ConfigConflictError extends Error {
  constructor(message = '磁盘上的配置已更改，草稿尚未保存。请先复制草稿，再刷新配置并合并修改。') {
    super(message);
  }
}

function digest(content: string) {
  return createHash('sha256').update(content).digest('hex');
}

export async function readCurrentConfig(): Promise<{
  content: string;
  digest: string;
  size: number;
  mtime: string | null;
  validation: ConfigValidation;
}> {
  const cfgPath = getConfigPath();
  try {
    const [content, stat] = await Promise.all([fs.readFile(cfgPath, 'utf8'), fs.stat(cfgPath)]);
    return {
      content,
      digest: digest(content),
      size: stat.size,
      mtime: stat.mtime.toISOString(),
      validation: validateYamlContent(content),
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return {
      content: '',
      digest: digest(''),
      size: 0,
      mtime: null,
      validation: { valid: false, error: 'config.yaml 不存在' },
    };
  }
}

async function prepareBackup(previous: string, label: string) {
  try {
    await fs.copyFile(getConfigPath(), previous);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const backupsDir = getBackupsDir();
  await fs.mkdir(backupsDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'backup';
  const filename = `config-${stamp}-${safeLabel}-${randomUUID()}.yaml`;
  const legacy = getConfigPath() + '.bak';
  const staged = path.join(path.dirname(previous), 'legacy');
  const saved = path.join(path.dirname(previous), 'old-legacy');
  const existing = await fs.lstat(legacy).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (existing && !existing.isFile()) throw new Error('config.yaml.bak 不是普通文件');
  await fs.copyFile(previous, staged);
  await fs.chmod(staged, 0o600);
  if (existing) await fs.copyFile(legacy, saved);
  else await fs.rename(staged, legacy);

  // Preserve an existing CLI backup until the new config is known to work.
  // A failed restore must never prune the very snapshot being restored.
  const archive = path.join(backupsDir, filename);
  await fs.copyFile(previous, archive);
  let replaced = false;
  return {
    filename,
    async publish() {
      if (!existing) return;
      await fs.rename(staged, legacy);
      replaced = true;
    },
    async undo() {
      if (replaced) await fs.rename(saved, legacy);
      await fs.rm(archive, { force: true }).catch(() => {});
    },
  };
}

async function pruneBackups(latest: string) {
  const dir = getBackupsDir();
  const files = (await fs.readdir(dir))
    .filter((f) => f.startsWith('config-') && f.endsWith('.yaml') && f !== latest)
    .sort().reverse();
  for (const stale of files.slice(19)) await fs.rm(path.join(dir, stale));
}

export async function computeConfigDiff(
  newContent: string, newLabel = 'new-config.yaml', currentContent?: string,
): Promise<{
  patch: string;
  addedLines: number;
  removedLines: number;
  changed: boolean;
}> {
  const current = currentContent ?? (await readCurrentConfig()).content;
  const patch = createTwoFilesPatch('config.yaml (current)', newLabel, current, newContent, '', '', {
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

export async function updateRuntimeFlags(changes: unknown) {
  const current = await readCurrentConfig();
  const { content, prefs, live } = await planFlagChange(current.content, changes);
  if (Object.keys(live).length) {
    await saveConfigContent(content, { prefs, live, backupLabel: 'flags', expected: current.content });
  }
  return flagStatus(content);
}

export async function saveConfigContent(
  content: string,
  options?: {
    reloadMode?: 'none' | 'hot' | 'restart';
    backupLabel?: string;
    prefs?: Preferences;
    live?: Preferences['overrides'];
    expected?: string;
  },
): Promise<{
  saved: boolean;
  backupName: string | null;
  validation: ConfigValidation;
  reloadMessage?: string;
  syncedFlags?: Flag[];
}> {
  const validation = validateYamlContent(content);
  if (!validation.valid) {
    throw new Error(`YAML 校验失败: ${validation.error}`);
  }

  let effectivePrefs = options?.prefs;
  let syncedFlags: Flag[] = [];
  if (!effectivePrefs) {
    if (options?.backupLabel === 'editor') {
      const synced = await syncEditorPreferences(content);
      effectivePrefs = synced.prefs;
      syncedFlags = synced.syncedFlags;
    } else {
      content = await withOverrides(content);
    }
  }
  const mode = options?.reloadMode ?? 'none';
  if (!['hot', 'restart', 'none'].includes(mode)) throw new Error('无效的重载方式');
  const cfgPath = getConfigPath();
  const dir = await fs.mkdtemp(`${cfgPath}.tmp-`);
  const candidate = path.join(dir, 'candidate.yaml');
  const previous = path.join(dir, 'previous.yaml');
  const stagedFlags = path.join(dir, 'flags.json');
  let keepRecovery = false;
  try {
    if (effectivePrefs) {
      await fs.mkdir(getStudioDataDir(), { recursive: true, mode: 0o700 });
      await fs.writeFile(stagedFlags, JSON.stringify(effectivePrefs, null, 2) + '\n', { mode: 0o600 });
    }
    await fs.writeFile(candidate, content, { mode: 0o600 });
    await testKernelConfig(path.join(config.mihomoDir, 'mihomo'), candidate);
    const wasRunning = mode === 'restart' && await preflightReplacement();
    const live = options?.live ? await prepareLiveChange(options.live) : null;
    if (options?.expected !== undefined && (await readCurrentConfig()).content !== options.expected) {
      throw new ConfigConflictError();
    }
    const backup = await prepareBackup(previous, options?.backupLabel || 'edit');
    const backupName = backup?.filename ?? null;
    try {
      await fs.rename(candidate, cfgPath);
    } catch (err) {
      await backup?.undo();
      throw err;
    }
    try {
      let reloadMessage: string | undefined;
      if (live) await live.apply();
      if (mode === 'hot') reloadMessage = (await hotReloadConfig()).message;
      if (mode === 'restart') reloadMessage = (await restartMihomo({ replacement: 'apply' })).message;
      await backup?.publish();
      // Keep the old preferences until both the config and the kernel are ready.
      if (effectivePrefs) await fs.rename(stagedFlags, preferencesPath());
      // Retention is best effort after commit. A cleanup error must not roll back a working config.
      if (backupName) await pruneBackups(backupName).catch(() => {});
      return {
        saved: true,
        backupName,
        validation,
        reloadMessage,
        ...(syncedFlags.length ? { syncedFlags } : {}),
      };
    } catch (err) {
      try {
        keepRecovery = true;
        if (backupName) await fs.rename(previous, cfgPath);
        else await fs.unlink(cfgPath);
        await backup?.undo();
        keepRecovery = false;
        if (live) await live.rollback();
        if (mode === 'restart') {
          if (wasRunning) await restartMihomo({ replacement: 'recover' });
          else await stopMihomo();
        } else if (mode === 'hot' && backupName) {
          await hotReloadConfig();
        }
      } catch (restoreErr) {
        const hint = keepRecovery ? `，暂存目录 ${dir}` : '';
        throw new Error(`配置应用失败 (${err})，恢复未完成，请检查配置和服务状态: ${restoreErr}${hint}`);
      }
      throw new Error(`配置应用失败，已恢复原配置: ${err}`);
    }
  } finally {
    if (!keepRecovery) await fs.rm(dir, { recursive: true, force: true });
  }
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

async function backupPlan(name: string) {
  const raw = await fs.readFile(resolveBackupPath(name), 'utf8');
  const current = (await readCurrentConfig()).content;
  const effective = await withOverrides(raw);
  return { current, effective, digest: digest(JSON.stringify([name, raw, current, effective])) };
}

export async function previewConfigBackup(name: string) {
  const plan = await backupPlan(name);
  const diff = await computeConfigDiff(plan.effective, name, plan.current);
  return { ...diff, digest: plan.digest };
}

export async function restoreConfigBackup(
  name: string,
  previewDigest: string,
  reloadMode: 'none' | 'hot' | 'restart' = 'hot',
): Promise<{ restored: string; reloadMessage?: string }> {
  const conflict = new ConfigConflictError('当前配置或备份已变化，请重新预览备份');
  const plan = await backupPlan(name).catch((err) => {
    if (err.code === 'ENOENT') throw conflict;
    throw err;
  });
  if (plan.digest !== previewDigest) throw conflict;
  const res = await saveConfigContent(plan.effective, {
    reloadMode, expected: plan.current,
    backupLabel: 'pre-restore',
  });
  return {
    restored: path.basename(name),
    reloadMessage: res.reloadMessage,
  };
}
