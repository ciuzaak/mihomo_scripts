import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { planSubscription, type Preferences } from './runtimeFlags.js';
import { config, getStudioDataDir } from '../config.js';
import {
  computeConfigDiff,
  readCurrentConfig,
  saveConfigContent,
  validateYamlContent,
  type ConfigValidation,
} from './configFile.js';

export interface SubscriptionUserInfo {
  upload: number;
  download: number;
  total: number;
  expire: number | null;
}

export interface SubscriptionItem {
  id: string;
  name: string;
  url: string;
  fromEnv?: boolean;
  lastUpdated: string | null;
  lastError: string | null;
  userInfo: SubscriptionUserInfo | null;
}

function getStorePath(): string {
  return path.join(getStudioDataDir(), 'subscriptions.json');
}

function parseUserInfoHeader(headerValue: string | null): SubscriptionUserInfo | null {
  if (!headerValue) return null;
  const map: Record<string, number> = {};
  for (const part of headerValue.split(';')) {
    const [k, v] = part.trim().split('=');
    if (k && v && Number.isFinite(Number(v))) {
      map[k.trim().toLowerCase()] = Number(v);
    }
  }
  if (map.total === undefined && map.upload === undefined && map.download === undefined) {
    return null;
  }
  return {
    upload: map.upload || 0,
    download: map.download || 0,
    total: map.total || 0,
    expire: map.expire ?? null,
  };
}

export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    const hasQuery = u.search.length > 1;
    const maskedPath =
      u.pathname.length > 18
        ? `${u.pathname.slice(0, 10)}...${u.pathname.slice(-4)}`
        : u.pathname;
    return `${u.protocol}//${u.host}${maskedPath}${hasQuery ? '?***' : ''}`;
  } catch {
    return url.length > 24 ? `${url.slice(0, 12)}...${url.slice(-6)}` : url;
  }
}

const isEnv = (item: SubscriptionItem) => item.id === 'env-default' || item.fromEnv === true;
let environmentItem: SubscriptionItem | undefined;

async function readStore(): Promise<SubscriptionItem[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(getStorePath(), 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('订阅数据格式错误');
    return parsed;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return [];
  }
}

// All callers share the first migration; later reads see only atomic store replacements.
let migration: { dir: string; ready: Promise<void> } | undefined;
async function prepareStore(dir: string) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const items = await readStore();
  if (items.some(isEnv)) await saveRawSubscriptions(items);
}

async function loadRawSubscriptions(): Promise<SubscriptionItem[]> {
  const dir = getStudioDataDir();
  if (migration?.dir !== dir) {
    migration = { dir, ready: prepareStore(dir).catch((e) => {
      migration = undefined;
      throw e;
    }) };
  }
  await migration.ready;
  const items = (await readStore()).filter((item) => !isEnv(item));
  if (environmentItem?.url !== config.mihomoLink) environmentItem = undefined;
  if (config.mihomoLink) {
    environmentItem ??= {
      id: 'env-default',
      name: '默认环境变量订阅 (MIHOMO_LINK)',
      url: config.mihomoLink,
      fromEnv: true,
      lastUpdated: null,
      lastError: null,
      userInfo: null,
    };
    items.unshift(environmentItem);
  }
  return items;
}

