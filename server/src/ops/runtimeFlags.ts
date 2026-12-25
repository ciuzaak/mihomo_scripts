import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import yaml from 'js-yaml';
import { isMap, isScalar, parseDocument } from 'yaml';
import { config, getStudioDataDir } from '../config.js';
import { hotReloadConfig } from './process.js';

const defaults = { 'allow-lan': false, ipv6: true, 'unified-delay': false, 'tcp-concurrent': false };
export type Flag = keyof typeof defaults;
const keys = Object.keys(defaults) as Flag[];
type Values = Partial<Record<Flag, boolean>>;
type Changes = Partial<Record<Flag, boolean | null>>;

// A missing upstream key must remain absent on reset, not become an explicit false.
export interface Preferences {
  defaults: Values;
  overrides: Values;
}

export function preferencesPath() {
  return path.join(getStudioDataDir(), 'runtime-flags.json');
}

function validFlags(value: unknown, nullable = false): value is Changes {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, v]) =>
      Object.hasOwn(defaults, key) && (typeof v === 'boolean' || (nullable && v === null))));
}

export async function readPreferences(): Promise<Preferences | null> {
  let raw;
  try {
    raw = await fs.readFile(preferencesPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const state = JSON.parse(raw);
  if (!validFlags(state?.defaults) || !validFlags(state?.overrides)) {
    throw new Error('持久化开关数据无效，请检查 runtime-flags.json');
  }
  return { defaults: state.defaults, overrides: state.overrides };
}

function configMap(text: string) {
  const data = yaml.load(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的 YAML 配置');
  return data as Record<string, unknown>;
}

function configured(text: string) {
  const data = configMap(text);
  const values: Values = {};
  for (const key of keys) {
    const value = data[key];
    if (typeof value === 'boolean') values[key] = value;
    else if (value != null) throw new Error(`配置项 ${key} 必须是布尔值`);
  }
  return values;
}

// Edit only the four root scalars. Keep unrelated comments, quotes, long rules,
// line endings and nested fields such as dns.ipv6 byte-for-byte in block maps.
export function applyFlags(text: string, changes: Changes): string {
  const touched = keys.filter((key) => Object.hasOwn(changes, key));
  if (!touched.length) return text;
  const expected = configMap(text);
  if (touched.every((key) => changes[key] === expected[key] ||
    (changes[key] == null && !Object.hasOwn(expected, key)))) return text;
  const doc = parseDocument(text, { strict: false });
  const root = doc.contents;
  if (!isMap(root) || doc.errors.length) throw new Error('无法安全修改 YAML 顶层开关');
  const edits: { start: number; end: number; value: string }[] = [];
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const extra: string[] = [];
  for (const key of touched) {
    const value = changes[key];
    const pair = root.items.find((item) => isScalar(item.key) && item.key.value === key);
    if (value == null) delete expected[key];
    else expected[key] = value;
    if (root.flow) {
      if (value == null) doc.delete(key);
      else doc.set(key, value);
    } else if (!pair) {
      if (value != null) extra.push(`${key}: ${value}`);
    } else {
      if (!isScalar(pair.key) || !pair.key.range || !isScalar(pair.value) ||
          !pair.value.range || pair.value.anchor) {
        throw new Error(`无法安全修改 ${key}，请使用普通布尔值`);
      }
      const [start, end] = pair.value.range;
      if (value == null) {
        const from = pair.key.range[0];
        const next = text.indexOf('\n', end);
        const clean = next >= 0 && !text.slice(end, next).trim();
        const indent = text.slice(text.lastIndexOf('\n', from - 1) + 1, from).match(/ *$/)?.[0] || '';
        edits.push({ start: clean ? from - indent.length : from, end: clean ? next + 1 : end, value: '' });
      } else if (pair.value.value !== value) {
        edits.push({ start, end, value: String(value) });
      }
    }
  }
  let result = text;
  if (root.flow) {
    result = doc.toString({ lineWidth: 0 });
  } else {
    if (extra.length && root.range) {
      const at = root.range[0];
      const indent = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).match(/ *$/)?.[0] || '';
      const start = at - indent.length;
      edits.push({ start, end: start, value: extra.map((item) => indent + item + newline).join('') });
    }
    for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
      result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
    }
    if (!Object.keys(expected).length) result += newline + '{}' + newline;
  }
  if (!isDeepStrictEqual(configMap(result), expected)) {
    throw new Error('修改会影响开关以外的配置，已中止');
  }
  return result;
}

export async function flagStatus(content: string) {
  const saved = await readPreferences();
  const flags = configured(content);
  return {
    values: { ...defaults, ...flags },
    defaults: { ...defaults, ...(saved?.defaults ?? flags) },
    overrides: saved?.overrides ?? {},
  };
}

export async function planFlagChange(content: string, change: unknown) {
  if (!validFlags(change, true) || !Object.keys(change).length) {
    throw new Error('请选择有效开关，值只能是 true、false 或 null');
  }
  const prefs = await readPreferences() ?? { defaults: configured(content), overrides: {} };
  const edits: Changes = {};
  const live: Values = {};
  for (const key of keys) {
    if (!Object.hasOwn(change, key)) continue;
    const value = change[key];
    if (value == null) {
      if (!Object.hasOwn(prefs.overrides, key)) continue;
      delete prefs.overrides[key];
      edits[key] = prefs.defaults[key] ?? null;
    } else {
      prefs.overrides[key] = value;
      edits[key] = value;
    }
    live[key] = edits[key] ?? defaults[key];
  }
  return { content: applyFlags(content, { ...edits, ...prefs.overrides }), prefs, live };
}

export async function planSubscription(raw: string) {
  const overrides = (await readPreferences())?.overrides ?? {};
  return {
    content: applyFlags(raw, overrides),
    prefs: { defaults: configured(raw), overrides },
  };
}

export async function withOverrides(text: string) {
  return applyFlags(text, (await readPreferences())?.overrides ?? {});
}

// When a user edits config.yaml directly in the YAML editor, sync any modified
// pinned flags instead of blocking the save with a conflict error.
export async function syncEditorPreferences(text: string): Promise<{
  prefs?: Preferences;
  syncedFlags: Flag[];
}> {
  const saved = await readPreferences();
  if (!saved || !Object.keys(saved.overrides).length) {
    return { syncedFlags: [] };
  }
  const edited = configured(text);
  const nextOverrides: Values = { ...saved.overrides };
  const syncedFlags: Flag[] = [];
  for (const key of keys) {
    if (!Object.hasOwn(saved.overrides, key)) continue;
    const pinnedVal = saved.overrides[key];
    const editedVal = edited[key];
    if (editedVal !== pinnedVal) {
      if (editedVal === undefined) {
        delete nextOverrides[key];
      } else {
        nextOverrides[key] = editedVal;
      }
      syncedFlags.push(key);
    }
  }
  if (!syncedFlags.length) return { syncedFlags: [] };
  return {
    prefs: { defaults: saved.defaults, overrides: nextOverrides },
    syncedFlags,
  };
}

async function kernelFlags(patch?: Values): Promise<Values> {
  const res = await fetch(`${config.mihomoApiUrl}/configs`, {
    method: patch ? 'PATCH' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(config.mihomoSecret ? { Authorization: `Bearer ${config.mihomoSecret}` } : {}),
    },
    body: patch ? JSON.stringify(patch) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`内核开关请求失败 (HTTP ${res.status})`);
  return patch ? {} : await res.json() as Values;
}

// Capture only the runtime values we will change, before replacing config.yaml.
export async function prepareLiveChange(next: Values) {
  if (config.opsMode === 'sandbox') return null;
  if (config.readOnlyProxy) throw new Error('只读代理模式下无法修改内核开关');
  const before = await kernelFlags();
  const previous: Values = {};
  for (const key of keys) {
    if (next[key] === undefined) continue;
    if (typeof before[key] !== 'boolean') throw new Error(`无法读取当前 ${key}`);
    previous[key] = before[key];
  }
  // Mihomo v1.19.35 acknowledges PATCH for unified-delay but ignores the value.
  const reload = next['unified-delay'] !== undefined && next['unified-delay'] !== previous['unified-delay'];
  async function apply(values: Values) {
    if (reload) await hotReloadConfig();
    else await kernelFlags(values);
    const actual = await kernelFlags();
    for (const key of keys) {
      if (values[key] !== undefined && actual[key] !== values[key]) {
        throw new Error(`内核未应用 ${key}`);
      }
    }
  }
  return { apply: () => apply(next), rollback: () => apply(previous) };
}
