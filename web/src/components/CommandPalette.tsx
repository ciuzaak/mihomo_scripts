import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  Compass,
  Globe,
  Layers,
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
import { extractNodeFlag, getLatestDelay } from '../lib/format';
import { toggleThemeWithRipple } from '../lib/theme';
import { useAppStore } from '../store/useAppStore';
import type { NavView } from '../types/mihomo';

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
    theme,
    setTheme,
    proxies,
    setProxies,
    setProxyMode,
    pushToast,
  } = useAppStore();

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
    const nav = (id: NavView, label: string, icon: React.ReactNode): ActionItem => ({
      id: `nav-${id}`,
      group: '页面导航',
      label: `前往「${label}」`,
      icon,
      run: () => {
        setView(id);
        setCommandPaletteOpen(false);
      },
    });

    const list: ActionItem[] = [
      nav('overview', '态势总览', <Activity className="w-4 h-4" />),
      nav('proxies', '节点与代理组', <Layers className="w-4 h-4" />),
      nav('connections', '连接实时监控', <Network className="w-4 h-4" />),
      nav('rules', '分流规则与路由实验室', <Compass className="w-4 h-4" />),
      nav('logs', '双源实时日志', <ScrollText className="w-4 h-4" />),
      nav('ops', '服务端运维中心', <ServerCog className="w-4 h-4" />),
      {
        id: 'mode-rule',
        group: '快捷控制',
        label: '切换为规则模式 (Rule)',
        icon: <Compass className="w-4 h-4 text-indigo-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'rule' });
            setProxyMode('rule');
            pushToast({ kind: 'success', title: '已切换为规则模式' });
          } catch (err) {
            pushToast({ kind: 'warning', title: '切换失败', detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'mode-global',
        group: '快捷控制',
        label: '切换为全局模式 (Global)',
        icon: <Globe className="w-4 h-4 text-amber-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'global' });
            setProxyMode('global');
            pushToast({ kind: 'success', title: '已切换为全局模式' });
          } catch (err) {
            pushToast({ kind: 'warning', title: '切换失败', detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'mode-direct',
        group: '快捷控制',
        label: '切换为直连模式 (Direct)',
        icon: <Zap className="w-4 h-4 text-emerald-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            await mihomoApi.patchConfigs({ mode: 'direct' });
            setProxyMode('direct');
            pushToast({ kind: 'success', title: '已切换为直连模式' });
          } catch (err) {
            pushToast({ kind: 'warning', title: '切换失败', detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'ops-reload',
        group: '快捷控制',
        label: '无中断热重载 config.yaml',
        icon: <RefreshCw className="w-4 h-4 text-cyan-500" />,
        run: async () => {
          setCommandPaletteOpen(false);
          try {
            const res = await opsApi.reload();
            pushToast({ kind: 'success', title: res.message });
          } catch (err) {
            pushToast({ kind: 'error', title: '热重载失败', detail: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      {
        id: 'toggle-theme',
        group: '界面外观',
        label: theme === 'dark' ? '切换为瓷白浅色主题' : '切换为曜黑深色主题',
        icon: theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-indigo-500" />,
        run: () => {
          const next = theme === 'dark' ? 'light' : 'dark';
          setTheme(next);
          toggleThemeWithRipple(next);
          setCommandPaletteOpen(false);
        },
      },
    ];

    // Add quick switch for selector groups & their nodes when typing
    const selectors = Object.values(proxies).filter((p) => p.type === 'Selector' && Array.isArray(p.all));
    const primaryGroup = selectors[0];
    if (primaryGroup?.all) {
      for (const nodeName of primaryGroup.all.slice(0, 60)) {
        const node = proxies[nodeName];
        const delay = getLatestDelay(node?.history);
        list.push({
          id: `node-${primaryGroup.name}-${nodeName}`,
          group: `切换「${primaryGroup.name}」节点`,
          label: `${extractNodeFlag(nodeName)} ${nodeName}`,
          hint: delay ? `${delay} ms` : node?.type || '',
          icon: <Layers className="w-3.5 h-3.5 opacity-70" />,
          run: async () => {
            setCommandPaletteOpen(false);
            try {
              await mihomoApi.selectProxy(primaryGroup.name, nodeName);
              const refreshed = await mihomoApi.proxies();
              setProxies(refreshed.proxies);
              pushToast({ kind: 'success', title: `已切换「${primaryGroup.name}」→ ${nodeName}` });
            } catch (err) {
              pushToast({ kind: 'warning', title: '切换节点失败', detail: err instanceof Error ? err.message : String(err) });
            }
          },
        });
      }
    }

    return list;
  }, [proxies, pushToast, setCommandPaletteOpen, setProxies, setProxyMode, setTheme, setView, theme]);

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
                placeholder="搜索页面、节点名称或快捷运维指令..."
                className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] font-mono-num text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>

            <div className="max-h-[360px] overflow-y-auto p-2 space-y-1">
              {filtered.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                  未找到匹配的指令或节点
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
