import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Compass,
  FlaskConical,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { mihomoApi } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import { useAppStore } from '../store/useAppStore';
import type { DnsQueryResponse, RuleItem, RuleProvider } from '../types/mihomo';

function simulateRuleMatch(domain: string, rules: RuleItem[]): RuleItem | null {
  const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  if (!clean) return null;

  for (const r of rules) {
    const type = r.type.toUpperCase();
    const payload = (r.payload || '').toLowerCase();
    if (type === 'DOMAIN' && clean === payload) return r;
    if (type === 'DOMAIN-SUFFIX' && (clean === payload || clean.endsWith(`.${payload}`))) return r;
    if (type === 'DOMAIN-KEYWORD' && payload && clean.includes(payload)) return r;
    if (type === 'MATCH') return r;
  }
  return null;
}

const RULE_TYPE_COLORS: Record<string, string> = {
  DOMAIN: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300',
  'DOMAIN-SUFFIX': 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300',
  'DOMAIN-KEYWORD': 'bg-violet-500/12 text-violet-600 dark:text-violet-300',
  GEOSITE: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
  GEOIP: 'bg-teal-500/12 text-teal-600 dark:text-teal-300',
  'IP-CIDR': 'bg-amber-500/12 text-amber-600 dark:text-amber-300',
  'RULE-SET': 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  MATCH: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',
};

