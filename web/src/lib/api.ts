import type {
  AuthStatus,
  ConfigBackup,
  ConnectionsPayload,
  DnsQueryResponse,
  MihomoConfig,
  MihomoVersion,
  OpsSubscription,
  ProcessStatus,
  ProxiesResponse,
  ProxyProvidersResponse,
  ReleaseCheck,
  RouteMatchResult,
  RuleItem,
  RuleProvider,
  UpdateProgressEvent,
} from '../types/mihomo';

// Drop credentials left by older builds. The browser now uses only the HttpOnly cookie.
try { localStorage.removeItem('mihomo-studio-token'); } catch { /* storage unavailable */ }

// Public server generation marker, independent of authentication.
let instanceId: string | undefined;
export function bindInstance(id: string) {
  instanceId = id;
}

function invalidateSession() {
  window.dispatchEvent(new Event('studio-session-invalid'));
}

export class ApiError extends Error {
  status: number;
  readOnlyBlocked?: boolean;
  authRequired?: boolean;

  constructor(message: string, status: number, extra?: { readOnlyBlocked?: boolean; authRequired?: boolean }) {
    super(message);
    this.status = status;
    this.readOnlyBlocked = extra?.readOnlyBlocked;
    this.authRequired = extra?.authRequired;
  }
}

async function request<T>(url: string, init?: RequestInit, expectedStatus?: number): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (instanceId && !url.startsWith('/api/auth/')) {
    headers.set('X-Studio-Instance', instanceId);
  }
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.ok && expectedStatus && res.status !== expectedStatus) {
    await res.body?.cancel().catch(() => {});
    throw new ApiError(`内核未确认操作 (HTTP ${res.status})`, 502);
  }
  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (res.ok && /^\s*</.test(text)) throw new ApiError('API 返回了网页，请检查上游地址及登录状态', 502);
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }

  if (!res.ok) {
    const obj = (data || {}) as Record<string, unknown>;
    if (obj.instanceChanged || obj.authRequired) invalidateSession();
    const genericHttpError =
      typeof obj.error === 'string' &&
      (obj.error === 'Internal Server Error' || obj.error === 'Bad Request');
    const msg =
      (genericHttpError && typeof obj.message === 'string' && obj.message) ||
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.message === 'string' && obj.message) ||
      `请求失败 (${res.status})`;
    throw new ApiError(msg, res.status, {
      readOnlyBlocked: Boolean(obj.readOnlyBlocked),
      authRequired: Boolean(obj.authRequired),
    });
  }

  return data as T;
}

export function buildWsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(path, `${proto}//${window.location.host}`);
  return url.toString();
}

let checkingSession: Promise<void> | undefined;
function verifySession() {
  checkingSession ??= authApi.status().then((status) => {
    if (status.instanceId !== instanceId || !status.authenticated) invalidateSession();
  }).catch(() => {
    // The server can still be restarting. A later retry will check again.
  }).finally(() => { checkingSession = undefined; });
}

export function connectWs<T>(
  path: string,
  onMessage: (data: T) => void,
  onOffline?: (offline: boolean) => void,
): () => void {
  let socket: WebSocket;
  let retry: number | undefined;
  function connect() {
    socket = new WebSocket(buildWsUrl(path));
    socket.onmessage = (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (data?.__proxyError) {
        onOffline?.(true);
        return;
      }
      onOffline?.(false);
      onMessage(data);
    };
    socket.onclose = () => {
      onOffline?.(true);
      retry = window.setTimeout(() => {
        verifySession();
        connect();
      }, 3000);
    };
  }
  connect();
  return () => {
    window.clearTimeout(retry);
    socket.onclose = socket.onmessage = null;
    socket.close();
  };
}

export function buildSseUrl(path: string): string {
  const url = new URL(path, window.location.origin);
  return url.toString();
}

// Auth
export const authApi = {
  status: () => request<AuthStatus>('/api/auth/status', { signal: AbortSignal.timeout(10000) }),
  login: (secret: string) =>
    request<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ secret }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
};

