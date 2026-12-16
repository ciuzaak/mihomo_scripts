import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Command, RefreshCw } from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { CommandPalette } from './components/CommandPalette';
import { FloatingDock } from './components/FloatingDock';
import { ModePill } from './components/ModePill';
import { ToastStack } from './components/ToastStack';
import { authApi, buildWsUrl, mihomoApi, opsApi } from './lib/api';
import { applyThemeImmediate } from './lib/theme';
import { useAppStore } from './store/useAppStore';
import type { ConnectionsPayload, NavView } from './types/mihomo';
import { ConnectionsView } from './views/ConnectionsView';
import { LogsView } from './views/LogsView';
import { OverviewView } from './views/OverviewView';
import { ProxiesView } from './views/ProxiesView';
import { RulesView } from './views/RulesView';
import { ServerOpsView } from './views/ServerOpsView';

const VIEW_TITLES: Record<NavView, { title: string; subtitle: string }> = {
  overview: { title: '态势总览', subtitle: '实时流量脉冲、网络拓扑与内核健康态' },
  proxies: { title: '节点与代理组', subtitle: '并发竞速测速、策略组切换与订阅配额' },
  connections: { title: '实时连接监控', subtitle: '连接流审计、流量排行与精细化断开控制' },
  rules: { title: '分流规则与实验室', subtitle: '万级规则检索、规则集合与 DNS 路由推演' },
  logs: { title: '双源实时日志', subtitle: 'Mihomo 内核 API 日志流与宿主机 runtime.log' },
  ops: { title: '服务端运维中心', subtitle: '进程生命周期、订阅 Diff 回滚、内核流式升级与配置编辑' },
};

export const App: React.FC = () => {
  const {
    view,
    theme,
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

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    applyThemeImmediate(theme);
  }, [theme]);

  const checkAuth = async () => {
    try {
      const status = await authApi.status();
      setAuthStatus(status);
    } catch {
      setAuthStatus({
        enabled: false,
        authenticated: true,
        opsMode: 'sandbox',
        readOnlyProxy: true,
        mihomoApiUrl: '',
        mihomoDir: '',
      });
    } finally {
      setCheckingAuth(false);
    }
  };

  useEffect(() => {
    void checkAuth();
  }, []);

  const bootstrapData = async () => {
    setRefreshing(true);
    try {
      const [ver, cfg, prx, ops] = await Promise.allSettled([
        mihomoApi.version(),
        mihomoApi.configs(),
        mihomoApi.proxies(),
        opsApi.status(),
      ]);
      if (ver.status === 'fulfilled') setMihomoVersion(ver.value);
      if (cfg.status === 'fulfilled') setMihomoConfig(cfg.value);
      if (prx.status === 'fulfilled') setProxies(prx.value.proxies);
      if (ops.status === 'fulfilled') setProcessStatus(ops.value);
    } finally {
      setRefreshing(false);
    }
  };

  const isAuthed = authStatus && (!authStatus.enabled || authStatus.authenticated);

  useEffect(() => {
    if (!isAuthed) return;
    void bootstrapData();

    // Open persistent global telemetry WebSockets with automatic reconnect
    let closed = false;
    const sockets: WebSocket[] = [];

    const connectWs = (path: string, onMessage: (data: unknown) => void) => {
      if (closed) return;
      const ws = new WebSocket(buildWsUrl(path));
      sockets.push(ws);
      ws.onmessage = (ev) => {
        try {
          onMessage(JSON.parse(ev.data));
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (!closed) {
          setTimeout(() => connectWs(path, onMessage), 3000);
        }
      };
    };

    connectWs('/mihomo/traffic', (raw) => {
      const d = raw as { up?: number; down?: number };
      if (typeof d.up === 'number' && typeof d.down === 'number') {
        pushTraffic(d.up, d.down);
      }
    });

    connectWs('/mihomo/memory', (raw) => {
      const d = raw as { inuse?: number };
      if (typeof d.inuse === 'number') {
        setMemoryInuse(d.inuse);
      }
    });

    connectWs('/mihomo/connections', (raw) => {
      const d = raw as ConnectionsPayload;
      if (typeof d.downloadTotal === 'number') {
        setConnSummary(d.connections?.length || 0, d.downloadTotal, d.uploadTotal || 0);
      }
    });

    return () => {
      closed = true;
      for (const ws of sockets) ws.close();
    };
  }, [isAuthed]);

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center text-xs text-[var(--text-muted)]">
        正在连接 Mihomo Studio...
      </div>
    );
  }

  if (authStatus?.enabled && !authStatus.authenticated) {
    return <AuthGate onAuthenticated={() => void checkAuth()} />;
  }

  const meta = VIEW_TITLES[view];

  return (
    <div className="min-h-screen relative">
      <div className="ambient-backdrop" />
      <FloatingDock />
      <CommandPalette />
      <ToastStack />

      <main className="relative z-10 lg:pl-[248px] pr-4 pl-4 lg:pr-7 pt-5 pb-24 lg:pb-10 max-w-[1520px] mx-auto">
        {/* Top Context Bar */}
        <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="font-display font-bold text-2xl tracking-tight text-[var(--text-primary)]">
              {meta.title}
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">{meta.subtitle}</p>
          </div>

          <div className="flex items-center gap-2.5">
            <ModePill />

            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="lg:hidden p-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
              aria-label="打开快捷指令"
            >
              <Command className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={async () => {
                await bootstrapData();
                pushToast({ kind: 'info', title: '状态已同步刷新' });
              }}
              className="p-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-indigo-500 transition-colors cursor-pointer"
              title="刷新全局状态"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        {/* Active View with Smooth Transition */}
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
