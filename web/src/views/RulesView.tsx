import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  FlaskConical,
  Power,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { ProxyAvatar } from '../components/ProxyAvatar';
import { mihomoApi, opsApi } from '../lib/api';
import { formatRelativeTime, stripLeadingEmoji } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useAppStore } from '../store/useAppStore';
import { tracePolicy } from '../lib/policy';
import type { DnsQueryResponse, RouteMatchResult, RuleItem, RuleProvider } from '../types/mihomo';

function simulateRuleMatch(domain: string, rules: RuleItem[]) {
  const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  let unresolved: string | null = null;
  if (clean) {
    for (const rule of rules) {
      if (rule.disabled) continue;
      // The API can use DomainSuffix while YAML uses DOMAIN-SUFFIX.
      const type = rule.type.toUpperCase().replaceAll('-', '');
      const payload = (rule.payload || '').toLowerCase();
      if (type === 'MATCH' ||
          (type === 'DOMAIN' && clean === payload) ||
          (type === 'DOMAINSUFFIX' && (clean === payload || clean.endsWith(`.${payload}`))) ||
          (type === 'DOMAINKEYWORD' && payload && clean.includes(payload))) {
        return { matchedRule: rule, unresolved };
      }
      if (!['DOMAIN', 'DOMAINSUFFIX', 'DOMAINKEYWORD'].includes(type)) {
        unresolved ??= rule.type;
      }
    }
  }
  return { matchedRule: null, unresolved };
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
  const { proxies, proxyMode, modeStale, pushToast } = useAppStore();
  const { lang, t } = useI18n();
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [providers, setProviders] = useState<RuleProvider[]>([]);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [proxyFilter, setProxyFilter] = useState('all');
  const [updatingProv, setUpdatingProv] = useState<string | null>(null);
  const [updatingAllProv, setUpdatingAllProv] = useState(false);
  const [togglingIdx, setTogglingIdx] = useState<number | null>(null);

  const [labDomain, setLabDomain] = useState('github.com');
  const [labQType, setLabQType] = useState<'A' | 'AAAA' | 'HTTPS'>('A');
  const [labLoading, setLabLoading] = useState(false);
  const [labResult, setLabResult] = useState<{
    domain: string;
    qtype: typeof labQType;
    dns: DnsQueryResponse | null;
    dnsError?: string;
    matchedRule: RuleItem | null;
    matchedSubRule: string | null;
    unresolved: string | null;
    unresolvedCount: number;
    resolvedChain: string[];
    exitKnown: boolean;
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);

  const dataVersion = useRef(0);
  const [rulesLoading, setRulesLoading] = useState(true);
  const loadData = async () => {
    const version = ++dataVersion.current;
    setRulesLoading(true);
    setLabLoading(false);
    setLabResult(null);
    setRules([]);
    setProviders([]);
    try {
      const [rRes, pRes] = await Promise.all([
        mihomoApi.rules(),
        mihomoApi.ruleProviders().catch(() => ({ providers: {} })),
      ]);
      if (version !== dataVersion.current) return;
      if (!Array.isArray(rRes?.rules) || rRes.rules.some((rule) =>
        typeof rule?.type !== 'string' || typeof rule.proxy !== 'string' ||
        (rule.payload != null && typeof rule.payload !== 'string'))) throw new Error(t('rules.fetchFailed'));
      const providerMap = pRes.providers as Record<string, RuleProvider>;
      setRules(rRes.rules.map((rule) => ({
        ...rule,
        disabled: rule.extra?.disabled ?? rule.disabled ?? false,
        size: rule.type.toUpperCase().replaceAll('-', '') === 'RULESET'
          ? providerMap?.[rule.payload]?.ruleCount ?? rule.size : rule.size,
      })));
      setProviders(Object.values(pRes.providers || {}));
    } catch (err) {
      if (version !== dataVersion.current) return;
      pushToast({
        kind: 'error',
        title: t('rules.fetchFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (version === dataVersion.current) setRulesLoading(false);
    }
  };

  // Both a dashboard refresh and a hot reload replace the proxy snapshot.
  // Never combine a new proxy chain with rules or DNS from the previous one.
  useEffect(() => {
    void loadData();
    return () => { dataVersion.current++; };
  }, [proxies, proxyMode, modeStale]);

  const ruleTypes = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) set.add(r.type.toUpperCase());
    return [...set].sort();
  }, [rules]);

  const ruleProxies = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) set.add(r.proxy);
    return [...set].sort();
  }, [rules]);

  const indexedFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out: Array<{ rule: RuleItem; origIndex: number }> = [];
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (typeFilter !== 'all' && r.type.toUpperCase() !== typeFilter) continue;
      if (proxyFilter !== 'all' && r.proxy !== proxyFilter) continue;
      if (
        q &&
        !(r.payload || '').toLowerCase().includes(q) &&
        !r.proxy.toLowerCase().includes(q) &&
        !r.type.toLowerCase().includes(q)
      ) {
        continue;
      }
      out.push({ rule: r, origIndex: i });
    }
    return out;
  }, [rules, search, typeFilter, proxyFilter]);

  const rowVirtualizer = useVirtualizer({
    count: indexedFiltered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 48,
    overscan: 14,
  });

  const handleRunLab = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = labDomain.trim().replace(/^https?:\/\//, '').split('/')[0];
    if (!clean || labLoading || rulesLoading) return;
    const version = dataVersion.current;
    setLabLoading(true);
    let dns: DnsQueryResponse | null = null;
    let dnsError: string | undefined;
    try {
      dns = await mihomoApi.dnsQuery(clean, labQType);
    } catch (err) {
      dnsError = err instanceof Error ? err.message : String(err);
    }

    if (version !== dataVersion.current) return;
    const ips = (dns?.Answer || [])
      .map((a) => a.data)
      .filter((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d));

    let matchedRule: RuleItem | null = null;
    let matchedSubRule: string | null = null;
    let unresolved: string | null = null;
    let unresolvedCount = 0;

    try {
      const activeRules = rules.filter((rule) => !rule.disabled).map(({ type, payload, proxy }) => ({ type, payload, proxy }));
      const matchRes: RouteMatchResult = await opsApi.matchRoute({ domain: clean, rules: activeRules, ips });
      if (version !== dataVersion.current) return;
      matchedRule = matchRes.matchedRule;
      matchedSubRule = matchRes.matchedSubRule;
      unresolvedCount = matchRes.unresolvedBeforeMatch.length;
      unresolved = matchRes.unresolvedBeforeMatch[0]?.type ?? null;
    } catch {
      if (version !== dataVersion.current) return;
      const fallback = simulateRuleMatch(clean, rules);
      matchedRule = fallback.matchedRule;
      unresolved = fallback.unresolved;
      unresolvedCount = fallback.unresolved ? 1 : 0;
    }

    const chain = tracePolicy(matchedRule?.proxy, proxies);
    setLabResult({
      domain: clean,
      qtype: labQType,
      dns,
      dnsError,
      matchedRule,
      matchedSubRule,
      unresolved,
      unresolvedCount,
      ...chain,
    });
    setLabLoading(false);
  };

  const handleUpdateProvider = async (name: string) => {
    setUpdatingProv(name);
    try {
      await mihomoApi.updateRuleProvider(name);
      pushToast({ kind: 'success', title: t('rules.providerUpdated', { name }) });
      await loadData();
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('rules.providerFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUpdatingProv(null);
    }
  };

  const handleUpdateAllProviders = async () => {
    const updatable = providers.filter(
      (p) => p.vehicleType !== 'Inline' && p.vehicleType !== 'Compatible',
    );
    if (updatingAllProv || updatable.length === 0) return;
    setUpdatingAllProv(true);
    try {
      const results = await Promise.allSettled(
        updatable.map((p) => mihomoApi.updateRuleProvider(p.name)),
      );
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      pushToast({
        kind: ok === updatable.length ? 'success' : 'warning',
        title: t('rules.providersAllUpdated', { ok, total: updatable.length }),
      });
      await loadData();
    } finally {
      setUpdatingAllProv(false);
    }
  };

  const handleToggleRule = async (origIndex: number, currentlyDisabled: boolean) => {
    if (togglingIdx !== null) return;
    setTogglingIdx(origIndex);
    try {
      const nextDisabled = !currentlyDisabled;
      await mihomoApi.disableRules({ [rules[origIndex].index ?? origIndex]: nextDisabled });
      await loadData();
      pushToast({
        kind: 'success',
        title: t('rules.toggled', {
          idx: origIndex + 1,
          state: nextDisabled ? (lang === 'zh' ? '禁用' : 'disabled') : lang === 'zh' ? '启用' : 'enabled',
        }),
      });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('ops.opFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingIdx(null);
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
                {t('rules.labTitle')}
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">{t('rules.labSubtitle')}</p>
            </div>
          </div>
        </div>

        {(modeStale || proxyMode !== 'rule') && (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
            {t('rules.labScope', { mode: t(modeStale ? 'mode.unknown' : `mode.${proxyMode}`) })}
          </p>
        )}

        <form onSubmit={handleRunLab} className="flex flex-wrap items-center gap-2">
          <input
            value={labDomain}
            onChange={(e) => setLabDomain(e.target.value)}
            placeholder={t('rules.labPlaceholder')}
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
            disabled={labLoading || rulesLoading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 text-white text-xs font-semibold shadow-md shadow-indigo-500/20 cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{labLoading ? t('rules.labRunning') : t('rules.labRun')}</span>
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
                {t('rules.step1', { type: labResult.qtype })}
              </div>
              <div className="break-all text-xs font-mono-num">{labResult.domain}</div>
              {labResult.dnsError ? (
                <div className="text-xs text-rose-500">{labResult.dnsError}</div>
              ) : labResult.dns?.Answer && labResult.dns.Answer.length > 0 ? (
                <div className="space-y-1">
                  {labResult.dns.Answer.slice(0, 4).map((ans, idx) => (
                    <div
                      key={idx}
                      className="text-xs font-mono-num text-[var(--text-primary)] flex justify-between gap-2"
                    >
                      <span className="truncate">{ans.data}</span>
                      <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                        TTL {ans.TTL}s
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">
                  {t('rules.noRecord', { status: labResult.dns?.Status ?? '--' })}
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-500">
                {t(labResult.unresolved ? 'rules.possibleRule' : 'rules.step2')}
              </div>
              {labResult.unresolved && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  {t('rules.uncertain', { type: labResult.unresolved })}
                </p>
              )}
              {labResult.matchedRule ? (
                <div className="space-y-1">
                  <span className="inline-block px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-[11px] font-mono-num font-bold">
                    {labResult.matchedRule.type}
                  </span>
                  <div className="text-xs font-mono-num font-semibold break-all">
                    {labResult.matchedRule.payload || t('rules.fallbackRule')}
                  </div>
                  {labResult.matchedSubRule && (
                    <div className="text-[11px] font-mono-num text-emerald-600 dark:text-emerald-400 break-all">
                      {t('rules.subRuleHit', { sub: labResult.matchedSubRule })}
                    </div>
                  )}
                  {labResult.unresolvedCount > 0 && (
                    <div className="flex items-start gap-1 text-[11px] text-amber-600 dark:text-amber-300 pt-0.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{t('rules.dynamicWarning', { n: labResult.unresolvedCount })}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">{t('rules.noStaticRule')}</div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-500">
                {t(labResult.unresolved ? 'rules.possibleExit' : labResult.exitKnown ? 'rules.step3' : 'rules.partialChain')}
              </div>
              {!labResult.exitKnown && (
                <p className="text-xs text-amber-700 dark:text-amber-300">{t('topo.unknown')}</p>
              )}
              {labResult.resolvedChain.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  {labResult.resolvedChain.map((step, i) => (
                    <React.Fragment key={step}>
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[var(--bg-surface-strong)] border border-[var(--border-subtle)]">
                        <ProxyAvatar name={step} icon={proxies[step]?.icon} size="xs" />
                        <span>{stripLeadingEmoji(step)}</span>
                      </span>
                      {i < labResult.resolvedChain.length - 1 && (
                        <ArrowRight className="w-3 h-3 text-[var(--text-muted)]" />
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </div>

      {/* Rule Providers */}
      {providers.length > 0 && (
        <div className="bento-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display font-semibold text-sm flex items-center gap-2">
              <Compass className="w-4 h-4 text-indigo-500" />
              <span>{t('rules.providersTitle', { n: providers.length })}</span>
            </h3>
            <button
              type="button"
              disabled={updatingAllProv}
              onClick={() => void handleUpdateAllProviders()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${updatingAllProv ? 'animate-spin' : ''}`} />
              <span>
                {updatingAllProv ? t('rules.updatingAllProviders') : t('rules.updateAllProviders')}
              </span>
            </button>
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
                    {p.behavior} · {t('rules.providerCount', { n: p.ruleCount.toLocaleString() })} ·{' '}
                    {formatRelativeTime(p.updatedAt, lang)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={updatingProv === p.name}
                  onClick={() => void handleUpdateProvider(p.name)}
                  className="p-1.5 rounded-lg hover:bg-indigo-500/15 text-[var(--text-secondary)] hover:text-indigo-500 transition-colors cursor-pointer shrink-0"
                  title={t('rules.providerTip')}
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
        <div className="p-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            {t('rules.listTitle', {
              shown: indexedFiltered.length.toLocaleString(),
              total: rules.length.toLocaleString(),
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs outline-none cursor-pointer"
            >
              <option value="all">{t('rules.allTypes')}</option>
              {ruleTypes.map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>
            <select
              value={proxyFilter}
              onChange={(e) => setProxyFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs outline-none cursor-pointer max-w-[160px]"
            >
              <option value="all">{t('rules.allProxies')}</option>
              {ruleProxies.map((rp) => (
                <option key={rp} value={rp}>
                  {stripLeadingEmoji(rp)}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-2 flex-1 min-w-[180px] max-w-xs px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('rules.searchPlaceholder')}
                className="flex-1 bg-transparent text-xs outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
          </div>
        </div>

        <div ref={listRef} role="list" className="h-[460px] overflow-y-auto">
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const { rule, origIndex } = indexedFiltered[vRow.index];
              const badgeClass =
                RULE_TYPE_COLORS[rule.type.toUpperCase()] ||
                'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
              const isDisabled = Boolean(rule.disabled);
              return (
                <div
                  key={`${origIndex}-${rule.type}-${rule.payload}`}
                  role="listitem"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`px-4 flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] text-xs hover:bg-[var(--bg-subtle)] ${
                    isDisabled ? 'opacity-50' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="font-mono-num text-[10px] text-[var(--text-muted)] w-9 shrink-0">
                      #{origIndex + 1}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono-num text-[10px] font-semibold shrink-0 ${badgeClass}`}
                    >
                      {rule.type}
                    </span>
                    <span
                      className={`font-mono-num truncate text-[var(--text-primary)] ${
                        isDisabled ? 'line-through' : ''
                      }`}
                    >
                      {rule.payload || '*'}
                    </span>
                    {typeof rule.size === 'number' && rule.size > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-mono-num text-[var(--text-muted)] shrink-0">
                        {t('rules.sizeCount', { n: rule.size.toLocaleString() })}
                      </span>
                    )}
                    {isDisabled && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/12 text-rose-500 text-[10px] font-semibold shrink-0">
                        {t('rules.disabledBadge')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] font-semibold text-[11px] text-indigo-600 dark:text-indigo-300">
                      <ProxyAvatar name={rule.proxy} icon={proxies[rule.proxy]?.icon} size="xs" />
                      <span>{stripLeadingEmoji(rule.proxy)}</span>
                    </span>
                    <button
                      type="button"
                      disabled={togglingIdx !== null}
                      onClick={() => void handleToggleRule(origIndex, isDisabled)}
                      title={t(isDisabled ? 'rules.toggleEnable' : 'rules.toggleDisable')}
                      className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                        isDisabled
                          ? 'bg-rose-500/12 text-rose-500 hover:bg-emerald-500/15 hover:text-emerald-500'
                          : 'text-[var(--text-muted)] hover:text-amber-500 hover:bg-amber-500/10'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
