import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  ChevronRight,
  Pause,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { HoldToConfirm } from '../components/HoldToConfirm';
import { ProxyAvatar } from '../components/ProxyAvatar';
import { connectWs, mihomoApi } from '../lib/api';
import { formatBytes, formatRelativeTime, formatSpeed, stripLeadingEmoji } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { useAppStore } from '../store/useAppStore';
import type { ConnectionItem, ConnectionsPayload } from '../types/mihomo';

type SortField = 'downloadSpeed' | 'uploadSpeed' | 'total' | 'start' | 'host';
type BreakdownMode = 'host' | 'proxy' | 'rule' | 'client';

export const ConnectionsView: React.FC = () => {
  const { proxies, pushToast } = useAppStore();
  const { lang, t } = useI18n();
  const [activeConns, setActiveConns] = useState<ConnectionItem[]>([]);
  const [closedConns, setClosedConns] = useState<ConnectionItem[]>([]);
  const [tab, setTab] = useState<'active' | 'closed'>('active');
  const [paused, setPaused] = useState(false);
  const [search, setSearch] = useState('');
  const [networkFilter, setNetworkFilter] = useState<'all' | 'tcp' | 'udp'>('all');
  const [sortField, setSortField] = useState<SortField>('downloadSpeed');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedActive = selectedId ? activeConns.find((c) => c.id === selectedId) : undefined;
  const selectedConn = selectedActive ?? (selectedId ? closedConns.find((c) => c.id === selectedId) : undefined);
  const [showStats, setShowStats] = useState(false);
  const [breakdownMode, setBreakdownMode] = useState<BreakdownMode>('host');

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const sampledAt = useRef<number | null>(null);
  const prevMapRef = useRef<Map<string, ConnectionItem>>(new Map());
  const parentRef = useRef<HTMLDivElement | null>(null);

  const [offline, setOffline] = useState(false);
  useEffect(() => {
    return connectWs<ConnectionsPayload>('/mihomo/connections', (data) => {
      if (pausedRef.current || !data || !('connections' in data)) return;
      const now = performance.now();
      const elapsed = sampledAt.current === null ? 0 : (now - sampledAt.current) / 1000;
      sampledAt.current = now;
      const list = data.connections || [];
      const prevMap = prevMapRef.current;
      const nextMap = new Map<string, ConnectionItem>();

      const enriched = list.map((c) => {
        const prev = prevMap.get(c.id);
        const item: ConnectionItem = {
          ...c,
          downloadSpeed: prev && elapsed > 0 ? Math.max(0, c.download - prev.download) / elapsed : 0,
          uploadSpeed: prev && elapsed > 0 ? Math.max(0, c.upload - prev.upload) / elapsed : 0,
        };
        nextMap.set(c.id, item);
        return item;
      });

      const newlyClosed: ConnectionItem[] = [];
      for (const [id, oldConn] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          newlyClosed.push({ ...oldConn, downloadSpeed: 0, uploadSpeed: 0 });
        }
      }
      if (newlyClosed.length > 0) {
        setClosedConns((cur) => [...newlyClosed, ...cur].slice(0, 200));
      }

      prevMapRef.current = nextMap;
      setActiveConns(enriched);
    }, (disconnected) => {
      if (disconnected) sampledAt.current = null;
      setOffline(disconnected);
    });
  }, []);

  const filtered = useMemo(() => {
    const source = tab === 'active' ? activeConns : closedConns;
    const q = search.trim().toLowerCase();

    const list = source.filter((c) => {
      if (networkFilter !== 'all' && c.metadata.network.toLowerCase() !== networkFilter) {
        return false;
      }
      if (!q) return true;
      const host = (c.metadata.host || c.metadata.sniffHost || c.metadata.destinationIP || '').toLowerCase();
      const rule = `${c.rule} ${c.rulePayload}`.toLowerCase();
      const chains = c.chains.join(' ').toLowerCase();
      const proc = (c.metadata.process || '').toLowerCase();
      const src = c.metadata.sourceIP.toLowerCase();
      return (
        host.includes(q) ||
        rule.includes(q) ||
        chains.includes(q) ||
        proc.includes(q) ||
        src.includes(q)
      );
    });

    list.sort((a, b) => {
      if (sortField === 'downloadSpeed') return (b.downloadSpeed || 0) - (a.downloadSpeed || 0);
      if (sortField === 'uploadSpeed') return (b.uploadSpeed || 0) - (a.uploadSpeed || 0);
      if (sortField === 'total') return b.download + b.upload - (a.download + a.upload);
      if (sortField === 'start') return Date.parse(b.start) - Date.parse(a.start);
      const ha = a.metadata.host || a.metadata.destinationIP;
      const hb = b.metadata.host || b.metadata.destinationIP;
      return ha.localeCompare(hb);
    });

    return list;
  }, [activeConns, closedConns, tab, search, networkFilter, sortField]);

  const breakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of [...activeConns, ...closedConns]) {
      const total = c.download + c.upload;
      let key = 'Unknown';
      if (breakdownMode === 'host') {
        key = c.metadata.host || c.metadata.sniffHost || c.metadata.destinationIP || 'Unknown';
      } else if (breakdownMode === 'proxy') {
        key = c.chains[0] || 'DIRECT';
      } else if (breakdownMode === 'client') {
        key = c.metadata.sourceIP || 'Unknown';
      } else {
        key = c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule || 'MATCH';
      }
      map.set(key, (map.get(key) || 0) + total);
    }
    const entries = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    const max = Math.max(1, ...entries.map((e) => e[1]));
    return entries.map(([label, bytes]) => ({ label, bytes, pct: (bytes / max) * 100 }));
  }, [activeConns, closedConns, breakdownMode]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 10,
  });

  const handleCloseOne = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await mihomoApi.closeConnection(id);
      pushToast({ kind: 'success', title: t('conn.closedOne') });
      if (selectedConn?.id === id) setSelectedId(null);
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('conn.closeOneFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleCloseAll = async () => {
    try {
      await mihomoApi.closeAllConnections();
      pushToast({ kind: 'success', title: t('conn.closedAll') });
      setSelectedId(null);
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('conn.closeAllFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const hasActiveFilter = Boolean(search.trim()) || networkFilter !== 'all';
  const handleCloseFiltered = async () => {
    if (tab !== 'active' || filtered.length === 0) return;
    const targets = filtered.map((c) => c.id);
    const results = await Promise.allSettled(targets.map((id) => mihomoApi.closeConnection(id)));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    if (ok > 0) {
      pushToast({ kind: 'success', title: t('conn.closedFiltered', { n: ok }) });
      if (selectedConn && targets.includes(selectedConn.id)) setSelectedId(null);
    } else {
      pushToast({ kind: 'warning', title: t('conn.closeOneFailed') });
    }
  };

  return (
    <div className="space-y-4">
      {offline && <p role="status" className="text-xs text-amber-500">{t('stream.offline')}</p>}
      {/* Toolbar */}
      <div className="bento-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="inline-flex p-1 rounded-xl bg-[var(--bg-subtle)]">
              <button
                type="button"
                onClick={() => setTab('active')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  tab === 'active'
                    ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {t('conn.active', { n: activeConns.length })}
              </button>
              <button
                type="button"
                onClick={() => setTab('closed')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  tab === 'closed'
                    ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {t('conn.closed', { n: closedConns.length })}
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                sampledAt.current = null;
                setPaused((p) => !p);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                paused
                  ? 'bg-amber-500/14 border-amber-500/30 text-amber-600 dark:text-amber-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>{paused ? t('conn.resume') : t('conn.pause')}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowStats((s) => !s)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                showStats
                  ? 'bg-indigo-500/14 border-indigo-500/30 text-indigo-600 dark:text-indigo-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>{t('conn.stats')}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {tab === 'active' && hasActiveFilter && filtered.length > 0 && filtered.length < activeConns.length && (
              <button
                type="button"
                onClick={() => void handleCloseFiltered()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/14 hover:bg-amber-500/22 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs font-semibold cursor-pointer transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                <span>{t('conn.closeFiltered', { n: filtered.length })}</span>
              </button>
            )}
            <HoldToConfirm
              label={t('conn.closeAll')}
              holdingLabel={t('conn.closeAllHold')}
              variant="danger"
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onConfirm={handleCloseAll}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] focus-within:border-indigo-500/40">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('conn.searchPlaceholder')}
              className="flex-1 bg-transparent text-xs outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>

          <div className="inline-flex p-1 rounded-xl bg-[var(--bg-subtle)] text-xs">
            {(['all', 'tcp', 'udp'] as const).map((net) => (
              <button
                key={net}
                type="button"
                onClick={() => setNetworkFilter(net)}
                className={`px-2.5 py-1 rounded-lg uppercase font-mono-num font-semibold cursor-pointer ${
                  networkFilter === net
                    ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {net}
              </button>
            ))}
          </div>

          <select
            value={sortField}
            onChange={(e) => setSortField(e.target.value as SortField)}
            className="px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] outline-none cursor-pointer"
          >
            <option value="downloadSpeed">{t('conn.sortDown')}</option>
            <option value="uploadSpeed">{t('conn.sortUp')}</option>
            <option value="total">{t('conn.sortTotal')}</option>
            <option value="start">{t('conn.sortStart')}</option>
            <option value="host">{t('conn.sortHost')}</option>
          </select>
        </div>
      </div>

      {/* Top Traffic Breakdown Chart */}
      <AnimatePresence>
        {showStats && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden"
          >
            <div className="bento-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--text-primary)]">{t('conn.topTitle')}</span>
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--bg-subtle)] text-[11px]">
                  {(
                    [
                      ['host', t('conn.topHost')],
                      ['proxy', t('conn.topProxy')],
                      ['rule', t('conn.topRule')],
                      ['client', t('conn.topClient')],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBreakdownMode(k)}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                        breakdownMode === k
                          ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                {breakdown.map((row) => (
                  <div key={row.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="inline-flex items-center gap-1.5 truncate font-medium text-[var(--text-primary)] max-w-[72%]">
                        {breakdownMode === 'proxy' && (
                          <ProxyAvatar name={row.label} icon={proxies[row.label]?.icon} size="xs" />
                        )}
                        <span className="truncate">
                          {breakdownMode === 'proxy' ? stripLeadingEmoji(row.label) : row.label}
                        </span>
                      </span>
                      <span className="font-mono-num text-[var(--text-secondary)] shrink-0">
                        {formatBytes(row.bytes)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                        style={{ width: `${row.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
                {breakdown.length === 0 && (
                  <div className="text-xs text-[var(--text-muted)] py-2">{t('conn.noStats')}</div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Virtualized Connections List */}
      <div className="bento-card overflow-hidden">
        <div ref={parentRef} className="h-[560px] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-[var(--text-muted)]">
              {t('conn.empty')}
            </div>
          ) : (
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const conn = filtered[vRow.index];
                const host =
                  conn.metadata.host || conn.metadata.sniffHost || conn.metadata.destinationIP;
                const exitNode = conn.chains[0] || 'DIRECT';
                const chain = [...conn.chains]
                  .reverse()
                  .map((c) => stripLeadingEmoji(c))
                  .join(' → ');

                return (
                  <div
                    key={conn.id}
                    onClick={() => setSelectedId(conn.id)}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="px-4 flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <ProxyAvatar name={exitNode} icon={proxies[exitNode]?.icon} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num font-bold uppercase ${
                              conn.metadata.network === 'tcp'
                                ? 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300'
                                : 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300'
                            }`}
                          >
                            {conn.metadata.network}
                          </span>
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {host}:{conn.metadata.destinationPort}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)] mt-1 truncate">
                          <span className="truncate text-indigo-500 dark:text-indigo-300 font-medium">
                            {chain}
                          </span>
                          <span>·</span>
                          <span className="truncate">
                            {conn.rule}
                            {conn.rulePayload ? `(${conn.rulePayload})` : ''}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="hidden sm:flex items-center gap-4 text-right font-mono-num text-xs shrink-0">
                      <div>
                        <div className="text-cyan-600 dark:text-cyan-400">
                          ↓ {formatSpeed(conn.downloadSpeed)}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {formatBytes(conn.download)}
                        </div>
                      </div>
                      <div>
                        <div className="text-indigo-600 dark:text-indigo-400">
                          ↑ {formatSpeed(conn.uploadSpeed)}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {formatBytes(conn.upload)}
                        </div>
                      </div>
                    </div>

                    {tab === 'active' && (
                      <button
                        type="button"
                        onClick={(e) => void handleCloseOne(e, conn.id)}
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                        title={t('conn.closeOneTitle')}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Connection Detail Slide-over Drawer */}
      <AnimatePresence>
        {selectedConn && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSelectedId(null)}
            className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-xs flex justify-end"
          >
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 380, damping: 34 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md h-full bg-[var(--bg-surface-strong)] border-l border-[var(--border-subtle)] p-5 overflow-y-auto space-y-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display font-bold text-base">{t('conn.detailTitle')}</h3>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] space-y-2">
                <div className="text-[11px] font-medium text-[var(--text-muted)]">{t('conn.chain')}</div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                  {[...selectedConn.chains].reverse().map((node, i, arr) => (
                    <React.Fragment key={`${node}-${i}`}>
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--bg-surface-strong)] border border-[var(--border-subtle)]">
                        <ProxyAvatar name={node} icon={proxies[node]?.icon} size="xs" />
                        <span>{stripLeadingEmoji(node)}</span>
                      </span>
                      {i < arr.length - 1 && <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />}
                    </React.Fragment>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 text-xs">
                {[
                  [t('conn.meta.host'), selectedConn.metadata.host || '--'],
                  [t('conn.meta.sniff'), selectedConn.metadata.sniffHost || '--'],
                  [
                    t('conn.meta.dest'),
                    `${selectedConn.metadata.destinationIP || '--'}:${selectedConn.metadata.destinationPort}`,
                  ],
                  [t('conn.meta.src'), `${selectedConn.metadata.sourceIP}:${selectedConn.metadata.sourcePort}`],
                  [
                    t('conn.meta.inbound'),
                    `${selectedConn.metadata.inboundName ? `${selectedConn.metadata.inboundName} · ` : ''}${selectedConn.metadata.type} (${selectedConn.metadata.network.toUpperCase()})`,
                  ],
                  [t('conn.meta.dnsMode'), selectedConn.metadata.dnsMode || '--'],
                  [t('conn.meta.remoteDest'), selectedConn.metadata.remoteDestination || '--'],
                  [
                    t('conn.meta.rule'),
                    `${selectedConn.rule}${selectedConn.rulePayload ? ` → ${selectedConn.rulePayload}` : ''}`,
                  ],
                  [t('conn.meta.proc'), selectedConn.metadata.process || '--'],
                  ...(selectedConn.metadata.processPath
                    ? [[t('conn.meta.procPath'), selectedConn.metadata.processPath]]
                    : []),
                  [t('conn.meta.start'), formatRelativeTime(selectedConn.start, lang)],
                  [
                    t('conn.meta.traffic'),
                    `${formatBytes(selectedConn.download)} / ${formatBytes(selectedConn.upload)}`,
                  ],
                  [t('conn.meta.id'), selectedConn.id],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="flex items-start justify-between gap-4 py-2 border-b border-[var(--border-subtle)]"
                  >
                    <span className="text-[var(--text-muted)] shrink-0">{label}</span>
                    <span className="font-mono-num text-right text-[var(--text-primary)] break-all">
                      {value}
                    </span>
                  </div>
                ))}
              </div>

              {selectedActive && !offline && !paused && (
                <button
                  type="button"
                  onClick={(e) => void handleCloseOne(e, selectedConn.id)}
                  className="w-full py-2.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-semibold cursor-pointer"
                >
                  {t('conn.closeBtn')}
                </button>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
