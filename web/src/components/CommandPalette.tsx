import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  Compass,
  Globe,
  Languages,
  Layers,
  Monitor,
  Moon,
  Network,
  RefreshCw,
  ScrollText,
  Search,
  ServerCog,
  Sun,
  Zap,
} from 'lucide-react';
import { mihomoApi, opsApi } from '../lib/api';
import { getLatestDelay, stripLeadingEmoji } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { setThemeWithRipple } from '../lib/theme';
import { refreshDashboard, useAppStore } from '../store/useAppStore';
import type { NavView } from '../types/mihomo';
import { ProxyAvatar } from './ProxyAvatar';

interface ActionItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    setView,
    setThemePreference,
    proxies,
    setProxies,
    setProxyMode,
    pushToast,
  } = useAppStore();
  const { lang, setLang, t } = useI18n();

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      } else if (e.key === 'Escape' && commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [commandPaletteOpen]);

  const actions = useMemo<ActionItem[]>(() => {
    const nav = (id: NavView, name: string, icon: React.ReactNode): ActionItem => ({
      id: `nav-${id}`,
      group: t('cmd.group.nav'),
      label: t('cmd.goto', { name }),
      icon,
      run: () => {
        setView(id);
        setCommandPaletteOpen(false);
      },
    });

    const list: ActionItem[] = [
      nav('overview', t('view.overview.title'), <Activity className="w-4 h-4" />),
      nav('proxies', t('view.proxies.title'), <Layers className="w-4 h-4" />),
      nav('connections', t('view.connections.title'), <Network className="w-4 h-4" />),
      nav('rules', t('view.rules.title'), <Compass className="w-4 h-4" />),
      nav('logs', t('view.logs.title'), <ScrollText className="w-4 h-4" />),
      nav('ops', t('view.ops.title'), <ServerCog className="w-4 h-4" />),
      {
        id: 'mode-rule',
        group: t('cmd.group.control'),
        label: t('cmd.mode.rule'),
        icon: <Compass className="w-4 h-4 text-indigo-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'rule' });
            setProxyMode('rule');
            pushToast({ kind: 'success', title: t('mode.switched', { mode: t('mode.rule') }) });
          } catch (err) {
            pushToast({ kind: 'warning', title: t('mode.failed'), detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'mode-global',
        group: t('cmd.group.control'),
        label: t('cmd.mode.global'),
        icon: <Globe className="w-4 h-4 text-amber-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'global' });
            setProxyMode('global');
            pushToast({ kind: 'success', title: t('mode.switched', { mode: t('mode.global') }) });
          } catch (err) {
            pushToast({ kind: 'warning', title: t('mode.failed'), detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'mode-direct',
        group: t('cmd.group.control'),
        label: t('cmd.mode.direct'),
        icon: <Zap className="w-4 h-4 text-emerald-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'direct' });
            setProxyMode('direct');
            pushToast({ kind: 'success', title: t('mode.switched', { mode: t('mode.direct') }) });
          } catch (err) {
            pushToast({ kind: 'warning', title: t('mode.failed'), detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'ops-reload',
        group: t('cmd.group.control'),
        label: t('cmd.reload'),
        icon: <RefreshCw className="w-4 h-4 text-cyan-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            const res = await opsApi.reload();
            await refreshDashboard();
            pushToast({ kind: 'success', title: res.message });
          } catch (err) {
            pushToast({ kind: 'error', title: t('ops.opFailed'), detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'theme-light',
        group: t('cmd.group.appearance'),
        label: t('cmd.theme.light'),
        icon: <Sun className="w-4 h-4 text-amber-400" />,
        run: () => {
          const resolved = setThemeWithRipple('light');
          setThemePreference('light', resolved);
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'theme-dark',
        group: t('cmd.group.appearance'),
        label: t('cmd.theme.dark'),
        icon: <Moon className="w-4 h-4 text-indigo-400" />,
        run: () => {
          const resolved = setThemeWithRipple('dark');
          setThemePreference('dark', resolved);
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'theme-system',
        group: t('cmd.group.appearance'),
        label: t('cmd.theme.system'),
        icon: <Monitor className="w-4 h-4 text-cyan-500" />,
        run: () => {
          const resolved = setThemeWithRipple('system');
          setThemePreference('system', resolved);
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'lang-toggle',
        group: t('cmd.group.appearance'),
        label: t('cmd.lang.toggle'),
        icon: <Languages className="w-4 h-4 text-violet-500" />,
        run: () => {
          setLang(lang === 'zh' ? 'en' : 'zh');
          setCommandPaletteOpen(false);
        },
      },
    ];

    const selectors = Object.values(proxies).filter(
      (p) => p.type === 'Selector' && Array.isArray(p.all) && p.name !== 'GLOBAL',
    );
    const primaryGroup = proxies['Proxy'] || selectors[0];
    if (primaryGroup?.all) {
      for (const nodeName of primaryGroup.all.slice(0, 60)) {
        const node = proxies[nodeName];
        const delay = getLatestDelay(node?.history);
        list.push({
          id: `node-${primaryGroup.name}-${nodeName}`,
          group: t('cmd.group.node', { group: primaryGroup.name }),
          label: stripLeadingEmoji(nodeName),
          hint: delay ? `${delay} ms` : node?.type || '',
          icon: <ProxyAvatar name={nodeName} icon={node?.icon} size="xs" />,
          run: async () => {
            setCommandPaletteOpen(false);
            try {
              await mihomoApi.selectProxy(primaryGroup.name, nodeName);
              const refreshed = await mihomoApi.proxies();
              setProxies(refreshed.proxies);
              pushToast({
                kind: 'success',
                title: t('proxies.switched', { group: primaryGroup.name, node: nodeName }),
              });
            } catch (err) {
              pushToast({
                kind: 'warning',
                title: t('proxies.switchFailed'),
                detail: err instanceof Error ? err.message : String(err),
              });
            }
          },
        });
      }
    }

    return list;
  }, [proxies, lang, pushToast, setCommandPaletteOpen, setLang, setProxies, setProxyMode, setThemePreference, setView]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions.slice(0, 14);
    return actions
      .filter((a) => a.label.toLowerCase().includes(q) || a.group.toLowerCase().includes(q))
      .slice(0, 20);
  }, [actions, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && filtered[selectedIdx]) {
      e.preventDefault();
      void filtered[selectedIdx].run();
    }
  };

  return (
    <AnimatePresence>
      {commandPaletteOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setCommandPaletteOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-sm flex items-start justify-center pt-[14vh] px-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: -12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bento-card-strong overflow-hidden shadow-2xl"
          >
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border-subtle)]">
              <Search className="w-4 h-4 text-[var(--text-muted)]" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('cmd.placeholder')}
                className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-mono-num text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>

            <div className="max-h-[360px] overflow-y-auto p-2 space-y-1">
              {filtered.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                  {t('cmd.empty')}
                </div>
              ) : (
                filtered.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => void item.run()}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left text-sm transition-colors cursor-pointer ${
                      idx === selectedIdx
                        ? 'bg-indigo-500/14 text-indigo-600 dark:text-indigo-300'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0">{item.icon}</span>
                      <div className="min-w-0">
                        <div className="truncate font-medium">{item.label}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">{item.group}</div>
                      </div>
                    </div>
                    {item.hint && (
                      <span className="text-[11px] font-mono-num text-[var(--text-muted)] ml-2 shrink-0">
                        {item.hint}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
