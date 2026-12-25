import React, { useEffect, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, basicSetup } from 'codemirror';
import { yaml } from '@codemirror/lang-yaml';
import { oneDark } from '@codemirror/theme-one-dark';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  ChevronDown,
  CloudDownload,
  Compass,
  Eraser,
  ExternalLink,
  FileCode2,
  FolderSync,
  Globe2,
  History,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { HoldToConfirm } from '../components/HoldToConfirm';
import { mihomoApi, opsApi, type FlagChanges, type RuntimeSettings } from '../lib/api';
import { formatBytes, formatDuration, formatExpireDays, formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { refreshDashboard, refreshProcessStatus, useAppStore } from '../store/useAppStore';
import type {
  ConfigBackup,
  OpsSubscription,
  ReleaseCheck,
  UpdateProgressEvent,
} from '../types/mihomo';

type OpsTab = 'service' | 'subscriptions' | 'kernel' | 'editor';

const DiffViewer: React.FC<{ patch: string; added: number; removed: number; title: string }> = ({
  patch,
  added,
  removed,
  title,
}) => (
  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-strong)] overflow-hidden">
    <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] font-mono-num">
      <span className="font-semibold text-[var(--text-primary)]">{title}</span>
      <div className="flex items-center gap-2">
        <span className="text-emerald-500">+{added}</span>
        <span className="text-rose-500">-{removed}</span>
      </div>
    </div>
    <pre className="p-3 max-h-[300px] overflow-auto text-[11px] font-mono-num leading-relaxed">
      {patch.split('\n').map((line, i) => {
        const cls =
          line.startsWith('+') && !line.startsWith('+++')
            ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
            : line.startsWith('-') && !line.startsWith('---')
              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
              : line.startsWith('@@')
                ? 'text-indigo-500 font-semibold'
                : 'text-[var(--text-secondary)]';
        return (
          <div key={i} className={`px-1.5 ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  </div>
);

const YamlEditor: React.FC<{
  value: string;
  onChange: (val: string) => void;
  dark: boolean;
}> = ({ value, onChange, dark }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!containerRef.current) return;
    const extensions = [
      basicSetup,
      yaml(),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onChangeRef.current(update.state.doc.toString());
        }
      }),
      EditorView.theme({
        '&': { height: '420px', fontSize: '12px' },
        '.cm-scroller': { fontFamily: '"JetBrains Mono", monospace' },
      }),
    ];
    if (dark) extensions.push(oneDark);

    const view = new EditorView({
      state: EditorState.create({ doc: value, extensions }),
      parent: containerRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [dark]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      className="rounded-xl overflow-hidden border border-[var(--border-subtle)]"
    />
  );
};

type ConfigMeta = { original: string; digest: string; size: number; mtime: string | null };
export type EditorDraft = { text: string; meta: ConfigMeta; saveOnly: boolean };

// The parent owns the in-memory draft while other views are mounted. Never
// store YAML (which can include credentials) in localStorage or sessionStorage.
export const ServerOpsView: React.FC<{ draft: React.RefObject<EditorDraft | null> }> = ({ draft }) => {
  const {
    processStatus,
    dashboardRevision,
    authStatus,
    mihomoConfig,
    setMihomoConfig,
    resolvedTheme,
    pushToast,
  } = useAppStore();
  const { lang, t } = useI18n();

  const [tab, setTab] = useState<OpsTab>('service');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);

  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [settingsError, setSettingsError] = useState(false);
  const [settingsRetry, setSettingsRetry] = useState(0);
  const readOnly = authStatus?.opsMode === 'production' && authStatus.readOnlyProxy;
  const pinned = Object.keys(settings?.overrides ?? {});

  const [subs, setSubs] = useState<OpsSubscription[]>([]);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [editSubName, setEditSubName] = useState('');
  const [editSubUrl, setEditSubUrl] = useState('');
  const [subPreview, setSubPreview] = useState<{
    subId: string;
    digest: string;
    patch: string;
    added: number;
    removed: number;
    valid: boolean;
    error?: string;
    stats?: { proxies: number; proxyGroups: number; rules: number };
  } | null>(null);

  const [releaseCheck, setReleaseCheck] = useState<ReleaseCheck | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const updateCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      updateCleanupRef.current?.();
    };
  }, []);

  const [saveOnly, setSaveOnly] = useState(draft.current?.saveOnly ?? false);
  const reloadMode = saveOnly ? 'none' : 'hot';
  const [configText, setConfigText] = useState(draft.current?.text ?? '');
  const [configMeta, setConfigMeta] = useState<ConfigMeta | null>(draft.current?.meta ?? null);
  const dirty = configMeta !== null && configText !== configMeta.original;
  useEffect(() => {
    draft.current = dirty && configMeta ? { text: configText, meta: configMeta, saveOnly } : null;
  }, [draft, dirty, configText, configMeta, saveOnly]);

  const [loadingConfig, setLoadingConfig] = useState(false);
  const editorLocked = loadingConfig || busy !== null;
  const [editorDiff, setEditorDiff] = useState<{ backup?: { name: string; digest: string }; patch: string; added: number; removed: number } | null>(null);
  const [backups, setBackups] = useState<ConfigBackup[]>([]);

  const refreshStatus = async () => {
    try {
      await refreshProcessStatus();
    } catch {
      // ignore
    }
  };

  const loadSubscriptions = async () => {
    try {
      const res = await opsApi.subscriptions();
      setSubs(res.subscriptions);
    } catch {
      // ignore
    }
  };

  const loadConfigAndBackups = async () => {
    setLoadingConfig(true);
    try {
      const [cfg, bks] = await Promise.all([opsApi.getConfig(), opsApi.backups()]);
      const original = cfg.content.replace(/\r\n?/g, '\n');
      setConfigText(original);
      setConfigMeta({ original, digest: cfg.digest, size: cfg.size, mtime: cfg.mtime });
      setBackups(bks.backups);
      setEditorDiff(null);
    } catch (err) {
      pushToast({ kind: 'error', title: t('ops.opFailed'), detail: String(err) });
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  const pendingEditorLoad = useRef(false);
  useEffect(() => {
    if (tab === 'subscriptions') void loadSubscriptions();
    pendingEditorLoad.current = tab === 'editor';
  }, [tab, dashboardRevision]);

  useEffect(() => {
    if (!pendingEditorLoad.current || busy !== null) return;
    pendingEditorLoad.current = false;
    if (!dirty && !loadingConfig) void loadConfigAndBackups();
    else if (dirty) void opsApi.backups().then((b) => setBackups(b.backups)).catch(() => {});
  }, [tab, busy, dashboardRevision]);

  useEffect(() => {
    if (tab !== 'service' || busy) return;
    let active = true;
    setSettingsError(false);
    opsApi.runtimeFlags().then((state) => {
      if (active) setSettings(state);
    }).catch(() => {
      if (active) setSettingsError(true);
    });
    return () => { active = false; };
  }, [tab, busy, settingsRetry, dashboardRevision]);

  const runOp = async (key: string, fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(key);
    try {
      const msg = await fn();
      pushToast({ kind: 'success', title: msg });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: t(key === 'reload' ? 'ops.reloadUnconfirmed' : 'ops.opFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      // A failed readiness probe may leave a running process, or recovery
      // may have launched a different PID. Always reconcile the actual state.
      try {
        if (authStatus?.opsMode === 'production' || key === 'reload') await refreshDashboard();
        else await refreshStatus();
      } finally {
        setBusy(null);
      }
    }
  };

  const saveFlags = (changes: FlagChanges) => runOp('flags', async () => {
    const state = await opsApi.saveRuntimeFlags(changes);
    setSettings(state);
    setSubPreview(null);
    return t(Object.values(changes).every((v) => v === null) ? 'ops.flagsReset' : 'ops.flagsSaved');
  });

  const handleAddSub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubUrl.trim()) return;
    await runOp('add-sub', async () => {
      await opsApi.addSubscription(newSubName.trim() || 'Subscription', newSubUrl.trim());
      setNewSubName('');
      setNewSubUrl('');
      await loadSubscriptions();
      return t('ops.subAdded');
    });
  };

  const handlePreviewSub = async (subId: string) => {
    setSubPreview(null);
    setBusy(`preview-${subId}`);
    try {
      const res = await opsApi.previewSubscription({ id: subId });
      setSubPreview({
        subId,
        digest: res.digest,
        patch: res.diff.patch,
        added: res.diff.addedLines,
        removed: res.diff.removedLines,
        valid: res.validation.valid,
        error: res.validation.error,
        stats: res.validation.stats,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: t('ops.opFailed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const runLivePatch = async (key: string, patch: Record<string, unknown>) => {
    await runOp(key, async () => {
      await mihomoApi.patchConfigs(patch);
      const refreshed = await mihomoApi.configs().catch(() => null);
      if (refreshed) setMihomoConfig(refreshed);
      return t('ops.liveSaved');
    });
  };

  const refreshAllRuleProviders = async () => {
    const provRes = await mihomoApi.ruleProviders();
    const updatable = Object.values(provRes.providers || {}).filter(
      (p) => p.vehicleType !== 'Inline' && p.vehicleType !== 'Compatible',
    );
    const results = await Promise.allSettled(
      updatable.map((p) => mihomoApi.updateRuleProvider(p.name)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    return { ok, total: updatable.length };
  };

  const handleSaveEditSub = async (subId: string) => {
    if (!editSubName.trim() || !editSubUrl.trim()) return;
    await runOp(`edit-sub-${subId}`, async () => {
      await opsApi.updateSubscription(subId, editSubName.trim(), editSubUrl.trim());
      setEditingSubId(null);
      await loadSubscriptions();
      return t('ops.subUpdated');
    });
  };

  const handleStartKernelUpdate = () => {
    if (busy || updateCleanupRef.current) return;
    setConfirmAction(null);
    setBusy('update');
    setUpdateProgress({ stage: 'checking', percent: 3, message: 'Connecting...' });
    updateCleanupRef.current = opsApi.streamKernelUpdate((ev) => {
      setUpdateProgress(ev);
      if (ev.stage === 'done' || ev.stage === 'error') {
        updateCleanupRef.current = null;
        void refreshDashboard().finally(() => setBusy(null));
      }
      if (ev.stage === 'done') {
        pushToast({ kind: 'success', title: t('ops.updateDone'), detail: ev.message });
      } else if (ev.stage === 'error') {
        pushToast({ kind: 'error', title: t('ops.updateFail'), detail: ev.message });
      }
    }, releaseCheck?.latestVersion);
  };

  return (
    <div className="space-y-5">
      {processStatus && (
        <div
          className={`bento-card px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs border ${
            processStatus.opsMode === 'sandbox'
              ? 'border-amber-500/30 bg-amber-500/[0.07]'
              : 'border-emerald-500/30 bg-emerald-500/[0.06]'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <ShieldAlert
              className={`w-4 h-4 shrink-0 ${
                processStatus.opsMode === 'sandbox' ? 'text-amber-500' : 'text-emerald-500'
              }`}
            />
            <div>
              <span className="font-semibold">
                {processStatus.opsMode === 'sandbox' ? t('ops.bannerSandbox') : t('ops.bannerProd')}
              </span>
              <span className="text-[var(--text-secondary)] ml-2 font-mono-num">
                {t('ops.targetDir', { dir: processStatus.mihomoDir })}
              </span>
            </div>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            {processStatus.opsMode === 'sandbox' ? t('ops.sandboxHint') : t('ops.prodHint')}
          </span>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="inline-flex flex-wrap p-1 rounded-2xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] gap-1">
        {(
          [
            ['service', t('ops.tabService'), <Power className="w-3.5 h-3.5" />],
            ['subscriptions', t('ops.tabSubs'), <FolderSync className="w-3.5 h-3.5" />],
            ['kernel', t('ops.tabKernel'), <CloudDownload className="w-3.5 h-3.5" />],
            ['editor', t('ops.tabEditor'), <FileCode2 className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`relative px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
              tab === id
                ? 'text-indigo-600 dark:text-indigo-200'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {tab === id && (
              <motion.span
                layoutId="ops-subtab"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-0 rounded-xl bg-[var(--bg-surface-strong)] shadow-sm border border-[var(--border-subtle)]"
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              {icon}
              <span>{label}</span>
            </span>
          </button>
        ))}
      </div>

      {(tab === 'editor' || tab === 'subscriptions') && (
        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input type="checkbox" checked={saveOnly} disabled={busy !== null}
            onChange={(e) => setSaveOnly(e.target.checked)} className="accent-indigo-500" />
          {t('ops.saveOnlyHint')}
        </label>
      )}

      {/* TAB 1: Service Lifecycle & Runtime Config */}
      {tab === 'service' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bento-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-sm">{t('ops.procTitle')}</h3>
                <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">{t('ops.procSub')}</p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                  processStatus?.running
                    ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                    : 'bg-slate-500/12 text-slate-500'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    processStatus?.running ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                  }`}
                />
                {processStatus?.running
                  ? t('ops.running', { pid: processStatus.pid ?? '--' })
                  : t(processStatus ? 'ops.stopped' : 'ops.statusUnknown')}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{t('ops.dirVersion')}</div>
                <div className="font-mono-num font-bold mt-0.5">{processStatus?.version || '--'}</div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{t('ops.uptime')}</div>
                <div className="font-mono-num font-bold mt-0.5">
                  {formatDuration(processStatus?.uptimeSec)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">{t('ops.rss')}</div>
                <div className="font-mono-num font-bold mt-0.5">
                  {processStatus?.rssBytes == null ? '--' : formatBytes(processStatus.rssBytes)}
                </div>
              </div>
            </div>

            {processStatus?.dataFiles && processStatus.dataFiles.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                  {t('ops.cacheFiles')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                  {processStatus.dataFiles.map((df) => (
                    <div
                      key={df.name}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] font-mono-num"
                    >
                      <span
                        className={`truncate ${
                          df.exists ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)] line-through'
                        }`}
                      >
                        {df.name}
                        {df.fileCount !== undefined && df.exists ? ` (${t('ops.fileCount', { n: df.fileCount })})` : ''}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                        {df.exists
                          ? `${formatBytes(df.size)} · ${formatRelativeTime(df.mtime, lang)}`
                          : t('ops.missingFile')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              {!processStatus && (
                <button type="button" className="text-xs text-indigo-500" onClick={() => void refreshStatus()}>
                  {t('ops.refresh')}
                </button>
              )}
              {processStatus?.running === false && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => runOp('start', async () => (await opsApi.start()).message)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{t('ops.btnStart')}</span>
                </button>
              )}

              <button
                type="button"
                disabled={busy !== null}
                onClick={() => runOp('reload', async () => (await opsApi.reload()).message)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy === 'reload' ? 'animate-spin' : ''}`} />
                <span>{t('ops.btnReload')}</span>
              </button>

              {confirmAction === 'restart' ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/30 text-xs">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirmAction(null);
                      void runOp('restart', async () => (await opsApi.restart(false)).message);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 text-white font-semibold cursor-pointer"
                  >
                    {t('ops.btnRestart')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {t('ops.collapse')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setConfirmAction('restart')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${busy === 'restart' ? 'animate-spin' : ''}`} />
                  <span>{t('ops.btnRestart')}</span>
                </button>
              )}

              {processStatus?.running && (
                <HoldToConfirm
                  label={t('ops.btnStop')}
                  holdingLabel={t('ops.btnStopHold')}
                  variant="danger"
                  loading={busy === 'stop'}
                  icon={<Power className="w-3.5 h-3.5" />}
                  onConfirm={() => runOp('stop', async () => (await opsApi.stop()).message)}
                />
              )}
            </div>

            {/* Online Zero-Downtime Refresh (Replaces flush in normal usage) */}
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
              <div>
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  {t('ops.onlineRefreshTitle')}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  {t('ops.onlineRefreshSub')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('refresh-all', async () => {
                      await mihomoApi.updateGeo();
                      const { ok, total } = await refreshAllRuleProviders();
                      const caches = await Promise.allSettled([mihomoApi.flushDns(), mihomoApi.flushFakeIp()]);
                      for (const result of caches) {
                        if (result.status === 'rejected') throw result.reason;
                      }
                      return t('overview.refreshAllDone', { ok, total });
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${busy === 'refresh-all' ? 'animate-spin' : ''}`} />
                  <span>{t('ops.btnRefreshAll')}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('refresh-rules', async () => {
                      const { ok, total } = await refreshAllRuleProviders();
                      return t('rules.providersAllUpdated', { ok, total });
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span>{t('ops.btnRefreshRules')}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('refresh-geo', async () => {
                      await mihomoApi.updateGeo();
                      return t('overview.geoDone');
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-cyan-500/12 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Globe2 className="w-3.5 h-3.5" />
                  <span>{t('ops.btnRefreshGeo')}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('flush-dns', async () => {
                      await mihomoApi.flushDns();
                      return t('overview.dnsDone');
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-amber-500/12 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>{t('ops.btnFlushDns')}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('flush-fakeip', async () => {
                      await mihomoApi.flushFakeIp();
                      return t('overview.fakeIpDone');
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-amber-500/12 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('ops.btnFlushFakeIp')}</span>
                </button>
              </div>
            </div>

            {/* Emergency Flush & Restart folded away */}
            <details className="pt-2 border-t border-[var(--border-subtle)] text-xs">
              <summary className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 select-none">
                <ChevronDown className="w-3.5 h-3.5" />
                <span>{t('ops.advancedRecovery')}</span>
              </summary>
              <div className="pt-2.5">
                <HoldToConfirm
                  label={t('ops.btnFlushRestart')}
                  holdingLabel={t('ops.btnFlushRestartHold')}
                  variant="warning"
                  loading={busy === 'restart-flush'}
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onConfirm={() =>
                    runOp('restart-flush', async () => (await opsApi.restart(true)).message)
                  }
                />
              </div>
            </details>
          </div>

          <div className="bento-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display font-bold text-sm">{t('ops.runtimeTitle')}</h3>
              {pinned.length > 0 && !settingsError && (
                <button
                  type="button"
                  disabled={busy !== null || readOnly}
                  className="flex items-center gap-1 text-xs font-medium text-indigo-500 hover:underline cursor-pointer disabled:opacity-50"
                  onClick={() => void saveFlags(Object.fromEntries(pinned.map((key) => [key, null])))}
                >
                  <RotateCcw className="w-3 h-3" /> {t('ops.resetAllFlags')}
                </button>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              {t(readOnly ? 'ops.flagsReadonly' : 'ops.runtimeSub')}
            </p>
            {settingsError ? (
              <p role="alert" className="text-xs text-rose-500">
                {t('ops.flagsLoadingFailed')}{' '}
                <button type="button" className="underline" onClick={() => setSettingsRetry((n) => n + 1)}>
                  {t('dock.refresh')}
                </button>
              </p>
            ) : !settings ? (
              <p className="text-xs text-[var(--text-muted)]">{t('dock.loading')}</p>
            ) : (
              <div className="space-y-2.5">
                {([
                  ['allow-lan', t('ops.flagAllowLan')],
                  ['ipv6', t('ops.flagIpv6')],
                  ['unified-delay', t('ops.flagUnifiedDelay')],
                  ['tcp-concurrent', t('ops.flagTcpConcurrent')],
                ] as const).map(([key, label]) => {
                  const checked = settings.values[key];
                  const fixed = settings.overrides[key] !== undefined;
                  return (
                    <div key={key} className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)]">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)]">{label}</div>
                        <div className="mt-1 text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-2">
                          {fixed && <span className="font-medium text-indigo-500">{t('ops.pinned')}</span>}
                          {t(settings.defaults[key] ? 'ops.defaultOn' : 'ops.defaultOff')}
                          {fixed && (
                            <button
                              type="button"
                              aria-label={`${t('ops.resetFlag')} ${key}`}
                              disabled={busy !== null || readOnly}
                              className="text-indigo-500 hover:underline cursor-pointer disabled:opacity-50"
                              onClick={() => void saveFlags({ [key]: null })}
                            >
                              {t('ops.resetFlag')}
                            </button>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-label={label}
                        aria-checked={checked}
                        disabled={busy !== null || readOnly}
                        onClick={() => void saveFlags({ [key]: !checked })}
                        className={`shrink-0 w-10 h-5.5 rounded-full p-0.5 transition-colors cursor-pointer disabled:opacity-50 ${
                          checked ? 'bg-indigo-500' : 'bg-slate-400/40'
                        }`}
                      >
                        <div className={`w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4.5' : 'translate-x-0'}`} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">{t('ops.flagsHint')}</p>

            {mihomoConfig && (
              <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
                <div>
                  <h4 className="font-display font-bold text-xs flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-500" />
                    <span>{t('ops.liveRuntimeTitle')}</span>
                  </h4>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{t('ops.liveRuntimeSub')}</p>
                </div>

                {mihomoConfig.tun && (
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)]">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      {t('ops.liveTun')}
                      {mihomoConfig.tun.stack && (
                        <span className="ml-2 text-[10px] font-mono-num text-[var(--text-muted)]">
                          {mihomoConfig.tun.stack}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={t('ops.liveTun')}
                      aria-checked={Boolean(mihomoConfig.tun.enable)}
                      disabled={busy !== null || authStatus?.readOnlyProxy}
                      onClick={() =>
                        void runLivePatch('live-tun', {
                          tun: { enable: !mihomoConfig.tun?.enable },
                        })
                      }
                      className={`shrink-0 w-10 h-5.5 rounded-full p-0.5 transition-colors cursor-pointer disabled:opacity-50 ${
                        mihomoConfig.tun.enable ? 'bg-indigo-500' : 'bg-slate-400/40'
                      }`}
                    >
                      <div
                        className={`w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                          mihomoConfig.tun.enable ? 'translate-x-4.5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)]">
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    {t('ops.liveLogLevel')}
                  </span>
                  <select
                    value={(mihomoConfig['log-level'] || 'info').toLowerCase()}
                    disabled={busy !== null || authStatus?.readOnlyProxy}
                    onChange={(e) =>
                      void runLivePatch('live-loglevel', { 'log-level': e.target.value })
                    }
                    className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-strong)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none cursor-pointer disabled:opacity-50"
                  >
                    <option value="debug">debug</option>
                    <option value="info">info</option>
                    <option value="warning">warning</option>
                    <option value="error">error</option>
                    <option value="silent">silent</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Subscription Hub */}
      {tab === 'subscriptions' && (
        <div className="space-y-4">
          <form onSubmit={handleAddSub} className="bento-card p-4 flex flex-wrap items-center gap-2.5">
            <input
              value={newSubName}
              onChange={(e) => setNewSubName(e.target.value)}
              placeholder={t('ops.subNamePh')}
              className="w-48 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs outline-none"
            />
            <input
              value={newSubUrl}
              onChange={(e) => setNewSubUrl(e.target.value)}
              placeholder={t('ops.subUrlPh')}
              className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none"
            />
            <button
              type="submit"
              disabled={!newSubUrl.trim() || busy !== null}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('ops.subAdd')}</span>
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {subs.map((s) => {
              const used = s.userInfo ? s.userInfo.upload + s.userInfo.download : 0;
              const total = s.userInfo?.total || 0;
              const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;

              return (
                <div key={s.id} className="bento-card p-4 space-y-3">
                  {editingSubId === s.id ? (
                    <div className="space-y-2">
                      <input
                        value={editSubName}
                        onChange={(e) => setEditSubName(e.target.value)}
                        placeholder={t('ops.subNamePh')}
                        className="w-full px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs outline-none"
                      />
                      <input
                        value={editSubUrl}
                        onChange={(e) => setEditSubUrl(e.target.value)}
                        placeholder={t('ops.subUrlPh')}
                        className="w-full px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handleSaveEditSub(s.id)}
                          className="px-3 py-1.5 rounded-xl bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          {t('proxies.save')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingSubId(null)}
                          className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] text-xs cursor-pointer"
                        >
                          {t('ops.collapse')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-bold truncate">{s.name}</div>
                        <div className="text-[11px] font-mono-num text-[var(--text-muted)] truncate mt-0.5">
                          {s.maskedUrl}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] mt-1">
                          {t('ops.subLastUpdate', { time: formatRelativeTime(s.lastUpdated, lang) })}
                        </div>
                      </div>
                      {!s.fromEnv && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSubId(s.id);
                              setEditSubName(s.name);
                              setEditSubUrl(s.url);
                            }}
                            title={t('ops.subEdit')}
                            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-indigo-500 hover:bg-indigo-500/10 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              runOp(`del-${s.id}`, async () => {
                                await opsApi.deleteSubscription(s.id);
                                await loadSubscriptions();
                                return t('ops.subRemoved');
                              })
                            }
                            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {total > 0 && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono-num text-[var(--text-secondary)]">
                        <span>
                          {formatBytes(used)} / {formatBytes(total)}
                        </span>
                        <span>{formatExpireDays(s.userInfo?.expire, lang)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {s.lastError && (
                    <div className="text-[11px] text-rose-500 bg-rose-500/10 px-2.5 py-1.5 rounded-lg">
                      {s.lastError}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        runOp(`apply-${s.id}`, async () => {
                          const matchedDigest =
                            subPreview?.valid && subPreview.subId === s.id
                              ? subPreview.digest
                              : undefined;
                          setSubPreview(null);
                          const res = await opsApi.applySubscription({
                            id: s.id,
                            ...(matchedDigest ? { digest: matchedDigest } : {}),
                            reloadMode,
                          });
                          await loadSubscriptions();
                          return saveOnly ? t('ops.savedOnly') : t('ops.subApplied', { bak: res.backupName || 'bak' });
                        })
                      }
                      className="px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {saveOnly
                        ? t('ops.fetchOnly')
                        : subPreview?.valid && subPreview.subId === s.id
                          ? t('ops.subApplyPreviewed')
                          : t('ops.subApply')}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handlePreviewSub(s.id)}
                      className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold cursor-pointer"
                    >
                      {busy === `preview-${s.id}` ? t('ops.subPreviewing') : t('ops.subPreview')}
                    </button>
                  </div>
                </div>
              );
            })}

            {subs.length === 0 && (
              <div className="md:col-span-2 bento-card p-10 text-center text-xs text-[var(--text-muted)]">
                {t('ops.subEmpty')}
              </div>
            )}
          </div>

          {subPreview && (
            <div className="bento-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold">
                  {subPreview.valid ? (
                    <span className="text-emerald-500">
                      {t('ops.subValid', {
                        p: subPreview.stats?.proxies || 0,
                        g: subPreview.stats?.proxyGroups || 0,
                        r: subPreview.stats?.rules || 0,
                      })}
                    </span>
                  ) : (
                    <span className="text-rose-500">
                      {t('ops.subInvalid', { err: subPreview.error || '' })}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSubPreview(null)}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {t('ops.collapse')}
                </button>
              </div>
              {pinned.length > 0 && subPreview.valid && (
                <p className="text-xs text-indigo-500">{t('ops.flagsPreview')} · {pinned.join(', ')}</p>
              )}
              <DiffViewer
                title={t('ops.diffTitle')}
                patch={subPreview.patch}
                added={subPreview.added}
                removed={subPreview.removed}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Kernel Updater */}
      {tab === 'kernel' && (
        <div className="bento-card p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-bold text-base">{t('ops.kernelTitle')}</h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">{t('ops.kernelSub')}</p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                runOp('check-update', async () => {
                  const res = await opsApi.checkUpdate();
                  setReleaseCheck(res);
                  return res.updateAvailable
                    ? t('ops.foundNew', { ver: res.latestVersion })
                    : t('ops.alreadyLatest', { ver: res.currentVersion });
                })
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Sparkles className={`w-3.5 h-3.5 ${busy === 'check-update' ? 'animate-spin' : ''}`} />
              <span>{t('ops.checkLatest')}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('ops.currentKernel')}</div>
              <div className="font-mono-num text-xl font-bold mt-1">
                {processStatus?.version || '--'}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('ops.latestKernel')}</div>
              <div className="font-mono-num text-xl font-bold mt-1 text-indigo-500">
                {releaseCheck?.latestVersion || t('ops.clickCheck')}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('ops.status')}</div>
              <div className="text-sm font-semibold mt-1.5 flex items-center gap-1.5">
                {releaseCheck && processStatus?.version && processStatus.version !== 'unknown' ? (
                  processStatus.version !== releaseCheck.latestVersion ? (
                    <span className="text-amber-500">
                      {t('ops.canUpgrade', { ver: releaseCheck.latestVersion })}
                    </span>
                  ) : (
                    <span className="text-emerald-500 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-4 h-4" /> {t('ops.upToDate')}
                    </span>
                  )
                ) : (
                  <span className="text-[var(--text-muted)]">{t('ops.pendingCheck')}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {confirmAction === 'upgrade' ? (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-500/12 border border-indigo-500/30 text-xs">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={handleStartKernelUpdate}
                  className="px-3 py-1 rounded-lg bg-indigo-500 text-white font-semibold cursor-pointer"
                >
                  {releaseCheck
                    ? t('ops.upgradeTo', { ver: releaseCheck.latestVersion })
                    : t('ops.upgradeCheck')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-2 py-1 text-[var(--text-secondary)] cursor-pointer"
                >
                  {t('ops.collapse')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={
                  busy !== null ||
                  Boolean(
                    releaseCheck &&
                      (!releaseCheck.updateAvailable ||
                        processStatus?.version === releaseCheck.latestVersion),
                  )
                }
                onClick={() => setConfirmAction('upgrade')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                <span>
                  {releaseCheck
                    ? releaseCheck.updateAvailable &&
                      processStatus?.version !== releaseCheck.latestVersion
                      ? t('ops.upgradeTo', { ver: releaseCheck.latestVersion })
                      : t('ops.upgradeAlreadyLatest')
                    : t('ops.upgradeCheck')}
                </span>
              </button>
            )}

            {processStatus?.hasBackupBinary &&
              (confirmAction === 'rollback' ? (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/30 text-xs">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirmAction(null);
                      void runOp('rollback', async () => (await opsApi.rollbackKernel()).message);
                    }}
                    className="px-3 py-1 rounded-lg bg-amber-500 text-white font-semibold cursor-pointer"
                  >
                    {t('ops.rollbackBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="px-2 py-1 text-[var(--text-secondary)] cursor-pointer"
                  >
                    {t('ops.collapse')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setConfirmAction('rollback')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs font-semibold cursor-pointer disabled:opacity-45"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t('ops.rollbackBtn')}</span>
                </button>
              ))}

            {releaseCheck?.releaseUrl && (
              <a
                href={releaseCheck.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:underline ml-auto"
              >
                <span>{t('ops.viewRelease')}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          {updateProgress && (
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--text-primary)]">
                  {updateProgress.message}
                </span>
                <span className="font-mono-num text-indigo-500 font-bold">
                  {updateProgress.percent}%
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-[var(--bg-surface-strong)] overflow-hidden">
                <motion.div
                  initial={false}
                  animate={{ width: `${updateProgress.percent}%` }}
                  transition={{ ease: 'easeOut', duration: 0.25 }}
                  className={`h-full rounded-full ${
                    updateProgress.stage === 'error'
                      ? 'bg-rose-500'
                      : updateProgress.stage === 'done'
                        ? 'bg-emerald-500'
                        : 'bg-gradient-to-r from-indigo-500 to-cyan-400'
                  }`}
                />
              </div>
              {updateProgress.bytesDownloaded !== undefined && (
                <div className="text-[11px] font-mono-num text-[var(--text-muted)]">
                  {t('ops.downloaded', { done: formatBytes(updateProgress.bytesDownloaded) })}
                  {updateProgress.bytesTotal ? ` / ${formatBytes(updateProgress.bytesTotal)}` : ''}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: YAML Editor & Backups */}
      {tab === 'editor' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <div className="xl:col-span-2 bento-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display font-bold text-sm">{t('ops.editorTitle')}</h3>
                <p className="text-[11px] text-[var(--text-muted)] font-mono-num">
                  {t('ops.editorMeta', {
                    size: formatBytes(configMeta?.size),
                    time: formatRelativeTime(configMeta?.mtime, lang),
                  })}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const d = await opsApi.diffConfig(configText);
                      setEditorDiff({
                        patch: d.patch,
                        added: d.addedLines,
                        removed: d.removedLines,
                      });
                    } catch (err) {
                      pushToast({ kind: 'error', title: t('ops.opFailed'), detail: String(err) });
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold cursor-pointer"
                >
                  {t('ops.btnDiff')}
                </button>
                <button
                  type="button"
                  disabled={editorLocked || !configMeta}
                  onClick={() =>
                    runOp('save-cfg', async () => {
                      if (!configMeta) throw new Error(t('ops.refresh'));
                      const res = await opsApi.saveConfig(configText, configMeta.digest, reloadMode);
                      await loadConfigAndBackups();
                      if (res.syncedFlags && res.syncedFlags.length > 0) {
                        return t('ops.savedReloadSynced', { flags: res.syncedFlags.join(', ') });
                      }
                      return saveOnly
                        ? t('ops.savedOnly')
                        : t('ops.savedReload', { bak: res.backupName || 'bak' });
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{t(saveOnly ? 'ops.saveOnly' : 'ops.btnSaveReload')}</span>
                </button>
              </div>
            </div>

            <div inert={editorLocked || !configMeta} aria-busy={editorLocked}>
              <YamlEditor value={configText} onChange={setConfigText} dark={resolvedTheme === 'dark'} />
            </div>

            {editorDiff && (
              <DiffViewer
                title={t('ops.diffTitle')}
                patch={editorDiff.patch}
                added={editorDiff.added}
                removed={editorDiff.removed}
              />
            )}
          </div>

          <div className="bento-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm flex items-center gap-1.5">
                <History className="w-4 h-4 text-indigo-500" />
                <span>{t('ops.backupsTitle', { n: backups.length })}</span>
              </h3>
              <button
                type="button"
                disabled={editorLocked}
                onClick={() => {
                  if (!dirty || window.confirm(t('ops.discardDraft'))) void loadConfigAndBackups();
                }}
                className="text-xs text-[var(--text-muted)] hover:text-indigo-500 cursor-pointer"
              >
                {t('ops.refresh')}
              </button>
            </div>

            <p className="text-xs text-[var(--text-muted)]">
              {t(dirty ? 'ops.draftPending' : 'ops.previewBackup')}
            </p>
            <div className="space-y-2 max-h-[460px] overflow-y-auto">
              {backups.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                  {t('ops.backupsEmpty')}
                </div>
              ) : (
                backups.map((bk) => (
                  <div
                    key={bk.name}
                    className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2"
                  >
                    <div className="text-xs font-mono-num font-semibold truncate" title={bk.name}>
                      {bk.name}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] flex justify-between">
                      <span>{formatBytes(bk.size)}</span>
                      <span>{formatRelativeTime(bk.mtime, lang)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={editorLocked}
                        onClick={async () => {
                          setBusy('preview-backup');
                          setEditorDiff(null);
                          try {
                            const d = await opsApi.backupDiff(bk.name);
                            setEditorDiff({
                              backup: { name: bk.name, digest: d.digest },
                              patch: d.patch, added: d.addedLines, removed: d.removedLines,
                            });
                          } catch (err) {
                            pushToast({ kind: 'error', title: t('ops.opFailed'), detail: String(err) });
                          } finally {
                            setBusy(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-strong)] text-[11px] font-medium cursor-pointer"
                      >
                        Diff
                      </button>
                      <button
                        type="button"
                        disabled={editorLocked || dirty || editorDiff?.backup?.name !== bk.name}
                        onClick={() =>
                          runOp(`restore-${bk.name}`, async () => {
                            if (editorDiff?.backup?.name !== bk.name) throw new Error(t('ops.previewBackup'));
                            setEditorDiff(null);
                            const res = await opsApi.restoreBackup(bk.name, editorDiff.backup.digest, reloadMode);
                            await loadConfigAndBackups();
                            return saveOnly ? t('ops.savedOnly') : t('ops.restored', { name: res.restored });
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {t(saveOnly ? 'ops.restoreOnly' : 'ops.restoreBtn')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
