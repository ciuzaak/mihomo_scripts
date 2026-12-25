import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Check,
  Eye,
  EyeOff,
  Gauge,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Unplug,
  Zap,
} from 'lucide-react';
import { ProxyAvatar } from '../components/ProxyAvatar';
import { mihomoApi } from '../lib/api';
import {
  formatBytes,
  formatExpireDays,
  formatRelativeTime,
  getLatencyColor,
  getLatestDelay,
  stripLeadingEmoji,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import { refreshDashboard, refreshProxies, selectAndVerifyProxy, useAppStore } from '../store/useAppStore';
import type { ProxyProvider } from '../types/mihomo';

type SortKey = 'default' | 'delay-asc' | 'delay-desc' | 'name';

const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay']);

export const ProxiesView: React.FC = () => {
  const {
    proxies,
    dashboardRevision,
    favorites,
    toggleFavorite,
    delayTestUrl,
    setDelayTestUrl,
    delayTestTimeout,
    setDelayTestTimeout,
    autoCloseOnSwitch,
    setAutoCloseOnSwitch,
    pushToast,
  } = useAppStore();
  const { lang, t } = useI18n();

  const [activeGroupName, setActiveGroupName] = useState<string>('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('default');
  const [hideTimeout, setHideTimeout] = useState(false);
  const [onlyFav, setOnlyFav] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [racingGroup, setRacingGroup] = useState(false);
  const [testingNode, setTestingNode] = useState<string | null>(null);
  const [delays, setDelays] = useState<Record<string, number>>({});
  const [providers, setProviders] = useState<ProxyProvider[]>([]);
  const [updatingAllProv, setUpdatingAllProv] = useState(false);
  const [showProviders, setShowProviders] = useState(false);
  const [showUrlEdit, setShowUrlEdit] = useState(false);
  const [urlDraft, setUrlDraft] = useState(delayTestUrl);
  const [timeoutDraft, setTimeoutDraft] = useState(String(delayTestTimeout));

  useEffect(() => {
    void refreshProxies().catch((err) => {
      pushToast({ kind: 'error', title: t('proxies.fetchFailed'), detail: String(err) });
    });
  }, []);

  useEffect(() => {
    let active = true;
    setProviders([]);
    mihomoApi.proxyProviders().then((response) => {
      if (!active) return;
      setProviders(Object.values(response.providers || {}).filter((p) =>
        p && p.vehicleType !== 'Compatible' && typeof p.name === 'string' && Array.isArray(p.proxies)));
    }).catch(() => { if (active) setProviders([]); });
    return () => { active = false; };
  }, [dashboardRevision]);

  // A node name can be reused for a different server after a subscription update.
  const delayRevision = useRef(0);
  useEffect(() => {
    delayRevision.current++;
    setDelays({});
    setTestingNode(null);
    setRacingGroup(false);
  }, [dashboardRevision, delayTestUrl]);

  const groups = useMemo(() => {
    const all = Object.values(proxies).filter(
      (p) =>
        GROUP_TYPES.has(p.type) &&
        Array.isArray(p.all) &&
        p.all.length > 0 &&
        (showHidden || !p.hidden),
    );
    const globalOrder = proxies['GLOBAL']?.all || [];
    return all.sort((a, b) => {
      if (a.name === 'GLOBAL') return 1;
      if (b.name === 'GLOBAL') return -1;
      const ia = globalOrder.indexOf(a.name);
      const ib = globalOrder.indexOf(b.name);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [proxies, showHidden]);

  useEffect(() => {
    if (!groups.some((group) => group.name === activeGroupName)) {
      setActiveGroupName(groups[0]?.name ?? '');
    }
  }, [groups, activeGroupName, proxies]);

  const activeGroup = proxies[activeGroupName];

  const getNodeDelay = (name: string): number | null => {
    if (delays[name] !== undefined) return delays[name];
    return getLatestDelay(proxies[name]?.history);
  };

  const displayedNodes = useMemo(() => {
    if (!activeGroup?.all) return [];
    const q = search.trim().toLowerCase();
    let list = activeGroup.all.map((name, idx) => ({
      name,
      idx,
      node: proxies[name],
      delay: getNodeDelay(name),
    }));

    if (q) {
      list = list.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          (item.node?.type || '').toLowerCase().includes(q),
      );
    }
    if (hideTimeout) {
      list = list.filter((item) => item.delay === null || item.delay > 0);
    }
    if (onlyFav) {
      list = list.filter((item) => favorites.includes(item.name));
    }

    if (sortBy === 'delay-asc') {
      list.sort((a, b) => {
        const da = a.delay && a.delay > 0 ? a.delay : 999999;
        const db = b.delay && b.delay > 0 ? b.delay : 999999;
        return da - db;
      });
    } else if (sortBy === 'delay-desc') {
      list.sort((a, b) => {
        const da = a.delay && a.delay > 0 ? a.delay : -1;
        const db = b.delay && b.delay > 0 ? b.delay : -1;
        return db - da;
      });
    } else if (sortBy === 'name') {
      list.sort((a, b) => stripLeadingEmoji(a.name).localeCompare(stripLeadingEmoji(b.name)));
    }

    return list;
  }, [activeGroup, proxies, search, hideTimeout, onlyFav, sortBy, delays, favorites]);

  const closeGroupConnections = async (groupName: string) => {
    try {
      const payload = await mihomoApi.connections();
      const targets = (payload.connections || []).filter((c) => c.chains.includes(groupName));
      if (targets.length === 0) return 0;
      await Promise.allSettled(targets.map((c) => mihomoApi.closeConnection(c.id)));
      return targets.length;
    } catch {
      return 0;
    }
  };

  const handleSelectNode = async (nodeName: string) => {
    if (!activeGroup) return;
    const isAutoGroup = activeGroup.type !== 'Selector';
    try {
      const verified = await selectAndVerifyProxy(activeGroup.name, nodeName);
      const closedCount =
        verified && autoCloseOnSwitch ? await closeGroupConnections(activeGroup.name) : 0;
      pushToast({
        kind: verified ? 'success' : 'warning',
        title: t(
          verified ? (isAutoGroup ? 'proxies.fixedSwitched' : 'proxies.switched') : 'proxies.unverified',
          { group: activeGroup.name, node: nodeName },
        ),
        detail: closedCount > 0 ? t('proxies.closedOnSwitch', { n: closedCount }) : undefined,
      });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('proxies.switchFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleUnfixGroup = async () => {
    if (!activeGroup) return;
    try {
      await mihomoApi.unfixProxyGroup(activeGroup.name);
      await refreshProxies();
      pushToast({
        kind: 'success',
        title: t('proxies.unfixed', { group: activeGroup.name }),
      });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('proxies.switchFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTestSingle = async (e: React.MouseEvent, nodeName: string) => {
    e.stopPropagation();
    const revision = delayRevision.current;
    setTestingNode(nodeName);
    try {
      const res = await mihomoApi.testProxyDelay(nodeName, delayTestUrl, delayTestTimeout);
      if (revision === delayRevision.current) setDelays((prev) => ({ ...prev, [nodeName]: res.delay }));
    } catch {
      if (revision === delayRevision.current) setDelays((prev) => ({ ...prev, [nodeName]: 0 }));
    } finally {
      if (revision === delayRevision.current) setTestingNode((node) => node === nodeName ? null : node);
    }
  };

  const handleGroupRace = async () => {
    if (!activeGroup || racingGroup) return;
    const revision = delayRevision.current;
    setRacingGroup(true);
    try {
      const res = await mihomoApi.testGroupDelay(activeGroup.name, delayTestUrl, delayTestTimeout);
      if (revision !== delayRevision.current) return;
      const next: Record<string, number> = {};
      for (const name of activeGroup.all || []) {
        next[name] = res[name] ?? 0;
      }
      setDelays((prev) => ({ ...prev, ...next }));
      const aliveCount = Object.values(res).filter((d) => d > 0).length;
      pushToast({
        kind: 'success',
        title: t('proxies.raceDone', { group: activeGroup.name }),
        detail: t('proxies.raceDetail', { alive: aliveCount, total: (activeGroup.all || []).length }),
      });
      await refreshProxies();
    } catch (err) {
      pushToast({
        kind: 'error',
        title: t('proxies.raceFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (revision === delayRevision.current) setRacingGroup(false);
    }
  };

  const handleUpdateProvider = async (name: string) => {
    try {
      await mihomoApi.updateProxyProvider(name);
      pushToast({ kind: 'success', title: t('proxies.providerUpdated', { name }) });
      await refreshDashboard();
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('proxies.providerFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleHealthcheckProvider = async (name: string) => {
    try {
      await mihomoApi.healthcheckProxyProvider(name);
      pushToast({ kind: 'success', title: t('proxies.healthcheckDone', { name }) });
      await refreshDashboard();
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('proxies.providerFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleUpdateAllProviders = async () => {
    if (updatingAllProv || providers.length === 0) return;
    setUpdatingAllProv(true);
    try {
      const results = await Promise.allSettled(
        providers.map((p) => mihomoApi.updateProxyProvider(p.name)),
      );
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      pushToast({
        kind: ok === providers.length ? 'success' : 'warning',
        title: t('proxies.providersAllUpdated', { ok, total: providers.length }),
      });
      await refreshDashboard();
    } finally {
      setUpdatingAllProv(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Group Tabs Strip with Native Mihomo Icon & Emoji Support */}
      <div className="bento-card p-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {groups.map((g) => {
            const active = g.name === activeGroupName;
            const currentSub = g.now ? stripLeadingEmoji(g.now) : g.type;
            return (
              <button
                key={g.name}
                type="button"
                onClick={() => setActiveGroupName(g.name)}
                className={`relative shrink-0 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer flex items-center gap-2.5 ${
                  active
                    ? 'text-indigo-600 dark:text-indigo-200'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="proxy-group-tab"
                    transition={{ type: 'spring', stiffness: 430, damping: 32 }}
                    className="absolute inset-0 rounded-xl bg-indigo-500/12 dark:bg-indigo-500/20 border border-indigo-500/25"
                  />
                )}
                <ProxyAvatar name={g.name} icon={g.icon} size="md" className="relative z-10" />
                <div className="relative z-10 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold truncate max-w-[120px]">
                      {stripLeadingEmoji(g.name)}
                    </span>
                    <span className="text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-[var(--bg-subtle)]">
                      {g.all?.length || 0}
                    </span>
                    {g.fixed && (
                      <Pin className="w-3 h-3 text-amber-500 shrink-0" />
                    )}
                  </div>
                  <div className="text-[10px] opacity-80 truncate max-w-[140px] mt-0.5">
                    {currentSub}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Controls & Latency Race Toolbar */}
      <div className="bento-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-1 min-w-[220px]">
            <div className="flex items-center gap-2 flex-1 max-w-xs px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] focus-within:border-indigo-500/40">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('proxies.searchPlaceholder')}
                className="flex-1 bg-transparent text-xs outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] outline-none cursor-pointer"
            >
              <option value="default">{t('proxies.sortDefault')}</option>
              <option value="delay-asc">{t('proxies.sortDelayAsc')}</option>
              <option value="delay-desc">{t('proxies.sortDelayDesc')}</option>
              <option value="name">{t('proxies.sortName')}</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setHideTimeout((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                hideTimeout
                  ? 'bg-indigo-500/14 border-indigo-500/30 text-indigo-600 dark:text-indigo-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>{t('proxies.hideTimeout')}</span>
            </button>

            <button
              type="button"
              onClick={() => setOnlyFav((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                onlyFav
                  ? 'bg-amber-500/14 border-amber-500/30 text-amber-600 dark:text-amber-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <Star className="w-3.5 h-3.5" />
              <span>{t('proxies.onlyFav')}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoCloseOnSwitch(!autoCloseOnSwitch)}
              title={t('proxies.autoCloseTip')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                autoCloseOnSwitch
                  ? 'bg-rose-500/14 border-rose-500/30 text-rose-600 dark:text-rose-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <Unplug className="w-3.5 h-3.5" />
              <span>{t('proxies.autoClose')}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowHidden((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                showHidden
                  ? 'bg-indigo-500/14 border-indigo-500/30 text-indigo-600 dark:text-indigo-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{t('proxies.showHidden')}</span>
            </button>

            {activeGroup?.fixed && (
              <button
                type="button"
                onClick={() => void handleUnfixGroup()}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-300 hover:bg-amber-500/25 cursor-pointer"
              >
                <PinOff className="w-3.5 h-3.5" />
                <span>{t('proxies.unfixBtn')}</span>
              </button>
            )}

            {providers.length > 0 && (
              <button
                type="button"
                onClick={() => setShowProviders((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span>{t('proxies.providers', { n: providers.length })}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowUrlEdit((v) => !v)}
              className="p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title={t('proxies.testUrlTitle')}
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              disabled={racingGroup || !activeGroup}
              onClick={handleGroupRace}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 text-white text-xs font-semibold shadow-md shadow-indigo-500/25 hover:brightness-105 transition cursor-pointer disabled:opacity-60"
            >
              <Gauge className={`w-3.5 h-3.5 ${racingGroup ? 'animate-spin' : ''}`} />
              <span>{racingGroup ? t('proxies.racing') : t('proxies.raceBtn')}</span>
            </motion.button>
          </div>
        </div>

        {showUrlEdit && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">{t('proxies.testUrl')}</span>
            <input
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-xs font-mono-num outline-none"
            />
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">{t('proxies.testTimeout')}</span>
            <input
              type="number"
              min={500}
              max={30000}
              step={500}
              value={timeoutDraft}
              onChange={(e) => setTimeoutDraft(e.target.value)}
              className="w-24 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-xs font-mono-num outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setDelayTestUrl(urlDraft.trim() || 'https://www.gstatic.com/generate_204');
                const parsedTimeout = Number(timeoutDraft);
                if (Number.isFinite(parsedTimeout) && parsedTimeout >= 500) {
                  setDelayTestTimeout(parsedTimeout);
                }
                setShowUrlEdit(false);
                pushToast({ kind: 'success', title: t('proxies.testUrlSaved') });
              }}
              className="px-3 py-1.5 rounded-lg bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              {t('proxies.save')}
            </button>
          </div>
        )}
      </div>

      {/* Proxy Providers Quota Cards */}
      {showProviders && providers.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={updatingAllProv}
              onClick={() => void handleUpdateAllProviders()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${updatingAllProv ? 'animate-spin' : ''}`} />
              <span>{t('proxies.updateAllProviders')}</span>
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {providers.map((prov) => {
              const info = prov.subscriptionInfo;
              const used = (info?.Upload || 0) + (info?.Download || 0);
              const total = info?.Total || 0;
              const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;

              return (
                <div key={prov.name} className="bento-card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-sm text-[var(--text-primary)]">{prov.name}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {t('proxies.providerNodes', {
                          n: prov.proxies.length,
                          time: formatRelativeTime(prov.updatedAt, lang),
                        })}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleHealthcheckProvider(prov.name)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-cyan-500/14 text-xs font-medium cursor-pointer"
                      >
                        <Activity className="w-3.5 h-3.5" />
                        <span>{t('proxies.healthcheck')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleUpdateProvider(prov.name)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-indigo-500/14 text-xs font-medium cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{t('proxies.update')}</span>
                      </button>
                    </div>
                  </div>

                  {total > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-mono-num text-[var(--text-secondary)]">
                        <span>
                          {t('proxies.providerQuota', {
                            used: formatBytes(used),
                            total: formatBytes(total),
                          })}
                        </span>
                        <span>{formatExpireDays(info?.Expire, lang)}</span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400 transition-all duration-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Node Cards Grid with Framer Motion Spring Layout Reordering */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {displayedNodes.map(({ name, node, delay }) => {
          const isSelected = activeGroup?.now === name;
          const isFav = favorites.includes(name);
          const lat = getLatencyColor(delay, lang);
          const isPinging = testingNode === name || racingGroup;

          return (
            <motion.div
              key={name}
              layout
              transition={{ type: 'spring', stiffness: 380, damping: 32 }}
              onClick={() => void handleSelectNode(name)}
              className={`group relative bento-card p-3.5 cursor-pointer transition-all ${
                isSelected
                  ? 'ring-2 ring-indigo-500/70 bg-indigo-500/[0.06] dark:bg-indigo-500/[0.12]'
                  : 'hover:border-indigo-500/35 hover:-translate-y-0.5'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <ProxyAvatar name={name} icon={node?.icon} size="md" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] truncate" title={name}>
                      {stripLeadingEmoji(name)}
                    </div>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-mono-num text-[var(--text-secondary)]">
                        {node?.type || 'Proxy'}
                      </span>
                      {node?.udp && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-[10px] font-mono-num text-cyan-600 dark:text-cyan-400">
                          UDP
                        </span>
                      )}
                      {node?.now && (
                        <span className="text-[10px] text-[var(--text-muted)] truncate max-w-[100px]">
                          → {stripLeadingEmoji(node.now)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(name);
                    }}
                    className={`p-1 rounded-lg transition-colors cursor-pointer ${
                      isFav
                        ? 'text-amber-400'
                        : 'text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:text-amber-400'
                    }`}
                    title={t('proxies.favTitle')}
                  >
                    <Star className="w-3.5 h-3.5" fill={isFav ? 'currentColor' : 'none'} />
                  </button>
                  {activeGroup?.fixed === name && (
                    <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-semibold">
                      {t('proxies.fixedBadge')}
                    </span>
                  )}
                  {isSelected && (
                    <span className="w-5 h-5 rounded-full bg-indigo-500 text-white flex items-center justify-center shadow-sm">
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between">
                <button
                  type="button"
                  onClick={(e) => void handleTestSingle(e, name)}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-mono-num font-medium transition-colors cursor-pointer ${lat.bg} ${lat.text}`}
                  title={t('proxies.pingTitle')}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${lat.dot} ${isPinging ? 'animate-ping' : ''}`}
                  />
                  <span>{isPinging ? t('proxies.pinging') : lat.label}</span>
                </button>

                <span className="text-[10px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                  <Zap className="w-3 h-3" />
                  {isSelected ? t('proxies.activeNow') : t('proxies.clickSwitch')}
                </span>
              </div>
            </motion.div>
          );
        })}
      </div>

      {displayedNodes.length === 0 && (
        <div className="bento-card p-12 text-center text-xs text-[var(--text-muted)]">
          {t('proxies.empty')}
        </div>
      )}
    </div>
  );
};
