import React, { useEffect, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, basicSetup } from 'codemirror';
import { yaml } from '@codemirror/lang-yaml';
import { oneDark } from '@codemirror/theme-one-dark';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  FileCode2,
  FolderSync,
  History,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { HoldToConfirm } from '../components/HoldToConfirm';
import { mihomoApi, opsApi } from '../lib/api';
import { formatBytes, formatDuration, formatExpireDays, formatRelativeTime } from '../lib/format';
import { useAppStore } from '../store/useAppStore';
import type {
  ConfigBackup,
  OpsSubscription,
  ReleaseCheck,
  UpdateProgressEvent,
} from '../types/mihomo';

type OpsTab = 'service' | 'subscriptions' | 'kernel' | 'editor';

const DiffViewer: React.FC<{ patch: string; added: number; removed: number }> = ({
  patch,
  added,
  removed,
}) => (
  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-strong)] overflow-hidden">
    <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] font-mono-num">
      <span className="font-semibold text-[var(--text-primary)]">配置 Diff 预览</span>
      <div className="flex items-center gap-2">
        <span className="text-emerald-500">+{added}</span>
        <span className="text-rose-500">-{removed}</span>
      </div>
    </div>
    <pre className="p-3 max-h-[300px] overflow-auto text-[11px] font-mono-num leading-relaxed">
      {patch.split('\n').map((line, i) => {
        const cls = line.startsWith('+') && !line.startsWith('+++')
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

  // Sync external loads without breaking cursor while typing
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

export const ServerOpsView: React.FC = () => {
  const {
    processStatus,
    setProcessStatus,
    mihomoConfig,
    setMihomoConfig,
    theme,
    pushToast,
  } = useAppStore();

  const [tab, setTab] = useState<OpsTab>('service');
  const [busy, setBusy] = useState<string | null>(null);

  // Subscriptions state
  const [subs, setSubs] = useState<OpsSubscription[]>([]);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [subPreview, setSubPreview] = useState<{
    subId: string;
    patch: string;
    added: number;
    removed: number;
    valid: boolean;
    error?: string;
    stats?: { proxies: number; proxyGroups: number; rules: number };
  } | null>(null);

  // Kernel Updater state
  const [releaseCheck, setReleaseCheck] = useState<ReleaseCheck | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);

  // Editor & Backups state
  const [configText, setConfigText] = useState('');
  const [configMeta, setConfigMeta] = useState<{ size: number; mtime: string | null } | null>(null);
  const [editorDiff, setEditorDiff] = useState<{ patch: string; added: number; removed: number } | null>(null);
  const [backups, setBackups] = useState<ConfigBackup[]>([]);

  const refreshStatus = async () => {
    try {
      const s = await opsApi.status();
      setProcessStatus(s);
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
    try {
      const [cfg, bks] = await Promise.all([opsApi.getConfig(), opsApi.backups()]);
      setConfigText(cfg.content);
      setConfigMeta({ size: cfg.size, mtime: cfg.mtime });
      setBackups(bks.backups);
      setEditorDiff(null);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  useEffect(() => {
    if (tab === 'subscriptions') void loadSubscriptions();
    if (tab === 'editor') void loadConfigAndBackups();
  }, [tab]);

  const runOp = async (key: string, fn: () => Promise<string>) => {
    if (busy) return;
    setBusy(key);
    try {
      const msg = await fn();
      pushToast({ kind: 'success', title: msg });
      await refreshStatus();
    } catch (err) {
      pushToast({
        kind: 'error',
        title: '操作失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const toggleRuntimeFlag = async (key: 'allow-lan' | 'ipv6' | 'unified-delay' | 'tcp-concurrent', value: boolean) => {
    try {
      await mihomoApi.patchConfigs({ [key]: value });
      const fresh = await mihomoApi.configs();
      setMihomoConfig(fresh);
      pushToast({ kind: 'success', title: `已更新 ${key} = ${value}` });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: '无法修改内核运行时参数',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAddSub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubUrl.trim()) return;
    await runOp('add-sub', async () => {
      await opsApi.addSubscription(newSubName.trim() || '自定义订阅', newSubUrl.trim());
      setNewSubName('');
      setNewSubUrl('');
      await loadSubscriptions();
      return '订阅源已添加';
    });
  };

  const handlePreviewSub = async (subId: string) => {
    setBusy(`preview-${subId}`);
    try {
      const res = await opsApi.previewSubscription({ id: subId });
      setSubPreview({
        subId,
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
        title: '预览订阅失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleStartKernelUpdate = () => {
    setUpdateProgress({ stage: 'checking', percent: 3, message: '正在连接更新流...' });
    opsApi.streamKernelUpdate((ev) => {
      setUpdateProgress(ev);
      if (ev.stage === 'done') {
        pushToast({ kind: 'success', title: '内核更新完成', detail: ev.message });
        void refreshStatus();
      } else if (ev.stage === 'error') {
        pushToast({ kind: 'error', title: '内核更新失败', detail: ev.message });
      }
    }, releaseCheck?.latestVersion);
  };

  return (
    <div className="space-y-5">
      {/* Safety Mode Banner */}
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
                {processStatus.opsMode === 'sandbox'
                  ? '当前运行于安全沙箱模式 (OPS_MODE=sandbox)'
                  : '当前运行于生产运维模式 (OPS_MODE=production)'}
              </span>
              <span className="text-[var(--text-secondary)] ml-2 font-mono-num">
                目标目录: {processStatus.mihomoDir}
              </span>
            </div>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            {processStatus.opsMode === 'sandbox'
              ? '所有启停/更新/配置编辑仅影响沙箱目录，宿主真实 Mihomo 零风险'
              : '精准 PID 进程管理 · 自动快照备份'}
          </span>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="inline-flex flex-wrap p-1 rounded-2xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] gap-1">
        {(
          [
            ['service', '进程与运行参数', <Power className="w-3.5 h-3.5" />],
            ['subscriptions', '订阅中心', <FolderSync className="w-3.5 h-3.5" />],
            ['kernel', '内核版本升级', <CloudDownload className="w-3.5 h-3.5" />],
            ['editor', '配置编辑与备份', <FileCode2 className="w-3.5 h-3.5" />],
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

      {/* TAB 1: Service Lifecycle & Runtime Config */}
      {tab === 'service' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bento-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-sm">Mihomo 进程控制</h3>
                <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                  升级自 run_mhm.sh · 精准路径匹配 PID
                </p>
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
                {processStatus?.running ? `运行中 (PID ${processStatus.pid})` : '未运行'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">目录内核版本</div>
                <div className="font-mono-num font-bold mt-0.5">{processStatus?.version || '--'}</div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">进程运行时长</div>
                <div className="font-mono-num font-bold mt-0.5">
                  {formatDuration(processStatus?.uptimeSec)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">RSS 内存</div>
                <div className="font-mono-num font-bold mt-0.5">
                  {formatBytes(processStatus?.rssBytes)}
                </div>
              </div>
            </div>

            {/* Cache status chips */}
            {processStatus && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="text-[var(--text-muted)]">磁盘缓存文件：</span>
                {(
                  [
                    ['rule_provider', processStatus.cacheFiles.ruleProvider],
                    ['ASN.mmdb', processStatus.cacheFiles.asnMmdb],
                    ['geoip.metadb', processStatus.cacheFiles.geoipMetadb],
                  ] as const
                ).map(([name, exists]) => (
                  <span
                    key={name}
                    className={`px-2 py-0.5 rounded-md font-mono-num ${
                      exists
                        ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] line-through'
                    }`}
                  >
                    {name}
                  </span>
                ))}
              </div>
            )}

            {/* Action buttons with tactile HoldToConfirm for risky ops */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              {!processStatus?.running && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => runOp('start', async () => (await opsApi.start()).message)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>启动 Mihomo</span>
                </button>
              )}

              <button
                type="button"
                disabled={busy !== null}
                onClick={() => runOp('reload', async () => (await opsApi.reload()).message)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy === 'reload' ? 'animate-spin' : ''}`} />
                <span>热重载配置</span>
              </button>

              <HoldToConfirm
                label="长按重启"
                holdingLabel="蓄力重启进程..."
                variant="warning"
                loading={busy === 'restart'}
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onConfirm={() => runOp('restart', async () => (await opsApi.restart(false)).message)}
              />

              <HoldToConfirm
                label="清缓存并重启 (-f)"
                holdingLabel="蓄力清除缓存并重启..."
                variant="warning"
                loading={busy === 'restart-flush'}
                icon={<Trash2 className="w-3.5 h-3.5" />}
                onConfirm={() =>
                  runOp('restart-flush', async () => (await opsApi.restart(true)).message)
                }
              />

              {processStatus?.running && (
                <HoldToConfirm
                  label="长按停止"
                  holdingLabel="蓄力停止进程..."
                  variant="danger"
                  loading={busy === 'stop'}
                  icon={<Power className="w-3.5 h-3.5" />}
                  onConfirm={() => runOp('stop', async () => (await opsApi.stop()).message)}
                />
              )}
            </div>
          </div>

          {/* Mihomo Live Runtime Toggles */}
          <div className="bento-card p-5 space-y-4">
            <div>
              <h3 className="font-display font-bold text-sm">内核运行时参数热调</h3>
              <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                通过 PATCH /configs 实时生效，无需重启内核
              </p>
            </div>

            <div className="space-y-2.5">
              {(
                [
                  ['allow-lan', '允许局域网连接 (allow-lan)', Boolean(mihomoConfig?.['allow-lan'])],
                  ['ipv6', '启用 IPv6 路由 (ipv6)', Boolean(mihomoConfig?.ipv6)],
                  ['unified-delay', '统一延迟测速 (unified-delay)', Boolean(mihomoConfig?.['unified-delay'])],
                  ['tcp-concurrent', 'TCP 并发连接 (tcp-concurrent)', Boolean(mihomoConfig?.['tcp-concurrent'])],
                ] as const
              ).map(([key, label, checked]) => (
                <div
                  key={key}
                  className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[var(--bg-subtle)]"
                >
                  <span className="text-xs font-medium text-[var(--text-primary)]">{label}</span>
                  <button
                    type="button"
                    onClick={() => void toggleRuntimeFlag(key, !checked)}
                    className={`w-10 h-5.5 rounded-full p-0.5 transition-colors cursor-pointer ${
                      checked ? 'bg-indigo-500' : 'bg-slate-400/40'
                    }`}
                  >
                    <div
                      className={`w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                        checked ? 'translate-x-4.5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              ))}
            </div>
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
              placeholder="订阅名称（如：主力机场）"
              className="w-44 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs outline-none"
            />
            <input
              value={newSubUrl}
              onChange={(e) => setNewSubUrl(e.target.value)}
              placeholder="订阅链接 https://..."
              className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono-num outline-none"
            />
            <button
              type="submit"
              disabled={!newSubUrl.trim() || busy !== null}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>添加订阅源</span>
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {subs.map((s) => {
              const used = s.userInfo ? s.userInfo.upload + s.userInfo.download : 0;
              const total = s.userInfo?.total || 0;
              const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;

              return (
                <div key={s.id} className="bento-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold truncate">{s.name}</div>
                      <div className="text-[11px] font-mono-num text-[var(--text-muted)] truncate mt-0.5">
                        {s.maskedUrl}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] mt-1">
                        上次更新：{formatRelativeTime(s.lastUpdated)}
                      </div>
                    </div>
                    {!s.fromEnv && (
                      <button
                        type="button"
                        onClick={() =>
                          runOp(`del-${s.id}`, async () => {
                            await opsApi.deleteSubscription(s.id);
                            await loadSubscriptions();
                            return '已移除订阅源';
                          })
                        }
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {total > 0 && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono-num text-[var(--text-secondary)]">
                        <span>
                          {formatBytes(used)} / {formatBytes(total)}
                        </span>
                        <span>{formatExpireDays(s.userInfo?.expire)}</span>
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
                      onClick={() => void handlePreviewSub(s.id)}
                      className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold cursor-pointer"
                    >
                      {busy === `preview-${s.id}` ? '拉取对比中...' : '预览 Diff'}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        runOp(`apply-${s.id}`, async () => {
                          const res = await opsApi.applySubscription({ id: s.id, reloadMode: 'hot' });
                          await loadSubscriptions();
                          return `订阅已应用并自动备份 (${res.backupName || 'bak'})`;
                        })
                      }
                      className="px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      拉取并热重载
                    </button>
                  </div>
                </div>
              );
            })}

            {subs.length === 0 && (
              <div className="md:col-span-2 bento-card p-10 text-center text-xs text-[var(--text-muted)]">
                暂无订阅源。可在此添加订阅链接，或在启动时通过环境变量 <code className="font-mono-num">MIHOMO_LINK</code> 自动导入。
              </div>
            )}
          </div>

          {subPreview && (
            <div className="bento-card p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold">
                  {subPreview.valid ? (
                    <span className="text-emerald-500">
                      YAML 校验通过 · {subPreview.stats?.proxies || 0} 节点 · {subPreview.stats?.proxyGroups || 0} 分组 · {subPreview.stats?.rules || 0} 规则
                    </span>
                  ) : (
                    <span className="text-rose-500">校验失败: {subPreview.error}</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSubPreview(null)}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  收起
                </button>
              </div>
              <DiffViewer patch={subPreview.patch} added={subPreview.added} removed={subPreview.removed} />
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Kernel Updater */}
      {tab === 'kernel' && (
        <div className="bento-card p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-bold text-base">Mihomo 内核版本管理</h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                升级自 update_mhm.sh · 通过 GitHub Release 重定向零限流检测 · 支持一键回退旧版
              </p>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                runOp('check-update', async () => {
                  const res = await opsApi.checkUpdate();
                  setReleaseCheck(res);
                  return res.updateAvailable
                    ? `发现新版本 ${res.latestVersion}`
                    : `当前已是最新稳定版 (${res.currentVersion})`;
                })
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Sparkles className={`w-3.5 h-3.5 ${busy === 'check-update' ? 'animate-spin' : ''}`} />
              <span>检查最新版本</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">当前目录内核</div>
              <div className="font-mono-num text-xl font-bold mt-1">
                {processStatus?.version || '--'}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">GitHub 最新稳定版</div>
              <div className="font-mono-num text-xl font-bold mt-1 text-indigo-500">
                {releaseCheck?.latestVersion || '点击右侧检测'}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)]">
              <div className="text-[11px] text-[var(--text-muted)]">状态</div>
              <div className="text-sm font-semibold mt-1.5 flex items-center gap-1.5">
                {releaseCheck ? (
                  releaseCheck.updateAvailable ? (
                    <span className="text-amber-500">可升级至 {releaseCheck.latestVersion}</span>
                  ) : (
                    <span className="text-emerald-500 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-4 h-4" /> 已是最新
                    </span>
                  )
                ) : (
                  <span className="text-[var(--text-muted)]">待检测</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <HoldToConfirm
              label={
                releaseCheck
                  ? `长按升级至 ${releaseCheck.latestVersion}`
                  : '长按检查并升级内核'
              }
              holdingLabel="蓄力触发流式更新..."
              variant="primary"
              icon={<CloudDownload className="w-3.5 h-3.5" />}
              onConfirm={handleStartKernelUpdate}
            />

            {processStatus?.hasBackupBinary && (
              <HoldToConfirm
                label="长按回退上一版本 (mihomo.bak)"
                holdingLabel="蓄力回退旧内核..."
                variant="warning"
                loading={busy === 'rollback'}
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onConfirm={() =>
                  runOp('rollback', async () => (await opsApi.rollbackKernel()).message)
                }
              />
            )}

            {releaseCheck?.releaseUrl && (
              <a
                href={releaseCheck.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:underline ml-auto"
              >
                <span>查看 GitHub Release 说明</span>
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
                  已下载 {formatBytes(updateProgress.bytesDownloaded)}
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
                <h3 className="font-display font-bold text-sm">config.yaml 在线编辑器</h3>
                <p className="text-[11px] text-[var(--text-muted)] font-mono-num">
                  大小 {formatBytes(configMeta?.size)} · 修改于 {formatRelativeTime(configMeta?.mtime)}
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
                      pushToast({ kind: 'error', title: 'Diff 失败', detail: String(err) });
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/12 text-xs font-semibold cursor-pointer"
                >
                  对比改动
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    runOp('save-cfg', async () => {
                      const res = await opsApi.saveConfig(configText, 'hot');
                      await loadConfigAndBackups();
                      return `配置已保存并热重载（已备份 ${res.backupName || 'bak'}）`;
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>保存并热重载</span>
                </button>
              </div>
            </div>

            <YamlEditor value={configText} onChange={setConfigText} dark={theme === 'dark'} />

            {editorDiff && (
              <DiffViewer
                patch={editorDiff.patch}
                added={editorDiff.added}
                removed={editorDiff.removed}
              />
            )}
          </div>

          {/* Backups History Panel */}
          <div className="bento-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-sm flex items-center gap-1.5">
                <History className="w-4 h-4 text-indigo-500" />
                <span>配置快照 ({backups.length})</span>
              </h3>
              <button
                type="button"
                onClick={() => void loadConfigAndBackups()}
                className="text-xs text-[var(--text-muted)] hover:text-indigo-500 cursor-pointer"
              >
                刷新
              </button>
            </div>

            <div className="space-y-2 max-h-[460px] overflow-y-auto">
              {backups.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                  每次保存或更新订阅时会自动生成配置快照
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
                      <span>{formatRelativeTime(bk.mtime)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const d = await opsApi.backupDiff(bk.name);
                          setEditorDiff({
                            patch: d.patch,
                            added: d.addedLines,
                            removed: d.removedLines,
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-strong)] text-[11px] font-medium cursor-pointer"
                      >
                        Diff
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runOp(`restore-${bk.name}`, async () => {
                            const res = await opsApi.restoreBackup(bk.name, 'hot');
                            await loadConfigAndBackups();
                            return `已恢复快照 ${res.restored}`;
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-semibold cursor-pointer"
                      >
                        一键恢复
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
