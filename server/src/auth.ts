import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';

const COOKIE_NAME = 'mihomo_studio_auth';
const sessionSalt = crypto.randomBytes(16).toString('hex');

function computeToken(secret: string): string {
  return crypto.createHmac('sha256', sessionSalt).update(secret).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function isRequestAuthorized(req: FastifyRequest): boolean {
  if (!config.panelSecret) return true;
  const expectedToken = computeToken(config.panelSecret);

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (safeEqual(token, expectedToken) || safeEqual(token, config.panelSecret)) {
      return true;
    }
  }

  const cookieToken = parseCookie(req.headers.cookie, COOKIE_NAME);
  if (cookieToken && safeEqual(cookieToken, expectedToken)) {
    return true;
  }

  const query = req.query as Record<string, string | undefined> | undefined;
  const queryToken = query?.token;
  if (queryToken && (safeEqual(queryToken, expectedToken) || safeEqual(queryToken, config.panelSecret))) {
    return true;
  }

  return false;
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.get('/api/auth/status', async (req) => {
    return {
      enabled: Boolean(config.panelSecret),
      authenticated: isRequestAuthorized(req),
      opsMode: config.opsMode,
      readOnlyProxy: config.readOnlyProxy,
      mihomoApiUrl: config.mihomoApiUrl,
      mihomoDir: config.mihomoDir,
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!config.panelSecret) {
      return { ok: true, enabled: false };
    }
    const body = (req.body || {}) as { secret?: string };
    const provided = typeof body.secret === 'string' ? body.secret : '';
    if (!safeEqual(provided, config.panelSecret)) {
      return reply.code(401).send({ error: '访问密钥不正确' });
    }
    const token = computeToken(config.panelSecret);
    reply.header(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
    );
    return { ok: true, token };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.header(
      'Set-Cookie',
      `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    );
    return { ok: true };
  });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.panelSecret) return;
    const urlPath = req.url.split('?')[0];
    if (
      urlPath === '/api/health' ||
      urlPath.startsWith('/api/auth/') ||
      (!urlPath.startsWith('/api/') && !urlPath.startsWith('/mihomo'))
    ) {
      return;
    }
    if (!isRequestAuthorized(req)) {
      return reply.code(401).send({ error: 'Unauthorized', authRequired: true });
    }
  });
}