export const RulesView: React.FC = () => {
  const { proxies, pushToast } = useAppStore();
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [providers, setProviders] = useState<RuleProvider[]>([]);
  const [search, setSearch] = useState('');
  const [updatingProv, setUpdatingProv] = useState<string | null>(null);

  // Interactive Route & DNS Lab state
  const [labDomain, setLabDomain] = useState('github.com');
  const [labQType, setLabQType] = useState<'A' | 'AAAA' | 'HTTPS'>('A');
  const [labLoading, setLabLoading] = useState(false);
  const [labResult, setLabResult] = useState<{
    domain: string;
    dns: DnsQueryResponse | null;
    dnsError?: string;
    matchedRule: RuleItem | null;
    resolvedChain: string[];
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);

  const loadData = async () => {
    try {
      const [rRes, pRes] = await Promise.all([
        mihomoApi.rules(),
        mihomoApi.ruleProviders().catch(() => ({ providers: {} })),
      ]);
      setRules(rRes.rules || []);
      setProviders(Object.values(pRes.providers || {}));
    } catch (err) {
      pushToast({
        kind: 'error',
        title: '获取分流规则失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.payload.toLowerCase().includes(q) ||
        r.proxy.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q),
    );
  }, [rules, search]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 48,
    overscan: 14,
  });

  const handleRunLab = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = labDomain.trim().replace(/^https?:\/\//, '').split('/')[0];
    if (!clean) return;
    setLabLoading(true);
    let dns: DnsQueryResponse | null = null;
    let dnsError: string | undefined;
    try {
      dns = await mihomoApi.dnsQuery(clean, labQType);
    } catch (err) {
      dnsError = err instanceof Error ? err.message : String(err);
    }

    const matchedRule = simulateRuleMatch(clean, rules);
    const resolvedChain: string[] = [];
    if (matchedRule) {
      let cur = matchedRule.proxy;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        resolvedChain.push(cur);
        cur = proxies[cur]?.now || '';
      }
    }

    setLabResult({ domain: clean, dns, dnsError, matchedRule, resolvedChain });
    setLabLoading(false);
  };

  const handleUpdateProvider = async (name: string) => {
    setUpdatingProv(name);
    try {
      await mihomoApi.updateRuleProvider(name);
      pushToast({ kind: 'success', title: `规则集合「${name}」已刷新` });
      await loadData();
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: '刷新规则集合失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUpdatingProv(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Interactive DNS & Route Simulator */}
      <div className="bento-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-indigo-500/12 text-indigo-500">
              <FlaskConical className="w-4 h-4" />
            </span>
            <div>
              <h2 className="font-display font-bold text-sm text-[var(--text-primary)]">
                交互式 DNS & 路由推演实验室
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                输入任意域名，实时探测 Mihomo DNS 解析并推演命中的分流规则与出口链
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleRunLab} className="flex flex-wrap items-center gap-2">
          <input
            value={labDomain}
            onChange={(e) => setLabDomain(e.target.value)}
            placeholder="例如 github.com / openai.com / baidu.com"
            className="flex-1 min-w-[200px] px-3.5 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num text-[var(--text-primary)] outline-none focus:border-indigo-500/45"
          />
          <select
            value={labQType}
            onChange={(e) => setLabQType(e.target.value as 'A' | 'AAAA' | 'HTTPS')}
            className="px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none cursor-pointer"
          >
            <option value="A">A (IPv4)</option>
            <option value="AAAA">AAAA (IPv6)</option>
            <option value="HTTPS">HTTPS</option>
          </select>
          <button
            type="submit"
            disabled={labLoading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 text-white text-xs font-semibold shadow-md shadow-indigo-500/20 cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{labLoading ? '推演中...' : '开始推演'}</span>
          </button>
        </form>

        {labResult && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2"
          >
            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500">
                STEP 1 · DNS 解析 ({labQType})
              </div>
              {labResult.dnsError ? (
                <div className="text-xs text-rose-500">{labResult.dnsError}</div>
              ) : labResult.dns?.Answer && labResult.dns.Answer.length > 0 ? (
                <div className="space-y-1">
                  {labResult.dns.Answer.slice(0, 4).map((ans, idx) => (
                    <div key={idx} className="text-xs font-mono-num text-[var(--text-primary)] flex justify-between gap-2">
                      <span className="truncate">{ans.data}</span>
                      <span className="text-[10px] text-[var(--text-muted)] shrink-0">TTL {ans.TTL}s</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">无记录 (Status: {labResult.dns?.Status ?? '--'})</div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-500">
                STEP 2 · 规则表推演
              </div>
              {labResult.matchedRule ? (
                <div>
                  <span className="inline-block px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-[11px] font-mono-num font-bold">
                    {labResult.matchedRule.type}
                  </span>
                  <div className="text-xs font-mono-num font-semibold mt-1 break-all">
                    {labResult.matchedRule.payload || '(兜底规则)'}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">
                  未在静态域名规则中直接命中（可能由 RULE-SET/GEOIP 动态决定）
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-500">
                STEP 3 · 解析出口链
              </div>
              {labResult.resolvedChain.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  {labResult.resolvedChain.map((step, i) => (
                    <React.Fragment key={step}>
                      <span className="px-2 py-0.5 rounded-lg bg-[var(--bg-surface-strong)] border border-[var(--border-subtle)]">
                        {step}
                      </span>
                      {i < labResult.resolvedChain.length - 1 && (
                        <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                      )}
                    </React.Fragment>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">--</div>
              )}
            </div>
          </motion.div>
        )}
      </div>

      {/* Rule Providers */}
      {providers.length > 0 && (
        <div className="bento-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-semibold text-sm flex items-center gap-2">
              <Compass className="w-4 h-4 text-indigo-500" />
              <span>规则集合 (Rule Providers · {providers.length})</span>
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {providers.map((p) => (
              <div
                key={p.name}
                className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{p.name}</div>
                  <div className="text-[10px] text-[var(--text-muted)] font-mono-num mt-0.5">
                    {p.behavior} · {p.ruleCount.toLocaleString()} 条 · {formatRelativeTime(p.updatedAt)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={updatingProv === p.name}
                  onClick={() => void handleUpdateProvider(p.name)}
                  className="p-1.5 rounded-lg hover:bg-indigo-500/15 text-[var(--text-secondary)] hover:text-indigo-500 transition-colors cursor-pointer shrink-0"
                  title="更新此规则集"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${updatingProv === p.name ? 'animate-spin' : ''}`} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Searchable Virtualized Rules List */}
      <div className="bento-card overflow-hidden">
        <div className="p-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            生效规则列表 ({filtered.length.toLocaleString()} / {rules.length.toLocaleString()})
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-sm px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索规则内容、类型或目标分组..."
              className="flex-1 bg-transparent text-xs outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
        </div>

        <div ref={listRef} className="h-[460px] overflow-y-auto">
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const rule = filtered[vRow.index];
              const badgeClass =
                RULE_TYPE_COLORS[rule.type.toUpperCase()] ||
                'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
              return (
                <div
                  key={`${vRow.index}-${rule.type}-${rule.payload}`}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="px-4 flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] text-xs hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="font-mono-num text-[10px] text-[var(--text-muted)] w-9 shrink-0">
                      #{vRow.index + 1}
                    </span>
                    <span className={`px-2 py-0.5 rounded-md font-mono-num text-[10px] font-semibold shrink-0 ${badgeClass}`}>
                      {rule.type}
                    </span>
                    <span className="font-mono-num truncate text-[var(--text-primary)]">
                      {rule.payload || '*'}
                    </span>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] font-semibold text-[11px] text-indigo-600 dark:text-indigo-300 shrink-0">
                    {rule.proxy}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
