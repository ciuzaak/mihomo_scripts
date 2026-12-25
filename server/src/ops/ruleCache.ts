import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';

export function defaultRulePath(url: string) {
  return path.join('rules', createHash('md5').update(url).digest('hex'));
}

type Provider = { type?: string; path?: string; url?: string };

// Only the kernel's generated HTTP paths are disposable. Explicit paths
// (including legacy rule_provider/) may be shared with user-managed files.
export async function flushRuleCache(dir: string): Promise<string[]> {
  const root = await fs.realpath(dir);
  const rules = path.join(root, 'rules');
  if (!(await fs.lstat(rules).catch(() => null))?.isDirectory()) return [];
  const text = await fs.readFile(path.join(root, 'config.yaml'), 'utf8').catch(() => null);
  if (!text) return [];
  const cfg = yaml.load(text) as Record<string, Record<string, Provider>> | null;
  const candidates = new Set<string>();
  const protectedPaths = new Set<string>();
  for (const section of ['rule-providers', 'proxy-providers']) {
    for (const provider of Object.values(cfg?.[section] ?? {})) {
      if (typeof provider?.path === 'string' && provider.path) {
        const file = path.resolve(root, provider.path);
        protectedPaths.add(await fs.realpath(file).catch(() => file));
      } else if (section === 'rule-providers' && provider?.type === 'http' &&
        typeof provider.url === 'string' && /^https?:\/\//i.test(provider.url)) {
        candidates.add(defaultRulePath(provider.url));
      }
    }
  }
  const removed: string[] = [];
  for (const relative of candidates) {
    const file = path.join(root, relative);
    if (protectedPaths.has(file) || !(await fs.lstat(file).catch(() => null))?.isFile()) continue;
    await fs.unlink(file);
    removed.push(relative);
  }
  return removed;
}
