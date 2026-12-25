import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { config } from '../config.js';
import { readCurrentConfig } from './configFile.js';

export interface RouteRuleInput {
  type: string;
  payload: string;
  proxy: string;
  size?: number;
}

export interface RouteMatchResult {
  domain: string;
  matchedRule: RouteRuleInput | null;
  matchedSubRule: string | null;
  unresolvedBeforeMatch: RouteRuleInput[];
  confidence: 'exact' | 'possible-earlier-dynamic' | 'unresolved';
}

interface ProviderDef {
  behavior?: string;
  format?: string;
  path?: string;
  url?: string;
}

function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/\.$/, '');
}

function ipToUint32(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const v = Number(part);
    if (v < 0 || v > 255) return null;
    num = (num << 8) | v;
  }
  return num >>> 0;
}

function matchIpv4Cidr(ip: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipToUint32(ip);
  const netNum = ipToUint32(net);
  if (ipNum === null || netNum === null) return false;
  if (prefix === 0) return true;
  const mask = (~0 << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function matchDomainPattern(domain: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase().replace(/^['"]|['"]$/g, '');
  if (!p) return false;
  if (p.startsWith('+.')) {
    const suffix = p.slice(2);
    return domain === suffix || domain.endsWith(`.${suffix}`);
  }
  if (p.startsWith('.')) {
    const suffix = p.slice(1);
    return domain.endsWith(`.${suffix}`);
  }
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    if (!domain.endsWith(`.${suffix}`)) return false;
    const head = domain.slice(0, -(suffix.length + 1));
    return !head.includes('.');
  }
  return domain === p;
}

function matchSingleRule(typeRaw: string, payloadRaw: string, domain: string, ips: string[]): boolean {
  const type = typeRaw.trim().toUpperCase();
  const payload = payloadRaw.trim().toLowerCase();
  if (type === 'DOMAIN') return domain === payload;
  if (type === 'DOMAIN-SUFFIX') return domain === payload || domain.endsWith(`.${payload}`);
  if (type === 'DOMAIN-KEYWORD') return Boolean(payload) && domain.includes(payload);
  if (type === 'DOMAIN-REGEX') {
    try {
      return new RegExp(payloadRaw.trim(), 'i').test(domain);
    } catch {
      return false;
    }
  }
  if (type === 'IP-CIDR' || type === 'IP-CIDR6') {
    const cidr = payloadRaw.trim().split(',')[0];
    return ips.some((ip) => matchIpv4Cidr(ip, cidr));
  }
  return false;
}

async function resolveProviderFile(def: ProviderDef): Promise<string | null> {
  const baseDir = await fs.realpath(config.mihomoDir).catch(() => path.resolve(config.mihomoDir));
  let target: string;
  if (def.path) {
    target = path.resolve(baseDir, def.path);
  } else if (def.url) {
    const hash = crypto.createHash('md5').update(def.url).digest('hex');
    target = path.join(baseDir, 'rules', hash);
  } else {
    return null;
  }
  const realTarget = await fs.realpath(target).catch(() => null);
  if (!realTarget) return null;
  // Keep reads strictly inside mihomoDir (prevents symlink traversal)
  if (realTarget !== baseDir && !realTarget.startsWith(baseDir + path.sep)) return null;
  return realTarget;
}

function parseRuleSetLines(raw: string, format: string): string[] {
  if (format === 'yaml' || format === 'yml') {
    try {
      const parsed = yaml.load(raw) as { payload?: unknown } | unknown[];
      if (Array.isArray(parsed)) return parsed.map(String);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.payload)) {
        return parsed.payload.map(String);
      }
    } catch {
      // fall through to line parser
    }
  }
  const lines: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line === 'payload:') continue;
    const stripped = line.startsWith('- ') ? line.slice(2).trim() : line;
    lines.push(stripped.replace(/^['"]|['"]$/g, ''));
  }
  return lines;
}

async function matchRuleProvider(
  providerName: string,
  def: ProviderDef | undefined,
  domain: string,
  ips: string[],
): Promise<{ status: 'matched'; subRule: string } | { status: 'no-match' } | { status: 'unresolved' }> {
  if (!def) return { status: 'unresolved' };
  const format = (def.format || 'yaml').toLowerCase();
  if (format === 'mrs') return { status: 'unresolved' };
  const filePath = await resolveProviderFile(def);
  if (!filePath) return { status: 'unresolved' };
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch {
    return { status: 'unresolved' };
  }

  const behavior = (def.behavior || 'classical').toLowerCase();
  const entries = parseRuleSetLines(raw, format);

  for (const entry of entries) {
    if (behavior === 'domain') {
      if (matchDomainPattern(domain, entry)) {
        return { status: 'matched', subRule: `${providerName}: ${entry}` };
      }
    } else if (behavior === 'ipcidr') {
      if (ips.some((ip) => matchIpv4Cidr(ip, entry))) {
        return { status: 'matched', subRule: `${providerName}: ${entry}` };
      }
    } else {
      // classical: TYPE,PAYLOAD[,no-resolve]
      const parts = entry.split(',');
      if (parts.length >= 2 && matchSingleRule(parts[0], parts[1], domain, ips)) {
        return { status: 'matched', subRule: `${providerName}: ${entry}` };
      }
    }
  }
  return { status: 'no-match' };
}

export async function matchRouteLocally(
  rawDomain: string,
  rules: RouteRuleInput[],
  ips: string[] = [],
): Promise<RouteMatchResult> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) {
    return {
      domain: '',
      matchedRule: null,
      matchedSubRule: null,
      unresolvedBeforeMatch: [],
      confidence: 'unresolved',
    };
  }
  const effectiveIps = ipToUint32(domain) !== null && !ips.includes(domain) ? [domain, ...ips] : ips;

  let providerDefs: Record<string, ProviderDef> = {};
  try {
    const cfg = await readCurrentConfig();
    if (cfg.content) {
      const parsed = yaml.load(cfg.content) as Record<string, unknown>;
      if (parsed && typeof parsed['rule-providers'] === 'object' && parsed['rule-providers'] !== null) {
        providerDefs = parsed['rule-providers'] as Record<string, ProviderDef>;
      }
    }
  } catch {
    // ignore config parse errors
  }

  const unresolvedBeforeMatch: RouteRuleInput[] = [];
  const providerCache = new Map<
    string,
    { status: 'matched'; subRule: string } | { status: 'no-match' } | { status: 'unresolved' }
  >();

  for (const rule of rules) {
    const type = rule.type.toUpperCase();
    if (type === 'MATCH') {
      return {
        domain,
        matchedRule: rule,
        matchedSubRule: null,
        unresolvedBeforeMatch,
        confidence: unresolvedBeforeMatch.length > 0 ? 'possible-earlier-dynamic' : 'exact',
      };
    }

    if (
      type === 'DOMAIN' ||
      type === 'DOMAIN-SUFFIX' ||
      type === 'DOMAIN-KEYWORD' ||
      type === 'DOMAIN-REGEX' ||
      type === 'IP-CIDR' ||
      type === 'IP-CIDR6'
    ) {
      if (matchSingleRule(type, rule.payload || '', domain, effectiveIps)) {
        return {
          domain,
          matchedRule: rule,
          matchedSubRule: null,
          unresolvedBeforeMatch,
          confidence: unresolvedBeforeMatch.length > 0 ? 'possible-earlier-dynamic' : 'exact',
        };
      }
      continue;
    }

    if (type === 'RULE-SET') {
      const name = rule.payload || '';
      let res = providerCache.get(name);
      if (!res) {
        res = await matchRuleProvider(name, providerDefs[name], domain, effectiveIps);
        providerCache.set(name, res);
      }
      if (res.status === 'matched') {
        return {
          domain,
          matchedRule: rule,
          matchedSubRule: res.subRule,
          unresolvedBeforeMatch,
          confidence: unresolvedBeforeMatch.length > 0 ? 'possible-earlier-dynamic' : 'exact',
        };
      }
      if (res.status === 'unresolved') {
        unresolvedBeforeMatch.push(rule);
      }
      continue;
    }

    // Dynamic rules that require kernel GeoDB / process / ASN context
    if (type === 'GEOIP' || type === 'GEOSITE' || type === 'IP-ASN' || type === 'AND' || type === 'OR' || type === 'NOT') {
      unresolvedBeforeMatch.push(rule);
    }
  }

  return {
    domain,
    matchedRule: null,
    matchedSubRule: null,
    unresolvedBeforeMatch,
    confidence: 'unresolved',
  };
}