// Mihomo Core API (via backend proxy)
export const mihomoApi = {
  version: () => request<MihomoVersion>('/mihomo/version'),
  configs: async () => {
    const cfg = await request<MihomoConfig>('/mihomo/configs');
    if (typeof cfg?.mode !== 'string' || !/^(direct|rule|global)$/i.test(cfg.mode)) {
      throw new ApiError('无法识别当前代理模式', 502);
    }
    return cfg;
  },
  patchConfigs: (patch: Partial<MihomoConfig>) =>
    request<void>('/mihomo/configs', { method: 'PATCH', body: JSON.stringify(patch) }, 204),
  proxies: async () => {
    const result = await request<ProxiesResponse>('/mihomo/proxies');
    const nodes = result?.proxies;
    if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes) ||
        Object.values(nodes).some((p) => !p || typeof p.name !== 'string' || typeof p.type !== 'string' ||
          (p.now != null && typeof p.now !== 'string') ||
          (p.icon != null && typeof p.icon !== 'string') ||
          (p.history != null && (!Array.isArray(p.history) || p.history.some((h) => !Number.isFinite(h?.delay)))) ||
          (p.all != null && (!Array.isArray(p.all) || p.all.some((n) => typeof n !== 'string'))))) {
      throw new ApiError('代理列表格式错误', 502);
    }
    return result;
  },
  selectProxy: (group: string, name: string) =>
    request<void>(`/mihomo/proxies/${encodeURIComponent(group)}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }, 204),
  unfixProxyGroup: (group: string) =>
    request<void>(`/mihomo/proxies/${encodeURIComponent(group)}`, {
      method: 'DELETE',
    }, 204),
  testProxyDelay: (name: string, url = 'https://www.gstatic.com/generate_204', timeout = 5000) =>
    request<{ delay: number }>(
      `/mihomo/proxies/${encodeURIComponent(name)}/delay?url=${encodeURIComponent(url)}&timeout=${timeout}`,
    ),
  testGroupDelay: (group: string, url = 'https://www.gstatic.com/generate_204', timeout = 5000) =>
    request<Record<string, number>>(
      `/mihomo/group/${encodeURIComponent(group)}/delay?url=${encodeURIComponent(url)}&timeout=${timeout}`,
    ),
  proxyProviders: () => request<ProxyProvidersResponse>('/mihomo/providers/proxies'),
  updateProxyProvider: (name: string) =>
    request<void>(`/mihomo/providers/proxies/${encodeURIComponent(name)}`, { method: 'PUT' }),
  healthcheckProxyProvider: (name: string) =>
    request<void>(`/mihomo/providers/proxies/${encodeURIComponent(name)}/healthcheck`),
  connections: () => request<ConnectionsPayload>('/mihomo/connections'),
  closeConnection: (id: string) =>
    request<void>(`/mihomo/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  closeAllConnections: () => request<void>('/mihomo/connections', { method: 'DELETE' }),
  rules: () => request<{ rules: RuleItem[] }>('/mihomo/rules'),
  disableRules: (changes: Record<number, boolean>) =>
    request<void>('/mihomo/rules/disable', {
      method: 'PATCH',
      body: JSON.stringify(changes),
    }),
  ruleProviders: () => request<{ providers: Record<string, RuleProvider> }>('/mihomo/providers/rules'),
  updateRuleProvider: (name: string) =>
    request<void>(`/mihomo/providers/rules/${encodeURIComponent(name)}`, { method: 'PUT' }),
  dnsQuery: (name: string, type = 'A') =>
    request<DnsQueryResponse>(
      `/mihomo/dns/query?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`,
    ),
  flushFakeIp: () => request<void>('/mihomo/cache/fakeip/flush', { method: 'POST' }),
  flushDns: () => request<void>('/mihomo/cache/dns/flush', { method: 'POST' }),
  updateGeo: () => request<void>('/mihomo/configs/geo', { method: 'POST' }),
};

export type RuntimeFlag = 'allow-lan' | 'ipv6' | 'unified-delay' | 'tcp-concurrent';
export type FlagChanges = Partial<Record<RuntimeFlag, boolean | null>>;
export interface RuntimeSettings {
  values: Record<RuntimeFlag, boolean>;
  defaults: Record<RuntimeFlag, boolean>;
  overrides: Partial<Record<RuntimeFlag, boolean>>;
}

