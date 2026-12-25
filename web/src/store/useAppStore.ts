import { create } from 'zustand';
import { ApiError, mihomoApi, opsApi } from '../lib/api';
import {
  getInitialThemePreference,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '../lib/theme';
import type {
  AuthStatus,
  MihomoConfig,
  MihomoVersion,
  NavView,
  ProcessStatus,
  ProxyMode,
  ProxyNode,
  TrafficPoint,
} from '../types/mihomo';

export type Lang = 'zh' | 'en';

const LANG_STORAGE_KEY = 'mihomo-studio-lang';

function getInitialLang(): Lang {
  const saved = localStorage.getItem(LANG_STORAGE_KEY);
  if (saved === 'zh' || saved === 'en') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function persistLang(lang: Lang): void {
  localStorage.setItem(LANG_STORAGE_KEY, lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

export interface ToastItem {
  id: string;
  kind: 'success' | 'error' | 'info' | 'warning';
  title: string;
  detail?: string;
}

interface AppState {
  dashboardRevision: number;
  view: NavView;
  setView: (v: NavView) => void;

  lang: Lang;
  setLang: (l: Lang) => void;

  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setThemePreference: (pref: ThemePreference, resolved?: ResolvedTheme) => void;
  setResolvedTheme: (resolved: ResolvedTheme) => void;

  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;

  authStatus: AuthStatus | null;
  setAuthStatus: (s: AuthStatus | null) => void;

  mihomoVersion: MihomoVersion | null;
  setMihomoVersion: (v: MihomoVersion | null) => void;

  apiOnline: boolean | null;
  setApiOnline: (online: boolean) => void;

  mihomoConfig: MihomoConfig | null;
  setMihomoConfig: (c: MihomoConfig | null) => void;

  proxyMode: ProxyMode;
  modeStale: boolean;
  setProxyMode: (m: ProxyMode) => void;

  proxies: Record<string, ProxyNode>;
  setProxies: (p: Record<string, ProxyNode>) => void;

  processStatus: ProcessStatus | null;
  setProcessStatus: (s: ProcessStatus | null) => void;

  // Live telemetry
  trafficHistory: TrafficPoint[];
  pushTraffic: (up: number, down: number) => void;
  currentUp: number;
  currentDown: number;
  memoryInuse: number;
  setMemoryInuse: (bytes: number) => void;
  activeConnCount: number;
  downloadTotal: number;
  uploadTotal: number;
  setConnSummary: (count: number, dl: number, ul: number) => void;

  // Favorites (persisted)
  favorites: string[];
  toggleFavorite: (name: string) => void;

  // Delay test URL & timeout settings
  delayTestUrl: string;
  setDelayTestUrl: (url: string) => void;
  delayTestTimeout: number;
  setDelayTestTimeout: (ms: number) => void;
  autoCloseOnSwitch: boolean;
  setAutoCloseOnSwitch: (enabled: boolean) => void;

  // Toasts
  toasts: ToastItem[];
  pushToast: (t: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
}

const FAV_KEY = 'mihomo-studio-favorites';
const TEST_URL_KEY = 'mihomo-studio-delay-url';
const TEST_TIMEOUT_KEY = 'mihomo-studio-delay-timeout';
const AUTO_CLOSE_KEY = 'mihomo-studio-auto-close';

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const initialPref = getInitialThemePreference();
const initialLang = getInitialLang();
persistLang(initialLang);

export const useAppStore = create<AppState>((set, get) => ({
  dashboardRevision: 0,
  view: 'overview',
  setView: (view) => set({ view }),

  lang: initialLang,
  setLang: (lang) => {
    persistLang(lang);
    set({ lang });
  },

  themePreference: initialPref,
  resolvedTheme: resolveTheme(initialPref),
  setThemePreference: (themePreference, resolved) =>
    set({
      themePreference,
      resolvedTheme: resolved ?? resolveTheme(themePreference),
    }),
  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  authStatus: null,
  setAuthStatus: (authStatus) => set({ authStatus }),

  mihomoVersion: null,
  setMihomoVersion: (mihomoVersion) => set({ mihomoVersion }),

  apiOnline: null,
  setApiOnline: (apiOnline) => set({ apiOnline }),

  mihomoConfig: null,
  setMihomoConfig: (mihomoConfig) => {
    if (!mihomoConfig) {
      set({ mihomoConfig: null, modeStale: true });
      return;
    }
    const rawMode = mihomoConfig.mode.toLowerCase();
    const proxyMode: ProxyMode =
      rawMode === 'global' ? 'global' : rawMode === 'direct' ? 'direct' : 'rule';
    document.documentElement.setAttribute('data-mode', proxyMode);
    set({ mihomoConfig, proxyMode, modeStale: false });
  },

  proxyMode: 'rule',
  modeStale: true,
  setProxyMode: (proxyMode) => {
    modeRevision++;
    document.documentElement.setAttribute('data-mode', proxyMode);
    set(({ mihomoConfig }) => ({ proxyMode, modeStale: false, mihomoConfig: mihomoConfig && { ...mihomoConfig, mode: proxyMode } }));
  },

  proxies: {},
  setProxies: (proxies) => set({ proxies }),

  processStatus: null,
  setProcessStatus: (processStatus) => set({ processStatus }),

  trafficHistory: Array.from({ length: 48 }, (_, i) => ({
    ts: Date.now() - (48 - i) * 1000,
    up: 0,
    down: 0,
  })),
  pushTraffic: (up, down) =>
    set((state) => {
      const next = [...state.trafficHistory.slice(-59), { ts: Date.now(), up, down }];
      return { trafficHistory: next, currentUp: up, currentDown: down };
    }),
  currentUp: 0,
  currentDown: 0,
  memoryInuse: 0,
  setMemoryInuse: (memoryInuse) => set({ memoryInuse }),
  activeConnCount: 0,
  downloadTotal: 0,
  uploadTotal: 0,
  setConnSummary: (activeConnCount, downloadTotal, uploadTotal) =>
    set({ activeConnCount, downloadTotal, uploadTotal }),

  favorites: loadFavorites(),
  toggleFavorite: (name) => {
    const cur = get().favorites;
    const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
    localStorage.setItem(FAV_KEY, JSON.stringify(next));
    set({ favorites: next });
  },

  delayTestUrl: localStorage.getItem(TEST_URL_KEY) || 'https://www.gstatic.com/generate_204',
  setDelayTestUrl: (url) => {
    localStorage.setItem(TEST_URL_KEY, url);
    set({ delayTestUrl: url });
  },
  delayTestTimeout: (() => {
    const raw = Number(localStorage.getItem(TEST_TIMEOUT_KEY));
    return Number.isFinite(raw) && raw >= 500 && raw <= 30000 ? raw : 5000;
  })(),
  setDelayTestTimeout: (ms) => {
    const clamped = Math.max(500, Math.min(30000, Math.round(ms)));
    localStorage.setItem(TEST_TIMEOUT_KEY, String(clamped));
    set({ delayTestTimeout: clamped });
  },
  autoCloseOnSwitch: localStorage.getItem(AUTO_CLOSE_KEY) === 'true',
  setAutoCloseOnSwitch: (enabled) => {
    localStorage.setItem(AUTO_CLOSE_KEY, String(enabled));
    set({ autoCloseOnSwitch: enabled });
  },

  toasts: [],
  pushToast: (t) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

// All reload entry points refresh the same snapshot. An older request must
// never replace a newer one or repopulate state after the session has ended.
let generation = 0;
let modeRevision = 0;
let proxyRevision = 0;
let processRevision = 0;

// Serialize all mode writes, including selections from the command palette.
// A failed request must not prevent the next queued selection from running.
let modeQueue = Promise.resolve();
export function switchProxyMode(mode: ProxyMode) {
  const { authStatus } = useAppStore.getState();
  const write = modeQueue.then(async () => {
    const current = useAppStore.getState();
    if (!authStatus || current.authStatus !== authStatus) throw new Error('会话已变更');
    // Another client may have changed the kernel since our last read.
    // Explicit selections always require a new acknowledgement.
    try {
      await mihomoApi.patchConfigs({ mode });
    } catch (error) {
      // The local read-only guard rejected the request before forwarding it.
      if (error instanceof ApiError && error.status === 403 && error.readOnlyBlocked) throw error;
      if (useAppStore.getState().authStatus === authStatus) {
        modeRevision++;
        useAppStore.getState().setMihomoConfig(null);
      }
      throw error;
    }
    const state = useAppStore.getState();
    if (state.authStatus === authStatus) state.setProxyMode(mode);
  });
  modeQueue = write.catch(() => {});
  return write;
}

export async function refreshProcessStatus() {
  const id = ++processRevision;
  const { authStatus } = useAppStore.getState();
  try {
    const status = await opsApi.status();
    const state = useAppStore.getState();
    if (id === processRevision && state.authStatus === authStatus) state.setProcessStatus(status);
  } catch (error) {
    const state = useAppStore.getState();
    if (id === processRevision && state.authStatus === authStatus) state.setProcessStatus(null);
    throw error;
  }
}

export async function refreshProxies() {
  const id = ++proxyRevision;
  const { authStatus } = useAppStore.getState();
  try {
    const response = await mihomoApi.proxies();
    const state = useAppStore.getState();
    if (id !== proxyRevision || state.authStatus !== authStatus) return null;
    state.setProxies(response.proxies);
    return response.proxies;
  } catch (error) {
    const state = useAppStore.getState();
    if (id === proxyRevision && state.authStatus === authStatus) state.setProxies({});
    throw error;
  }
}

// A lost PUT response can still mean the kernel applied the selection.
// Serialize writes across both entry points and reconcile even after errors.
let selectionQueue = Promise.resolve();
export function selectAndVerifyProxy(group: string, name: string) {
  const { authStatus } = useAppStore.getState();
  const write = selectionQueue.then(async () => {
    const state = useAppStore.getState();
    if (!authStatus || state.authStatus !== authStatus) throw new Error('会话已变更');
    // Snapshot inside the queue, before the PUT. Connections created after it
    // may already use the new node and must never be included in this batch.
    const previous = state.proxies[group]?.now;
    const snapshot = state.autoCloseOnSwitch && previous && previous !== name
      ? await mihomoApi.connections().catch(() => null) : null;
    const targets = (snapshot?.connections ?? []).filter((c) => c.chains.includes(group));
    if (useAppStore.getState().authStatus !== authStatus) throw new Error('会话已变更');
    proxyRevision++;
    try {
      await mihomoApi.selectProxy(group, name);
    } catch (error) {
      if (useAppStore.getState().authStatus === authStatus) {
        await refreshProxies().catch(() => null);
      }
      throw error;
    }
    if (useAppStore.getState().authStatus !== authStatus) return { verified: false, closedCount: 0 };
    const nodes = await refreshProxies().catch(() => null);
    const verified = nodes?.[group]?.now === name;
    if (!verified || useAppStore.getState().authStatus !== authStatus) return { verified: false, closedCount: 0 };
    const results = await Promise.allSettled(targets.map((c) => mihomoApi.closeConnection(c.id)));
    return { verified, closedCount: results.filter((r) => r.status === 'fulfilled').length };
  });
  selectionQueue = write.then(() => {}, () => {});
  return write;
}

export async function reloadAndRefresh() {
  try {
    return (await opsApi.reload()).message;
  } finally {
    // The core can apply config.yaml before its response is lost.
    await refreshDashboard();
  }
}

export async function refreshDashboard() {
  const id = ++generation;
  const modeAtStart = modeRevision;
  const proxyAtStart = ++proxyRevision;
  const { authStatus } = useAppStore.getState();
  const [ver, cfg, prx, ops] = await Promise.allSettled([
    mihomoApi.version(), mihomoApi.configs(), mihomoApi.proxies(), refreshProcessStatus(),
  ]);
  const state = useAppStore.getState();
  if (id !== generation || state.authStatus !== authStatus) return false;
  state.setMihomoVersion(ver.status === 'fulfilled' ? ver.value : null);
  if (modeAtStart === modeRevision) {
    state.setMihomoConfig(cfg.status === 'fulfilled' ? cfg.value : null);
  } else if (!state.modeStale && cfg.status === 'fulfilled') {
    state.setMihomoConfig({ ...cfg.value, mode: state.proxyMode });
  }
  if (proxyAtStart === proxyRevision) state.setProxies(prx.status === 'fulfilled' ? prx.value.proxies : {});
  useAppStore.setState({ dashboardRevision: state.dashboardRevision + 1 });
  return !useAppStore.getState().modeStale && [ver, cfg, prx, ops].every((r) => r.status === 'fulfilled');
}
