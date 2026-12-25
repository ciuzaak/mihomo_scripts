import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import WebSocket from 'ws';
import { config } from './config.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

export function computeProxyTimeoutMs(reqUrl: string): number {
  const pathOnly = reqUrl.replace(/^\/mihomo/, '').split('?')[0] || '/';
  if (
    pathOnly === '/configs/geo' ||
    pathOnly.startsWith('/upgrade') ||
    pathOnly.startsWith('/providers/')
  ) {
    return 120_000;
  }
  if (pathOnly.endsWith('/delay')) {
    try {
      const u = new URL(reqUrl, 'http://localhost');
      const raw = Number(u.searchParams.get('timeout'));
      if (Number.isFinite(raw) && raw > 0) {
        return Math.max(15_000, Math.min(120_000, raw + 10_000));
      }
    } catch {
      // ignore
    }
    return 20_000;
  }
  return 12_000;
}

function buildUpstreamUrl(reqUrl: string, ws = false): string {
  const stripped = reqUrl.replace(/^\/mihomo/, '') || '/';
  // Collapse leading slashes to prevent protocol-relative URLs (e.g. //evil.com)
  const normalizedPath = `/${stripped.replace(/^\/+/, '')}`;
  const base = ws
    ? config.mihomoApiUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
    : config.mihomoApiUrl;
  const baseUrl = new URL(base);
  const url = new URL(normalizedPath, baseUrl);
  if (url.origin !== baseUrl.origin) {
    throw new Error('Invalid upstream proxy path');
  }
  // Resolve the request inside the origin first, then mount it under the
  // configured controller prefix. A leading slash must not discard that prefix.
  url.pathname = baseUrl.pathname.replace(/\/+$/, '') + url.pathname;
  url.searchParams.delete('token');
  return url.toString();
}

function getUpstreamHeaders(reqHeaders?: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  if (reqHeaders) {
    for (const [key, value] of Object.entries(reqHeaders)) {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower) || lower === 'x-studio-instance' || lower === 'cookie' || lower === 'authorization') continue;
      if (typeof value === 'string') out[key] = value;
      else if (Array.isArray(value)) out[key] = value.join(', ');
    }
  }
  if (config.mihomoSecret) {
    out['Authorization'] = `Bearer ${config.mihomoSecret}`;
  }
  return out;
}

export function registerMihomoProxy(app: FastifyInstance): void {
  const wsPaths = ['/mihomo/traffic', '/mihomo/memory', '/mihomo/connections', '/mihomo/logs'];

  const handleWebSocket = (socket: WebSocket, req: FastifyRequest) => {
    const upstreamUrl = buildUpstreamUrl(req.url, true);
    const upstream = new WebSocket(upstreamUrl, {
      headers: getUpstreamHeaders(),
    });

    upstream.on('open', () => {
      // Connected to Mihomo WS
    });

    upstream.on('message', (data, isBinary) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(isBinary ? data : data.toString());
      }
    });

    upstream.on('error', (err) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ __proxyError: err.message }));
        socket.close(1011, 'Upstream error');
      }
    });

    upstream.on('close', (code, reason) => {
      if (socket.readyState === WebSocket.OPEN) {
        // 1005/1006 describe missing/abnormal closes locally and cannot go on the wire.
        if (code === 1005) socket.close();
        else if ((code >= 1000 && code <= 1014 && code !== 1004 && code !== 1006) ||
                 (code >= 3000 && code <= 4999)) socket.close(code, reason);
        else socket.close(1011, 'Upstream disconnected');
      }
    });

    socket.on('message', (msg) => {
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(msg);
      }
    });

    socket.on('close', () => {
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        upstream.close();
      }
    });

    socket.on('error', () => {
      upstream.terminate();
    });
  };

  // Transparent HTTP proxy for all Mihomo REST endpoints
  const handleHttpProxy = async (req: FastifyRequest, reply: FastifyReply) => {
    const method = req.method.toUpperCase();
    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);

    if (isMutating && config.readOnlyProxy) {
      return reply.code(403).send({
        error: `当前处于只读代理保护模式 (READ_ONLY_PROXY=true)，已拦截对实时 Mihomo 的写操作: ${method} ${req.url.replace(/^\/mihomo/, '')}`,
        readOnlyBlocked: true,
      });
    }

    const upstreamUrl = buildUpstreamUrl(req.url, false);
    const headers = getUpstreamHeaders(req.headers);

    let body: string | undefined;
    if (isMutating && req.body !== undefined && req.body !== null) {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!headers['content-type'] && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const controller = new AbortController();
    const timeoutMs = computeProxyTimeoutMs(req.url);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(upstreamUrl, {
        method,
        redirect: isMutating ? 'error' : 'follow',
        headers,
        body,
        signal: controller.signal,
      });

      reply.code(res.status);
      const contentType = res.headers.get('content-type');
      if (contentType) reply.header('content-type', contentType);

      if (res.status === 204) {
        return reply.send();
      }
      // For ordinary HTTP clients the live endpoints can stream indefinitely.
      const endpoint = req.url.split('?')[0];
      if (method === 'GET' && res.body && wsPaths.includes(endpoint) && endpoint !== '/mihomo/connections') {
        clearTimeout(timer);
        return reply.send(res.body);
      }
      const text = await res.text();
      return reply.send(text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(502).type('application/json').send({
        error: `无法连接 Mihomo API (${config.mihomoApiUrl}): ${message}`,
        upstreamError: true,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  for (const url of wsPaths) {
    app.route({ method: 'GET', url, handler: handleHttpProxy, wsHandler: handleWebSocket });
  }
  app.all('/mihomo', handleHttpProxy);
  app.all('/mihomo/*', handleHttpProxy);
}