// Host Ops API
export const opsApi = {
  runtimeFlags: () => request<RuntimeSettings>('/api/ops/runtime-flags'),
  saveRuntimeFlags: (changes: FlagChanges) =>
    request<RuntimeSettings>('/api/ops/runtime-flags', { method: 'PATCH', body: JSON.stringify(changes) }),
  status: async () => {
    const status = await request<ProcessStatus>('/api/ops/status');
    if (typeof status?.running !== 'boolean' || !status.cacheFiles || (status.running && !Number.isInteger(status.pid))) {
      throw new ApiError('进程状态格式错误', 502);
    }
    return status;
  },
  start: () => request<{ started: boolean; pid: number | null; message: string }>('/api/ops/start', { method: 'POST' }),
  stop: () => request<{ stopped: number[]; message: string }>('/api/ops/stop', { method: 'POST' }),
  restart: (flushCache = false) =>
    request<{ message: string; removedCache: string[]; pid: number | null }>('/api/ops/restart', {
      method: 'POST',
      body: JSON.stringify({ flushCache }),
    }),
  reload: async () => {
    const result = await request<{ ok: boolean; message: string }>('/api/ops/reload', { method: 'POST' });
    if (result?.ok !== true || typeof result.message !== 'string') throw new ApiError('未收到热重载确认', 502);
    return result;
  },
  flushCache: () => request<{ removed: string[] }>('/api/ops/flush-cache', { method: 'POST' }),
  getConfig: () =>
    request<{
      content: string;
      digest: string;
      size: number;
      mtime: string | null;
      validation: { valid: boolean; error?: string; stats?: { proxies: number; proxyGroups: number; rules: number; mode?: string; port?: number } };
    }>('/api/ops/config'),
  diffConfig: (content: string) =>
    request<{ patch: string; addedLines: number; removedLines: number; changed: boolean }>('/api/ops/config/diff', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  saveConfig: (content: string, baseDigest: string, reloadMode: 'none' | 'hot' | 'restart' = 'hot') =>
    request<{ saved: boolean; backupName: string | null; reloadMessage?: string; syncedFlags?: RuntimeFlag[] }>('/api/ops/config', {
      method: 'PUT',
      body: JSON.stringify({ content, baseDigest, reloadMode }),
    }),
  backups: () => request<{ backups: ConfigBackup[] }>('/api/ops/config/backups'),
  backupDiff: (name: string) =>
    request<{ digest: string; patch: string; addedLines: number; removedLines: number; changed: boolean }>(
      `/api/ops/config/backups/${encodeURIComponent(name)}/diff`,
    ),
  restoreBackup: (name: string, digest: string, reloadMode: 'none' | 'hot' | 'restart' = 'hot') =>
    request<{ restored: string; reloadMessage?: string }>(
      `/api/ops/config/backups/${encodeURIComponent(name)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ digest, reloadMode }),
      },
    ),
  subscriptions: () => request<{ subscriptions: OpsSubscription[] }>('/api/ops/subscriptions'),
  addSubscription: (name: string, url: string) =>
    request<OpsSubscription>('/api/ops/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ name, url }),
    }),
  updateSubscription: (id: string, name: string, url: string) =>
    request<OpsSubscription>(`/api/ops/subscriptions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name, url }),
    }),
  deleteSubscription: (id: string) =>
    request<{ deleted: boolean }>(`/api/ops/subscriptions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  previewSubscription: (target: { id?: string; url?: string }) =>
    request<{
      validation: { valid: boolean; error?: string; stats?: { proxies: number; proxyGroups: number; rules: number } };
      diff: { patch: string; addedLines: number; removedLines: number; changed: boolean };
      size: number;
      digest: string;
    }>('/api/ops/subscriptions/preview', {
      method: 'POST',
      body: JSON.stringify(target),
    }),
  applySubscription: (target: { digest?: string; id?: string; url?: string; reloadMode?: 'hot' | 'restart' | 'none' }) =>
    request<{ ok: boolean; backupName: string | null; reloadMessage?: string }>('/api/ops/subscriptions/apply', {
      method: 'POST',
      body: JSON.stringify(target),
    }),
  matchRoute: (payload: { domain: string; rules: RuleItem[]; ips?: string[] }) =>
    request<RouteMatchResult>('/api/ops/route-lab/match', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  checkUpdate: () => request<ReleaseCheck>('/api/ops/update/check'),
  rollbackKernel: () =>
    request<{ ok: boolean; version: string; message: string }>('/api/ops/update/rollback', {
      method: 'POST',
    }),
  streamKernelUpdate: (
    onEvent: (ev: UpdateProgressEvent) => void,
    version?: string,
  ): (() => void) => {
    let closed = false;
    let es: EventSource | undefined;
    const stop = () => {
      closed = true;
      es?.close();
    };
    const fail = (message: string) => {
      if (closed) return;
      stop();
      onEvent({ stage: 'error', percent: 0, message });
    };
    void request<{ id: string }>('/api/ops/update', {
      method: 'POST',
      body: JSON.stringify({ version }),
    }).then(({ id }) => {
      if (closed) return;
      es = new EventSource(buildSseUrl(`/api/ops/update/stream?id=${encodeURIComponent(id)}`));
      es.addEventListener('progress', (e) => {
        if (closed) return;
        const event = JSON.parse((e as MessageEvent).data) as UpdateProgressEvent;
        if (event.stage === 'done' || event.stage === 'error') stop();
        onEvent(event);
      });
      es.onerror = () => {
        if (es?.readyState === EventSource.CLOSED) fail('更新进度连接中断，请检查内核状态');
      };
    }).catch((err) => fail(String(err)));
    return stop;
  },
};