async function saveRawSubscriptions(items: SubscriptionItem[]): Promise<void> {
  const temporary = `${getStorePath()}.${crypto.randomUUID()}`;
  try {
    const userItems = items.filter((i) => !isEnv(i));
    await fs.writeFile(temporary, JSON.stringify(userItems, null, 2), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, getStorePath());
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function listSubscriptions() {
  const items = await loadRawSubscriptions();
  return items.map((item) => ({
    ...item,
    maskedUrl: maskUrl(item.url),
    // Don't expose raw secret query params if seeded from env
    url: item.fromEnv ? maskUrl(item.url) : item.url,
  }));
}

export async function addSubscription(name: string, url: string) {
  const trimmedName = name.trim() || '新订阅源';
  const trimmedUrl = url.trim();
  if (!/^https?:\/\//i.test(trimmedUrl)) {
    throw new Error('订阅链接必须以 http:// 或 https:// 开头');
  }
  const items = await loadRawSubscriptions();
  const entry: SubscriptionItem = {
    id: crypto.randomUUID().slice(0, 8),
    name: trimmedName,
    url: trimmedUrl,
    lastUpdated: null,
    lastError: null,
    userInfo: null,
  };
  items.push(entry);
  await saveRawSubscriptions(items);
  return { ...entry, maskedUrl: maskUrl(entry.url) };
}

export async function updateSubscription(id: string, name: string, url: string) {
  if (id === 'env-default') throw new Error('环境订阅请通过 MIHOMO_LINK 管理');
  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  if (!trimmedName) throw new Error('订阅名称不能为空');
  if (!/^https?:\/\//i.test(trimmedUrl)) {
    throw new Error('订阅链接必须以 http:// 或 https:// 开头');
  }
  const items = await loadRawSubscriptions();
  const found = items.find((i) => i.id === id);
  if (!found) throw new Error('订阅不存在');
  found.name = trimmedName;
  found.url = trimmedUrl;
  await saveRawSubscriptions(items);
  return { ...found, maskedUrl: maskUrl(found.url) };
}

export async function deleteSubscription(id: string): Promise<{ deleted: boolean }> {
  const items = await loadRawSubscriptions();
  if (id === 'env-default') throw new Error('环境订阅请通过 MIHOMO_LINK 管理');
  const next = items.filter((i) => i.id !== id);
  if (next.length === items.length) {
    throw new Error('订阅不存在');
  }
  await saveRawSubscriptions(next);
  return { deleted: true };
}

async function fetchSubscriptionContent(url: string): Promise<{
  content: string;
  userInfo: SubscriptionUserInfo | null;
}> {
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('订阅链接必须以 http:// 或 https:// 开头');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'clash-verge/v2.0.0 mihomo-studio/1.0.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const content = await res.text();
    const userInfo = parseUserInfoHeader(res.headers.get('subscription-userinfo'));
    return { content, userInfo };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveSubscriptionTarget(idOrUrl: { id?: string; url?: string }) {
  const items = await loadRawSubscriptions();
  if (idOrUrl.id) {
    const found = items.find((i) => i.id === idOrUrl.id);
    if (!found) throw new Error('未找到指定的订阅源');
    return { items, item: found, url: found.url };
  }
  if (idOrUrl.url) {
    return { items, item: null, url: idOrUrl.url.trim() };
  }
  throw new Error('请提供订阅 ID 或链接');
}

const previewKey = crypto.randomBytes(32);

function digestOf(id: string | undefined, url: string, current: string, content: string, prefs?: Preferences) {
  return crypto.createHmac('sha256', previewKey)
    .update(JSON.stringify([id, url, current, content, prefs])).digest('hex');
}

export async function previewSubscriptionUpdate(target: { id?: string; url?: string }): Promise<{
  validation: ConfigValidation;
  userInfo: SubscriptionUserInfo | null;
  diff: { patch: string; addedLines: number; removedLines: number; changed: boolean };
  size: number;
  digest: string;
}> {
  const { items, item, url } = await resolveSubscriptionTarget(target);
  const { content, userInfo } = await fetchSubscriptionContent(url);
  const validation = validateYamlContent(content);
  const current = (await readCurrentConfig()).content;
  const plan = validation.valid ? await planSubscription(content) : null;
  const effective = plan?.content ?? content;
  const diff = await computeConfigDiff(effective, 'subscription-preview.yaml', current);

  if (item && userInfo) {
    item.userInfo = userInfo;
    await saveRawSubscriptions(items);
  }

  return {
    validation,
    userInfo,
    diff,
    digest: digestOf(item?.id, url, current, content, plan?.prefs),
    size: Buffer.byteLength(effective, 'utf8'),
  };
}

export async function applySubscriptionUpdate(
  target: { id?: string; url?: string; digest?: string },
  reloadMode: 'hot' | 'restart' | 'none' = 'hot',
): Promise<{
  ok: boolean;
  backupName: string | null;
  validation: ConfigValidation;
  userInfo: SubscriptionUserInfo | null;
  reloadMessage?: string;
}> {
  const { items, item, url } = await resolveSubscriptionTarget(target);

  try {
    const { content, userInfo } = await fetchSubscriptionContent(url);
    const current = (await readCurrentConfig()).content;
    const plan = await planSubscription(content);
    if (target.digest && digestOf(item?.id, url, current, content, plan.prefs) !== target.digest) {
      throw new Error('订阅源、订阅内容或本地配置已变化，请重新预览');
    }
    const result = await saveConfigContent(plan.content, {
      prefs: plan.prefs, expected: current, reloadMode,
      backupLabel: 'sub',
    });

    if (item) {
      item.lastUpdated = new Date().toISOString();
      item.lastError = null;
      if (userInfo) item.userInfo = userInfo;
      await saveRawSubscriptions(items);
    }

    return {
      ok: true,
      backupName: result.backupName,
      validation: result.validation,
      userInfo,
      reloadMessage: result.reloadMessage,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (item) {
      item.lastError = message;
      await saveRawSubscriptions(items);
    }
    throw err;
  }
}
