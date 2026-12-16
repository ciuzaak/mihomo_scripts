import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Command, RefreshCw } from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { CommandPalette } from './components/CommandPalette';
import { FloatingDock } from './components/FloatingDock';
import { ModePill } from './components/ModePill';
import { ToastStack } from './components/ToastStack';
import { authApi, bindInstance, connectWs, mihomoApi, opsApi } from './lib/api';
import { useI18n, type MessageKey } from './lib/i18n';
import { applyThemeImmediate, subscribeSystemTheme } from './lib/theme';
import { useAppStore } from './store/useAppStore';
import type { ConnectionsPayload, NavView } from './types/mihomo';
import { ConnectionsView } from './views/ConnectionsView';
import { LogsView } from './views/LogsView';
import { OverviewView } from './views/OverviewView';
import { ProxiesView } from './views/ProxiesView';
import { RulesView } from './views/RulesView';
import { ServerOpsView } from './views/ServerOpsView';

const VIEW_TITLE_KEYS: Record<NavView, { title: MessageKey; subtitle: MessageKey }> = {
  overview: { title: 'view.overview.title', subtitle: 'view.overview.subtitle' },
  proxies: { title: 'view.proxies.title', subtitle: 'view.proxies.subtitle' },
  connections: { title: 'view.connections.title', subtitle: 'view.connections.subtitle' },
  rules: { title: 'view.rules.title', subtitle: 'view.rules.subtitle' },
  logs: { title: 'view.logs.title', subtitle: 'view.logs.subtitle' },
  ops: { title: 'view.ops.title', subtitle: 'view.ops.subtitle' },
};

