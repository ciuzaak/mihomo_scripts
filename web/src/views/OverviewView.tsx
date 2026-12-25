import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Cpu,
  Database,
  Eraser,
  Globe2,
  Layers,
  Network,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ProxyAvatar } from '../components/ProxyAvatar';
import { primarySelector, tracePolicy } from '../lib/policy';
import { TrafficTopology } from '../components/TrafficTopology';
import { mihomoApi } from '../lib/api';
import { formatBytes, formatDuration, formatSpeed, stripLeadingEmoji } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { reloadAndRefresh, useAppStore } from '../store/useAppStore';
import type { RuleProvider } from '../types/mihomo';

const SmoothTrafficChart: React.FC = () => {
  const { trafficHistory } = useAppStore();
  const { t } = useI18n();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 640;
  const height = 180;
  const padX = 8;
  const padY = 16;

  const { downPath, downArea, upPath, upArea, maxVal, points } = useMemo(() => {
    const max = Math.max(1024 * 16, ...trafficHistory.map((p) => Math.max(p.down, p.up)));
    const stepX = (width - padX * 2) / Math.max(1, trafficHistory.length - 1);

    const pts = trafficHistory.map((p, idx) => {
      const x = padX + idx * stepX;
      const yDown = height - padY - (p.down / max) * (height - padY * 2);
      const yUp = height - padY - (p.up / max) * (height - padY * 2);
      return { x, yDown, yUp, ...p };
    });

    const buildLine = (key: 'yDown' | 'yUp') => {
      if (pts.length === 0) return '';
      let d = `M ${pts[0].x} ${pts[0][key]}`;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const cur = pts[i];
        const midX = (prev.x + cur.x) / 2;
        d += ` C ${midX} ${prev[key]}, ${midX} ${cur[key]}, ${cur.x} ${cur[key]}`;
      }
      return d;
    };

    const dLine = buildLine('yDown');
    const uLine = buildLine('yUp');
    const baseline = height - padY;
    const dArea =
      pts.length > 0
        ? `${dLine} L ${pts[pts.length - 1].x} ${baseline} L ${pts[0].x} ${baseline} Z`
        : '';
    const uArea =
      pts.length > 0
        ? `${uLine} L ${pts[pts.length - 1].x} ${baseline} L ${pts[0].x} ${baseline} Z`
        : '';

    return { downPath: dLine, downArea: dArea, upPath: uLine, upArea: uArea, maxVal: max, points: pts };
  }, [trafficHistory]);

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;

  return (
    <div className="relative">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="font-display font-semibold text-sm text-[var(--text-primary)]">
            {t('overview.chartTitle')}
          </h3>
          <p className="text-[11px] text-[var(--text-muted)]">
            {t('overview.chartSub', { peak: formatSpeed(maxVal) })}
          </p>
        </div>
        {hovered ? (
          <div className="flex items-center gap-3 text-xs font-mono-num">
            <span className="text-cyan-500">↓ {formatSpeed(hovered.down)}</span>
            <span className="text-indigo-500">↑ {formatSpeed(hovered.up)}</span>
          </div>
        ) : (
          <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1 rounded-full bg-cyan-500" /> {t('overview.chartDown')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-1 rounded-full bg-indigo-500" /> {t('overview.chartUp')}
            </span>
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[180px] overflow-visible select-none"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * width;
          const idx = Math.round(((relX - padX) / (width - padX * 2)) * (points.length - 1));
          setHoverIdx(Math.max(0, Math.min(points.length - 1, idx)));
        }}
      >
        <defs>
          <linearGradient id="downGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="upGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6366f1" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#6366f1" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[0.25, 0.5, 0.75, 1].map((frac) => {
          const y = padY + (height - padY * 2) * frac;
          return (
            <line
              key={frac}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke="currentColor"
              strokeOpacity="0.07"
              strokeDasharray="3 4"
            />
          );
        })}

        <path d={downArea} fill="url(#downGrad)" />
        <path d={upArea} fill="url(#upGrad)" />
        <path d={downPath} fill="none" stroke="#06b6d4" strokeWidth="2.2" strokeLinecap="round" />
        <path d={upPath} fill="none" stroke="#6366f1" strokeWidth="2" strokeLinecap="round" />

        {hovered && (
          <g>
            <line
              x1={hovered.x}
              x2={hovered.x}
              y1={padY}
              y2={height - padY}
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeDasharray="3 3"
            />
            <circle cx={hovered.x} cy={hovered.yDown} r="4" fill="#06b6d4" stroke="white" strokeWidth="1.5" />
            <circle cx={hovered.x} cy={hovered.yUp} r="4" fill="#6366f1" stroke="white" strokeWidth="1.5" />
          </g>
        )}
      </svg>
    </div>
  );
};

