import React from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Command,
  Compass,
  Languages,
  Layers,
  LogOut,
  Monitor,
  Moon,
  Network,
  ScrollText,
  ServerCog,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { authApi } from '../lib/api';
import { useI18n, type MessageKey } from '../lib/i18n';
import { setThemeWithRipple, type ThemePreference } from '../lib/theme';
import { useAppStore } from '../store/useAppStore';
import type { NavView } from '../types/mihomo';

const NAV_ITEMS: Array<{ id: NavView; key: MessageKey; icon: React.ReactNode }> = [
  { id: 'overview', key: 'nav.overview', icon: <Activity className="w-4 h-4" /> },
  { id: 'proxies', key: 'nav.proxies', icon: <Layers className="w-4 h-4" /> },
  { id: 'connections', key: 'nav.connections', icon: <Network className="w-4 h-4" /> },
  { id: 'rules', key: 'nav.rules', icon: <Compass className="w-4 h-4" /> },
  { id: 'logs', key: 'nav.logs', icon: <ScrollText className="w-4 h-4" /> },
  { id: 'ops', key: 'nav.ops', icon: <ServerCog className="w-4 h-4" /> },
];

const THEME_OPTIONS: Array<{
  id: ThemePreference;
  labelKey: MessageKey;
  icon: React.ReactNode;
}> = [
  { id: 'light', labelKey: 'dock.theme.light', icon: <Sun className="w-3.5 h-3.5" /> },
  { id: 'dark', labelKey: 'dock.theme.dark', icon: <Moon className="w-3.5 h-3.5" /> },
  { id: 'system', labelKey: 'dock.theme.system', icon: <Monitor className="w-3.5 h-3.5" /> },
];

export const FloatingDock: React.FC = () => {
  const {
    view,
    setView,
    themePreference,
    setThemePreference,
    setCommandPaletteOpen,
    authStatus,
    setAuthStatus,
    activeConnCount,
    mihomoVersion,
    apiOnline,
    pushToast,
  } = useAppStore();
  const { lang, setLang, t } = useI18n();

  const handleLogout = async () => {
    try {
      await authApi.logout();
      if (authStatus) setAuthStatus({ ...authStatus, authenticated: false });
      pushToast({ kind: 'info', title: t('dock.loggedOut') });
    } catch {
      // ignore
    }
  };

  const handleSelectTheme = (pref: ThemePreference, e: React.MouseEvent) => {
    const resolved = setThemeWithRipple(pref, { clientX: e.clientX, clientY: e.clientY });
    setThemePreference(pref, resolved);
  };

  const cycleThemeMobile = (e: React.MouseEvent) => {
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(themePreference) + 1) % order.length];
    handleSelectTheme(next, e);
  };

  return (
    <>
      {/* Desktop Floating Left Rail */}
      <aside className="hidden lg:flex fixed left-5 top-5 bottom-5 z-30 w-[218px] flex-col justify-between bento-card p-3.5">
        <div className="space-y-5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 px-1.5 pt-1">
            <div className="relative w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-cyan-500 flex items-center justify-center text-white font-display font-bold shadow-lg shadow-indigo-500/25 shrink-0">
              M
              <span
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-surface-strong)] ${
                  apiOnline === true
                    ? 'bg-emerald-400'
                    : apiOnline === false
                      ? 'bg-rose-500'
                      : 'bg-amber-400 animate-pulse'
                }`}
                title={apiOnline === false ? t('dock.apiOffline') : t('dock.apiOnline')}
              />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-sm tracking-tight text-[var(--text-primary)] truncate">
                Mihomo Studio
              </div>
              <div className="text-[11px] font-mono-num text-[var(--text-muted)] truncate">
                {mihomoVersion?.version || t('dock.connecting')}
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
              <span>{t('dock.command')}</span>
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
                    <span>{t(item.key)}</span>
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

        {/* Footer Mode, Language & 3-way Theme */}
        <div className="space-y-2.5 pt-3 border-t border-[var(--border-subtle)]">
          {authStatus && (
            <div
              className={`flex items-center gap-2 px-2.5 py-2 rounded-xl text-[11px] font-medium border ${
                authStatus.opsMode === 'sandbox'
                  ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20'
                  : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
              }`}
              title={authStatus.mihomoDir}
            >
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <div className="min-w-0 leading-tight flex-1">
                <div className="truncate font-semibold">
                  {authStatus.opsMode === 'sandbox' ? t('dock.sandbox') : t('dock.production')}
                </div>
                {authStatus.readOnlyProxy && (
                  <div className="text-[10px] opacity-80 truncate">{t('dock.readonly')}</div>
                )}
              </div>
              {authStatus.enabled && authStatus.authenticated && (
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  title={t('dock.logout')}
                  aria-label={t('dock.logout')}
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Language Switcher */}
          <div className="grid grid-cols-2 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setLang('zh')}
              className={`relative py-1.5 rounded-lg flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                lang === 'zh' ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {lang === 'zh' && (
                <motion.span
                  layoutId="dock-lang-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  className="absolute inset-0 rounded-lg bg-[var(--bg-surface-strong)] shadow-sm border border-[var(--border-subtle)]"
                />
              )}
              <span className="relative z-10">中文</span>
            </button>
            <button
              type="button"
              onClick={() => setLang('en')}
              className={`relative py-1.5 rounded-lg flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                lang === 'en' ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {lang === 'en' && (
                <motion.span
                  layoutId="dock-lang-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  className="absolute inset-0 rounded-lg bg-[var(--bg-surface-strong)] shadow-sm border border-[var(--border-subtle)]"
                />
              )}
              <span className="relative z-10">EN</span>
            </button>
          </div>

          {/* 3-Way Light / Dark / System Theme Switcher */}
          <div
            className="grid grid-cols-3 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-semibold"
            role="radiogroup"
            aria-label="Theme"
          >
            {THEME_OPTIONS.map((opt) => {
              const active = themePreference === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={(e) => handleSelectTheme(opt.id, e)}
                  className={`relative py-1.5 rounded-lg flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                  title={t(opt.labelKey)}
                >
                  {active && (
                    <motion.span
                      layoutId="dock-theme-pill"
                      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                      className="absolute inset-0 rounded-lg bg-[var(--bg-surface-strong)] shadow-sm border border-[var(--border-subtle)]"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-1">
                    {opt.icon}
                    <span className="text-[10px]">{t(opt.labelKey)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Mobile Floating Bottom Dock */}
      <nav className="lg:hidden fixed bottom-3 left-3 right-3 z-30 bento-card px-1.5 py-1.5 flex items-center justify-around">
        {NAV_ITEMS.map((item) => {
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setView(item.id)}
              className={`relative flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl text-[10px] font-medium ${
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
              <span className="relative z-10">{t(item.key)}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
          className="flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl text-[10px] text-[var(--text-secondary)]"
          aria-label="Language"
        >
          <Languages className="w-4 h-4" />
          <span>{lang === 'zh' ? 'EN' : '中'}</span>
        </button>
        <button
          type="button"
          onClick={cycleThemeMobile}
          className="flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl text-[10px] text-[var(--text-secondary)]"
          aria-label="Theme"
        >
          {themePreference === 'dark' ? (
            <Moon className="w-4 h-4 text-indigo-400" />
          ) : themePreference === 'light' ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Monitor className="w-4 h-4 text-cyan-500" />
          )}
          <span>{t(`dock.theme.${themePreference}` as MessageKey)}</span>
        </button>
      </nav>
    </>
  );
};