export const App: React.FC = () => {
  const {
    view,
    themePreference,
    setResolvedTheme,
    authStatus,
    setAuthStatus,
    setMihomoVersion,
    setMihomoConfig,
    setProxies,
    setProcessStatus,
    pushTraffic,
    setMemoryInuse,
    setConnSummary,
    setCommandPaletteOpen,
    pushToast,
  } = useAppStore();
  const { t } = useI18n();

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [metricsOffline, setMetricsOffline] = useState(false);
  const latestRefresh = useRef(0);

  // Sync light / dark / system theme & subscribe to OS color scheme changes
  useEffect(() => {
    const resolved = applyThemeImmediate(themePreference);
    setResolvedTheme(resolved);

    if (themePreference !== 'system') return;
    return subscribeSystemTheme((nextResolved) => {
      applyThemeImmediate('system');
      setResolvedTheme(nextResolved);
    });
  }, [themePreference, setResolvedTheme]);

  const [sessionInvalid, setSessionInvalid] = useState(false);
  useEffect(() => {
    const invalidate = () => {
      setSessionInvalid(true);
      setAuthStatus(null);
    };
    window.addEventListener('studio-session-invalid', invalidate);
    return () => window.removeEventListener('studio-session-invalid', invalidate);
  }, [setAuthStatus]);

  const [authAttempt, setAuthAttempt] = useState(0);
  const checkAuth = () => {
    setCheckingAuth(true);
    setAuthAttempt((n) => n + 1);
  };

  useEffect(() => {
    let active = true;
    authApi.status().then((status) => {
      if (!status || !status.instanceId || typeof status.enabled !== 'boolean' ||
          typeof status.authenticated !== 'boolean' || typeof status.readOnlyProxy !== 'boolean' ||
          !['sandbox', 'production'].includes(status.opsMode)) {
        throw new Error('Invalid auth status');
      }
      if (active) {
        bindInstance(status.instanceId);
        setAuthStatus(status);
      }
    }).catch(() => {
      if (active) setAuthStatus(null);
    }).finally(() => {
      if (active) setCheckingAuth(false);
    });
    return () => { active = false; };
  }, [authAttempt, setAuthStatus]);

  const bootstrapData = async () => {
    const id = ++latestRefresh.current;
    setRefreshing(true);
    try {
      const [ver, cfg, prx, ops] = await Promise.allSettled([
        mihomoApi.version(),
        mihomoApi.configs(),
        mihomoApi.proxies(),
        opsApi.status(),
      ]);
      if (id !== latestRefresh.current) return false;
      setMihomoVersion(ver.status === 'fulfilled' ? ver.value : null);
      setMihomoConfig(cfg.status === 'fulfilled' ? cfg.value : null);
      setProxies(prx.status === 'fulfilled' ? prx.value.proxies : {});
      setProcessStatus(ops.status === 'fulfilled' ? ops.value : null);
      return [ver, cfg, prx, ops].every((r) => r.status === 'fulfilled');
    } finally {
      if (id === latestRefresh.current) setRefreshing(false);
    }
  };

  const isAuthed = authStatus && (!authStatus.enabled || authStatus.authenticated);

  useEffect(() => {
    if (!isAuthed) return;
    void bootstrapData();

    const offline = new Set<string>();
    let refreshTimer: number | undefined;
    setMetricsOffline(false);
    const monitor = (name: string, clear: () => void) => (lost: boolean) => {
      if (lost === offline.has(name)) return;
      if (lost) {
        offline.add(name);
        clear();
      } else {
        offline.delete(name);
      }
      setMetricsOffline(offline.size > 0);
      // A kernel restart normally closes all three channels at once.
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void bootstrapData(), 200);
    };
    const stopTraffic = connectWs('/mihomo/traffic', (raw) => {
      const d = raw as { up?: number; down?: number };
      if (typeof d.up === 'number' && typeof d.down === 'number') {
        pushTraffic(d.up, d.down);
      }
    }, monitor('traffic', () => pushTraffic(0, 0)));

    const stopMemory = connectWs('/mihomo/memory', (raw) => {
      const d = raw as { inuse?: number };
      if (typeof d.inuse === 'number') {
        setMemoryInuse(d.inuse);
      }
    }, monitor('memory', () => setMemoryInuse(0)));

    const stopConnections = connectWs('/mihomo/connections', (raw) => {
      const d = raw as ConnectionsPayload;
      if (typeof d.downloadTotal === 'number') {
        setConnSummary(d.connections?.length || 0, d.downloadTotal, d.uploadTotal || 0);
      }
    }, monitor('connections', () => setConnSummary(0, 0, 0)));

    return () => {
      window.clearTimeout(refreshTimer);
      latestRefresh.current++;
      stopTraffic();
      stopMemory();
      stopConnections();
    };
  }, [isAuthed]);

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center text-xs text-[var(--text-muted)]">
        {t('dock.loading')}
      </div>
    );
  }

  if (!authStatus) {
    return (
      <main role="alert" className="min-h-screen flex flex-col items-center justify-center gap-4 text-sm">
        {t('auth.unavailable')}
        <button className="rounded-xl bg-indigo-500 px-4 py-2 text-white" onClick={sessionInvalid ? () => window.location.reload() : checkAuth}>
          {t('dock.refresh')}
        </button>
      </main>
    );
  }

  if (authStatus.enabled && !authStatus.authenticated) {
    return <AuthGate onAuthenticated={() => void checkAuth()} />;
  }

  const meta = VIEW_TITLE_KEYS[view];

  return (
    <div className="min-h-screen relative">
      <div className="ambient-backdrop" />
      <FloatingDock />
      <CommandPalette />
      <ToastStack />

      <main className="relative z-10 lg:pl-[254px] pr-4 pl-4 lg:pr-7 pt-5 pb-24 lg:pb-10 max-w-[1520px] mx-auto">
        <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="font-display font-bold text-2xl tracking-tight text-[var(--text-primary)]">
              {t(meta.title)}
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">{t(meta.subtitle)}</p>
          </div>

          <div className="flex items-center gap-2.5">
            <ModePill />

            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="lg:hidden p-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
              aria-label={t('dock.command')}
            >
              <Command className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={async () => {
                const ok = await bootstrapData();
                pushToast(ok ? { kind: 'info', title: t('dock.refreshed') }
                  : { kind: 'error', title: t('dock.incomplete') });
              }}
              className="p-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-indigo-500 transition-colors cursor-pointer"
              title={t('dock.refresh')}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        {metricsOffline && view === 'overview' && (
          <div role="status" className="mb-4 rounded-xl bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
            {t('dock.streamDown')}
          </div>
        )}
        <AnimatePresence mode="wait">
          <motion.div
            key={view}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
            {view === 'overview' && <OverviewView />}
            {view === 'proxies' && <ProxiesView />}
            {view === 'connections' && <ConnectionsView />}
            {view === 'rules' && <RulesView />}
            {view === 'logs' && <LogsView />}
            {view === 'ops' && <ServerOpsView />}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
};

export default App;