export const OverviewView: React.FC = () => {
  const {
    proxyMode,
    modeStale,
    currentUp,
    currentDown,
    memoryInuse,
    activeConnCount,
    downloadTotal,
    uploadTotal,
    proxies,
    mihomoConfig,
    mihomoVersion,
    processStatus,
    resolvedTheme,
    setView,
    pushToast,
  } = useAppStore();
  const { t } = useI18n();

  const [busyAction, setBusyAction] = useState<string | null>(null);

  const ruleMode = !modeStale && proxyMode === 'rule';
  const unavailable = t(ruleMode ? 'topo.unavailable' : 'topo.unknown');
  const { activeGroup, activeGroupIcon, activeNode, activeNodeIcon } = useMemo(() => {
    const unknown = { activeGroup: '', activeGroupIcon: null, activeNode: '', activeNodeIcon: null };
    if (modeStale) return unknown;
    if (proxyMode === 'direct') {
      return { activeGroup: 'DIRECT', activeGroupIcon: null, activeNode: 'DIRECT', activeNodeIcon: null };
    }
    const global = proxyMode === 'global';
    const group = global ? proxies['GLOBAL'] : primarySelector(proxies);
    if (!group?.now) return unknown;

    // Rule mode describes the group's selection. Global mode promises an
    // actual terminal, so the full path must resolve before we show it.
    let cur = group.now;
    if (global) {
      const { resolvedChain, exitKnown } = tracePolicy('GLOBAL', proxies);
      if (!exitKnown) return unknown;
      cur = resolvedChain[resolvedChain.length - 1];
    }
    return {
      activeGroup: group.name,
      activeGroupIcon: group.icon || null,
      activeNode: cur,
      activeNodeIcon: proxies[cur]?.icon || null,
    };
  }, [modeStale, proxies, proxyMode]);

  const runQuickAction = async (key: string, fn: () => Promise<string>) => {
    if (busyAction) return;
    setBusyAction(key);
    try {
      const msg = await fn();
      pushToast({ kind: 'success', title: msg });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t(key === 'reload' ? 'ops.reloadUnconfirmed' : 'overview.actionFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Live Packet Flow Hero */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="bento-card p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-500" />
              <h2 className="font-display font-bold text-base text-[var(--text-primary)]">
                {t(ruleMode ? 'overview.ruleTitle' : 'overview.heroTitle')}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-secondary)] mt-1 break-all">
              <span>{t(ruleMode ? 'overview.groupSelection' : 'overview.activeExit')}</span>
              {ruleMode && activeGroup && <span className="break-all">{activeGroup} →</span>}
              {activeNode && <ProxyAvatar name={activeNode} icon={activeNodeIcon} size="xs" />}
              <span className="font-semibold text-[var(--text-primary)]">
                {activeNode ? stripLeadingEmoji(activeNode) : unavailable}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setView('proxies')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{t('overview.switchNode')}</span>
          </button>
        </div>

        {ruleMode && <p className="text-xs text-[var(--text-secondary)]">{t('overview.ruleHint')}</p>}
        {!activeNode ? (
          <div className="grid h-[192px] place-items-center rounded-2xl bg-[var(--bg-subtle)] text-sm text-[var(--text-secondary)]">
            {unavailable}
          </div>
        ) : (
          <TrafficTopology
            mode={proxyMode}
            upSpeed={currentUp}
            downSpeed={currentDown}
            activeGroup={activeGroup}
            activeGroupIcon={activeGroupIcon}
            activeNode={activeNode}
            activeNodeIcon={activeNodeIcon}
            activeConnections={activeConnCount}
            theme={resolvedTheme}
          />
        )}
      </motion.div>

      {/* 4 Telemetry Metric Bento Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>{t('overview.downSpeed')}</span>
            <span className="p-1.5 rounded-lg bg-cyan-500/12 text-cyan-500">
              <ArrowDownRight className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--text-primary)]">
            {formatSpeed(currentDown)}
          </div>
          <div className="text-[11px] font-mono-num text-[var(--text-muted)]">
            {t('overview.totalRx', { val: formatBytes(downloadTotal) })}
          </div>
        </div>

        <div className="bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>{t('overview.upSpeed')}</span>
            <span className="p-1.5 rounded-lg bg-indigo-500/12 text-indigo-500">
              <ArrowUpRight className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--text-primary)]">
            {formatSpeed(currentUp)}
          </div>
          <div className="text-[11px] font-mono-num text-[var(--text-muted)]">
            {t('overview.totalTx', { val: formatBytes(uploadTotal) })}
          </div>
        </div>

        <div
          onClick={() => setView('connections')}
          className="bento-card p-4 flex flex-col justify-between gap-2 cursor-pointer hover:border-indigo-500/30 transition-colors"
        >
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>{t('overview.activeConns')}</span>
            <span className="p-1.5 rounded-lg bg-emerald-500/12 text-emerald-500">
              <Network className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--text-primary)]">
            {activeConnCount}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">{t('overview.inspectConns')}</div>
        </div>

        <div className="bento-card p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>{t('overview.memory')}</span>
            <span className="p-1.5 rounded-lg bg-violet-500/12 text-violet-500">
              <Cpu className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--text-primary)]">
            {formatBytes(memoryInuse)}
          </div>
          <div className="text-[11px] font-mono-num text-[var(--text-muted)]">
            {processStatus?.running
              ? t('overview.pidUptime', {
                  pid: processStatus.pid ?? '--',
                  uptime: formatDuration(processStatus.uptimeSec),
                })
              : t('overview.apiKernel', { ver: mihomoVersion?.version || '--' })}
          </div>
        </div>
      </div>

      {/* Main Chart + Quick Controls & System Snapshot */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 bento-card p-5">
          <SmoothTrafficChart />
        </div>

        <div className="bento-card p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <h3 className="font-display font-semibold text-sm text-[var(--text-primary)] flex items-center gap-2">
              <Server className="w-4 h-4 text-indigo-500" />
              <span>{t('overview.quickTitle')}</span>
            </h3>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{t('overview.ports')}</div>
                <div className="font-mono-num font-semibold mt-0.5">
                  {mihomoConfig
                    ? `${mihomoConfig.port || mihomoConfig['mixed-port'] || '-'} / ${mihomoConfig['socks-port'] || '-'}`
                    : '--'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{t('overview.lanIpv6')}</div>
                <div className="font-mono-num font-semibold mt-0.5">
                  {mihomoConfig
                    ? `${mihomoConfig['allow-lan'] ? t('overview.lanOn') : t('overview.lanOff')} · ${mihomoConfig.ipv6 ? 'IPv6' : 'IPv4'}`
                    : '--'}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runQuickAction('reload', reloadAndRefresh)}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'reload' ? 'animate-spin' : ''}`} />
              <span>{t('overview.actionReload')}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runQuickAction('fakeip', async () => {
                  await mihomoApi.flushFakeIp();
                  return t('overview.fakeIpDone');
                })
              }
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-amber-500/12 text-xs font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t('overview.actionFakeIp')}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runQuickAction('dns', async () => {
                  await mihomoApi.flushDns();
                  return t('overview.dnsDone');
                })
              }
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-amber-500/12 text-xs font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{t('overview.actionDns')}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                runQuickAction('refresh-all', async () => {
                  const provRes = await mihomoApi
                    .ruleProviders()
                    .catch(() => ({ providers: {} as Record<string, RuleProvider> }));
                  const httpProviders = Object.values(provRes.providers || {}).filter(
                    (p) => p.vehicleType !== 'Inline' && p.vehicleType !== 'Compatible',
                  );
                  await mihomoApi.updateGeo();
                  const results = await Promise.allSettled(
                    httpProviders.map((p) => mihomoApi.updateRuleProvider(p.name)),
                  );
                  const ok = results.filter((r) => r.status === 'fulfilled').length;
                  return t('overview.refreshAllDone', { ok, total: httpProviders.length });
                })
              }
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-cyan-500/12 text-xs font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <Globe2 className={`w-3.5 h-3.5 ${busyAction === 'refresh-all' ? 'animate-spin' : ''}`} />
              <span>{t('overview.actionRefreshAll')}</span>
            </button>

            <button
              type="button"
              onClick={() => setView('ops')}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-xs font-semibold text-indigo-600 dark:text-indigo-300 transition-colors cursor-pointer col-span-2"
            >
              <Database className="w-3.5 h-3.5" />
              <span>{t('overview.actionOps')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
