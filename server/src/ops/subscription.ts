import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, getStudioDataDir } from '../config.js';
import {
  computeConfigDiff,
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

async function loadRawSubscriptions(): Promise<SubscriptionItem[]> {
  await fs.mkdir(getStudioDataDir(), { recursive: true });
  let items: SubscriptionItem[] = [];
  try {
    const raw = await fs.readFile(getStorePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }

  // Auto-seed MIHOMO_LINK env variable if present and not yet registered
  if (config.mihomoLink && !items.some((i) => i.url === config.mihomoLink)) {
    items.unshift({
      id: 'env-default',
      name: '默认环境变量订阅 (MIHOMO_LINK)',
      url: config.mihomoLink,
      fromEnv: true,
      lastUpdated: null,
      lastError: null,
      userInfo: null,
    });
    await saveRawSubscriptions(items);
  }

  return items;
}

async function saveRawSubscriptions(items: SubscriptionItem[]): Promise<void> {
  await fs.mkdir(getStudioDataDir(), { recursive: true });
  await fs.writeFile(getStorePath(), JSON.stringify(items, null, 2), 'utf8');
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

export async function deleteSubscription(id: string): Promise<{ deleted: boolean }> {
  const items = await loadRawSubscriptions();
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

export async function previewSubscriptionUpdate(target: { id?: string; url?: string }): Promise<{
  validation: ConfigValidation;
  userInfo: SubscriptionUserInfo | null;
  diff: { patch: string; addedLines: number; removedLines: number; changed: boolean };
  size: number;
}> {
  const { items, item, url } = await resolveSubscriptionTarget(target);
  const { content, userInfo } = await fetchSubscriptionContent(url);
  const validation = validateYamlContent(content);
  const diff = await computeConfigDiff(content, 'subscription-preview.yaml');

  if (item && userInfo) {
    item.userInfo = userInfo;
    await saveRawSubscriptions(items);
  }

  return {
    validation,
    userInfo,
    diff,
    size: Buffer.byteLength(content, 'utf8'),
  };
}

export async function applySubscriptionUpdate(
  target: { id?: string; url?: string },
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
    const result = await saveConfigContent(content, {
      reloadMode,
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
