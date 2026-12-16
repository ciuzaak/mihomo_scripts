import React from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Command,
  Compass,
  Layers,
  Moon,
  Network,
  ScrollText,
  ServerCog,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { toggleThemeWithRipple } from '../lib/theme';
import type { NavView } from '../types/mihomo';

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: React.ReactNode }> = [
  { id: 'overview', label: '总览', icon: <Activity className="w-4 h-4" /> },
  { id: 'proxies', label: '节点', icon: <Layers className="w-4 h-4" /> },
  { id: 'connections', label: '连接', icon: <Network className="w-4 h-4" /> },
  { id: 'rules', label: '规则', icon: <Compass className="w-4 h-4" /> },
  { id: 'logs', label: '日志', icon: <ScrollText className="w-4 h-4" /> },
  { id: 'ops', label: '运维', icon: <ServerCog className="w-4 h-4" /> },
];

export const FloatingDock: React.FC = () => {
  const {
    view,
    setView,
    theme,
    setTheme,
    setCommandPaletteOpen,
    authStatus,
    activeConnCount,
    mihomoVersion,
  } = useAppStore();

  const handleToggleTheme = (e: React.MouseEvent) => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    toggleThemeWithRipple(next, { clientX: e.clientX, clientY: e.clientY });
  };

  return (
    <>
      {/* Desktop Floating Left Rail */}
      <aside className="hidden lg:flex fixed left-5 top-5 bottom-5 z-30 w-[212px] flex-col justify-between bento-card p-3.5">
        <div className="space-y-5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 px-1.5 pt-1">
            <div className="relative w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-cyan-500 flex items-center justify-center text-white font-display font-bold shadow-lg shadow-indigo-500/25">
              M
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[var(--bg-surface-strong)]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-sm tracking-tight text-[var(--text-primary)] truncate">
                Mihomo Studio
              </div>
              <div className="text-[11px] font-mono-num text-[var(--text-muted)] truncate">
                {mihomoVersion?.version || 'Connecting...'}
              </div>
            </div>
          </div>

          {/* Quick Command Trigger */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-subtle)] hover:bg-indigo-500/10 border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Command className="w-3.5 h-3.5" />
              <span>快捷指令</span>
            </span>
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-strong)] border border-[var(--border-subtle)] text-[10px] font-mono-num">
              ⌘K
            </kbd>
          </button>

          {/* Navigation Items */}
          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`relative w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                    active
                      ? 'text-indigo-600 dark:text-indigo-300'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="dock-active-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-indigo-500/12 dark:bg-indigo-500/18 border border-indigo-500/20"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-2.5">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'connections' && activeConnCount > 0 && (
                    <span className="relative z-10 px-1.5 py-0.5 rounded-md text-[10px] font-mono-num bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                      {activeConnCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Footer Mode & Theme */}
        <div className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
          {authStatus && (
            <div
              className={`flex items-center gap-2 px-2.5 py-2 rounded-xl text-[11px] font-medium border ${
                authStatus.opsMode === 'sandbox'
                  ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20'
                  : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
              }`}
              title={`目录: ${authStatus.mihomoDir}`}
            >
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <div className="min-w-0 leading-tight">
                <div className="truncate font-semibold">
                  {authStatus.opsMode === 'sandbox' ? '沙箱安全模式' : '生产运维模式'}
                </div>
                {authStatus.readOnlyProxy && (
                  <div className="text-[10px] opacity-80 truncate">只读代理保护已开</div>
                )}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleToggleTheme}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-indigo-500" />}
              <span>{theme === 'dark' ? '切换瓷白主题' : '切换曜黑主题'}</span>
            </span>
          </button>
        </div>
      </aside>

      {/* Mobile Floating Bottom Dock */}
      <nav className="lg:hidden fixed bottom-3 left-3 right-3 z-30 bento-card px-2 py-1.5 flex items-center justify-around">
        {NAV_ITEMS.map((item) => {
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={`relative flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[10px] font-medium ${
                active ? 'text-indigo-500 dark:text-indigo-300' : 'text-[var(--text-secondary)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="mobile-dock-pill"
                  className="absolute inset-0 rounded-xl bg-indigo-500/12"
                />
              )}
              <span className="relative z-10">{item.icon}</span>
              <span className="relative z-10">{item.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={handleToggleTheme}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1.5 rounded-xl text-[10px] text-[var(--text-secondary)]"
          aria-label="切换主题"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-indigo-500" />}
          <span>主题</span>
        </button>
      </nav>
    </>
  );
};
