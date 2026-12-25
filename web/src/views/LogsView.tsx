import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDownUp,
  Download,
  Pause,
  Play,
  Search,
  Terminal,
  Trash2,
} from 'lucide-react';
import { buildSseUrl, connectWs, mihomoApi } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useAppStore } from '../store/useAppStore';
import type { LogEntry } from '../types/mihomo';

type LogSource = 'api' | 'runtime';
type LogLevelFilter = 'all' | 'debug' | 'info' | 'warning' | 'error';
type StreamLevel = 'debug' | 'info' | 'warning' | 'error';

const LEVEL_RANK: Record<string, number> = {
  debug: 0,
  info: 1,
  warning: 2,
  error: 3,
  silent: 4,
};

const LEVEL_STYLES: Record<string, string> = {
  debug: 'bg-slate-500/15 text-slate-500 dark:text-slate-300',
  info: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300',
  warning: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
  error: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
};

export const LogsView: React.FC = () => {
  const { mihomoConfig, setMihomoConfig, pushToast } = useAppStore();
  const { lang, t } = useI18n();
  const [source, setSource] = useState<LogSource>('api');
  const [apiLogs, setApiLogs] = useState<LogEntry[]>([]);
  const [runtimeLogs, setRuntimeLogs] = useState<string[]>([]);
  const [level, setLevel] = useState<LogLevelFilter>('all');
  const [streamLevel, setStreamLevel] = useState<StreamLevel>('info');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [search, setSearch] = useState('');
  const [paused, setPaused] = useState(false);
  const [syncingLevel, setSyncingLevel] = useState(false);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const idCounter = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (source !== 'api') return;
    return connectWs<Partial<LogEntry>>(`/mihomo/logs?level=${streamLevel}`, (parsed) => {
      if (pausedRef.current || !parsed?.payload) return;
      const entry: LogEntry = {
        id: idCounter.current++,
        type: (parsed.type as LogEntry['type']) || 'info',
        payload: parsed.payload,
        time: new Date().toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US', { hour12: false }),
      };
      setApiLogs((prev) => [...prev, entry].slice(-600));
    }, setOffline);
  }, [source, streamLevel, lang]);

  useEffect(() => {
    if (source !== 'runtime') return;
    const es = new EventSource(buildSseUrl('/api/ops/runtime-log/stream'));
    es.onopen = () => setOffline(false);
    es.onerror = () => setOffline(true);
    es.addEventListener('init', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { lines: string[] };
        setRuntimeLogs(data.lines.slice(-500));
      } catch {
        // ignore
      }
    });
    es.addEventListener('lines', (ev) => {
      if (pausedRef.current) return;
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { lines: string[] };
        setRuntimeLogs((prev) => [...prev, ...data.lines].slice(-500));
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [source]);

  const filteredApiLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = apiLogs.filter((l) => {
      if (level !== 'all' && l.type !== level) return false;
      if (q && !l.payload.toLowerCase().includes(q)) return false;
      return true;
    });
    return order === 'desc' ? [...list].reverse() : list;
  }, [apiLogs, level, search, order]);

  const filteredRuntimeLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? runtimeLogs.filter((l) => l.toLowerCase().includes(q)) : runtimeLogs;
    return order === 'desc' ? [...list].reverse() : list;
  }, [runtimeLogs, search, order]);

  const activeCount = source === 'api' ? filteredApiLogs.length : filteredRuntimeLogs.length;

  const rowVirtualizer = useVirtualizer({
    count: activeCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 30,
    overscan: 16,
  });

  useEffect(() => {
    if (order === 'asc' && !paused && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeCount, order, paused, source]);

  const kernelLogLevel = (mihomoConfig?.['log-level'] || '').toLowerCase();
  const levelMismatch =
    source === 'api' &&
    Boolean(kernelLogLevel) &&
    LEVEL_RANK[streamLevel] !== undefined &&
    LEVEL_RANK[kernelLogLevel] !== undefined &&
    LEVEL_RANK[streamLevel] < LEVEL_RANK[kernelLogLevel];

  const handleSyncKernelLevel = async () => {
    if (syncingLevel) return;
    setSyncingLevel(true);
    try {
      await mihomoApi.patchConfigs({ 'log-level': streamLevel });
      const nextCfg = await mihomoApi.configs().catch(() => null);
      if (nextCfg) setMihomoConfig(nextCfg);
      pushToast({ kind: 'success', title: t('logs.kernelLevelUpdated', { lvl: streamLevel }) });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('ops.opFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncingLevel(false);
    }
  };

  const handleExport = () => {
    const text =
      source === 'api'
        ? filteredApiLogs.map((l) => `[${l.time}] [${l.type.toUpperCase()}] ${l.payload}`).join('\n')
        : filteredRuntimeLogs.join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mihomo-${source}-logs.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {offline && <p role="status" className="text-xs text-amber-500">{t('stream.offline')}</p>}
      <div className="bento-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex p-1 rounded-xl bg-[var(--bg-subtle)]">
            <button
              type="button"
              onClick={() => setSource('api')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                source === 'api'
                  ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {t('logs.sourceApi')}
            </button>
            <button
              type="button"
              onClick={() => setSource('runtime')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                source === 'runtime'
                  ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {t('logs.sourceRuntime')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {source === 'api' && (
              <select
                value={streamLevel}
                onChange={(e) => setStreamLevel(e.target.value as StreamLevel)}
                className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none cursor-pointer"
              >
                <option value="debug">{t('logs.subLevel', { lvl: 'debug' })}</option>
                <option value="info">{t('logs.subLevel', { lvl: 'info' })}</option>
                <option value="warning">{t('logs.subLevel', { lvl: 'warning' })}</option>
                <option value="error">{t('logs.subLevel', { lvl: 'error' })}</option>
              </select>
            )}

            <button
              type="button"
              onClick={() => setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ArrowDownUp className="w-3.5 h-3.5" />
              <span>{t(order === 'asc' ? 'logs.orderAsc' : 'logs.orderDesc')}</span>
            </button>

            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                paused
                  ? 'bg-amber-500/14 border-amber-500/30 text-amber-600 dark:text-amber-300'
                  : 'bg-[var(--bg-subtle)] border-transparent text-[var(--text-secondary)]'
              }`}
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>{paused ? t('logs.resume') : t('logs.pause')}</span>
            </button>

            <button
              type="button"
              onClick={() => (source === 'api' ? setApiLogs([]) : setRuntimeLogs([]))}
              className="p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-rose-500 cursor-pointer"
              title={t('logs.clear')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleExport}
              className="p-2 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-indigo-500 cursor-pointer"
              title={t('logs.export')}
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {levelMismatch && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-700 dark:text-amber-300">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{t('logs.levelMismatch', { kernel: kernelLogLevel, sub: streamLevel })}</span>
            </span>
            <button
              type="button"
              disabled={syncingLevel}
              onClick={() => void handleSyncKernelLevel()}
              className="px-2.5 py-1 rounded-lg bg-amber-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              {t('logs.syncKernelLevel', { lvl: streamLevel })}
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('logs.searchPlaceholder')}
              className="flex-1 bg-transparent text-xs outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>

          {source === 'api' && (
            <div className="inline-flex p-1 rounded-xl bg-[var(--bg-subtle)] text-[11px]">
              {(['all', 'debug', 'info', 'warning', 'error'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevel(lvl)}
                  className={`px-2.5 py-1 rounded-lg uppercase font-mono-num font-semibold cursor-pointer ${
                    level === lvl
                      ? 'bg-[var(--bg-surface-strong)] text-[var(--text-primary)] shadow-sm'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bento-card-strong overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] font-mono-num text-[var(--text-muted)]">
          <span className="flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-indigo-500" />
            {source === 'api' ? 'ws://mihomo/logs' : 'sse://ops/runtime-log/stream'}
            {source === 'api' && kernelLogLevel && (
              <span className="ml-2 px-1.5 py-0.5 rounded bg-[var(--bg-subtle)]">
                {t('logs.kernelLevel', { lvl: kernelLogLevel })}
              </span>
            )}
          </span>
          <span>
            {source === 'api'
              ? t('logs.countEntries', { n: filteredApiLogs.length })
              : t('logs.countLines', { n: filteredRuntimeLogs.length })}
          </span>
        </div>

        <div ref={scrollRef} className="h-[560px] overflow-y-auto p-3 font-mono-num text-xs">
          {activeCount === 0 ? (
            <div className="h-full flex items-center justify-center text-[var(--text-muted)]">
              {source === 'api' ? t('logs.waitingApi') : t('logs.emptyRuntime')}
            </div>
          ) : (
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                if (source === 'api') {
                  const l = filteredApiLogs[vRow.index];
                  return (
                    <div
                      key={l.id}
                      data-index={vRow.index}
                      ref={rowVirtualizer.measureElement}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${vRow.start}px)`,
                      }}
                      className="flex items-start gap-2.5 px-2.5 py-1 rounded-lg hover:bg-[var(--bg-subtle)]"
                    >
                      <span className="text-[10px] text-[var(--text-muted)] shrink-0 mt-0.5">
                        {l.time}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-bold shrink-0 ${
                          LEVEL_STYLES[l.type] || LEVEL_STYLES.info
                        }`}
                      >
                        {l.type}
                      </span>
                      <span className="text-[var(--text-primary)] break-all leading-relaxed">
                        {l.payload}
                      </span>
                    </div>
                  );
                }
                const line = filteredRuntimeLogs[vRow.index];
                return (
                  <div
                    key={vRow.index}
                    data-index={vRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="px-2.5 py-1 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] break-all leading-relaxed"
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
