import { defaultRulePath } from './ruleCache.js';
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
  disabled?: boolean;
  extra?: { disabled?: boolean };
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

// The controller emits DomainSuffix, RuleSet, IPCIDR, etc. YAML uses hyphens.
function ruleType(raw: string): string {
  return raw.trim().toUpperCase().replaceAll('-', '');
}

// null means the available domain and IPv4 answers cannot decide this rule.
function matchSingleRule(type: string, payloadRaw: string, domain: string, ips: string[]): boolean | null {
  const payload = payloadRaw.trim().toLowerCase();
  if (type === 'DOMAIN') return domain === payload;
  if (type === 'DOMAINSUFFIX') return domain === payload || domain.endsWith(`.${payload}`);
  if (type === 'DOMAINKEYWORD') return Boolean(payload) && domain.includes(payload);
  if (type === 'DOMAINREGEX') {
    try {
      return new RegExp(payloadRaw.trim(), 'i').test(domain);
    } catch {
      return null;
    }
  }
  if (type === 'IPCIDR') {
    const cidr = payloadRaw.trim().split(',')[0];
    if (!ips.length || cidr.includes(':')) return null;
    return ips.some((ip) => matchIpv4Cidr(ip, cidr));
  }
  return null;
}

async function resolveProviderFile(def: ProviderDef): Promise<string | null> {
  const baseDir = await fs.realpath(config.mihomoDir).catch(() => path.resolve(config.mihomoDir));
  let target: string;
  if (def.path) {
    target = path.resolve(baseDir, def.path);
  } else if (def.url) {
    target = path.join(baseDir, defaultRulePath(def.url));
  } else {
    return null;
  }
  const realTarget = await fs.realpath(target).catch(() => null);
  if (!realTarget) return null;
  // Keep reads strictly inside mihomoDir (prevents symlink traversal)
  if (realTarget !== baseDir && !realTarget.startsWith(baseDir + path.sep)) return null;
  return realTarget;
}

function parseRuleSetLines(raw: string, format: string): string[] | null {
  if (format === 'yaml' || format === 'yml') {
    // Mihomo's line-based YAML provider loader ignores inline payload arrays.
    // Avoid claiming a match based solely on js-yaml accepting that syntax.
    if (/^\s*payload:[ \t]*\[/m.test(raw)) return null;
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
  if (!entries) return { status: 'unresolved' };
  let unresolved = false;

  for (const entry of entries) {
    if (behavior === 'domain') {
      if (matchDomainPattern(domain, entry)) {
        return { status: 'matched', subRule: `${providerName}: ${entry}` };
      }
    } else {
      // classical: TYPE,PAYLOAD[,no-resolve]
      const [type, payload] = behavior === 'ipcidr' ? ['IPCIDR', entry] : entry.split(',');
      const match = payload ? matchSingleRule(ruleType(type), payload, domain, ips) : null;
      if (match === null) unresolved = true;
      if (match) {
        return { status: 'matched', subRule: `${providerName}: ${entry}` };
      }
    }
  }
  return { status: unresolved ? 'unresolved' : 'no-match' };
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
    if (rule.extra?.disabled || rule.disabled) continue;
    const type = ruleType(rule.type);
    let matchedSubRule: string | null = null;
    if (type === 'RULESET') {
      const name = rule.payload || '';
      let result = providerCache.get(name);
      if (!result) {
        result = await matchRuleProvider(name, providerDefs[name], domain, effectiveIps);
        providerCache.set(name, result);
      }
      if (result.status === 'unresolved') unresolvedBeforeMatch.push(rule);
      if (result.status !== 'matched') continue;
      matchedSubRule = result.subRule;
    } else if (type !== 'MATCH') {
      const match = matchSingleRule(type, rule.payload || '', domain, effectiveIps);
      if (match === null) unresolvedBeforeMatch.push(rule);
      if (!match) continue;
    }
    return {
      domain,
      matchedRule: rule,
      matchedSubRule,
      unresolvedBeforeMatch,
      confidence: unresolvedBeforeMatch.length > 0 ? 'possible-earlier-dynamic' : 'exact',
    };
  }

  return {
    domain,
    matchedRule: null,
    matchedSubRule: null,
    unresolvedBeforeMatch,
    confidence: 'unresolved',
  };
}
