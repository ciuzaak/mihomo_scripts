import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import {
  computeConfigDiff,
  listConfigBackups,
  readBackupContent,
  readCurrentConfig,
  restoreConfigBackup,
  saveConfigContent,
  validateYamlContent,
} from '../ops/configFile.js';
import {
  flushCacheFiles,
  getProcessStatus,
  hotReloadConfig,
  readRuntimeLogTail,
  restartMihomo,
  startMihomo,
  stopMihomo,
} from '../ops/process.js';
import {
  addSubscription,
  applySubscriptionUpdate,
  deleteSubscription,
  listSubscriptions,
  previewSubscriptionUpdate,
} from '../ops/subscription.js';
import { checkLatestRelease, rollbackKernelBinary, runKernelUpdate } from '../ops/updater.js';

export function registerOpsRoutes(app: FastifyInstance): void {
  // Process status & lifecycle
  app.get('/api/ops/status', async () => {
    return getProcessStatus();
  });

  app.post('/api/ops/start', async () => {
    return startMihomo();
  });

  app.post('/api/ops/stop', async () => {
    return stopMihomo();
  });

  app.post('/api/ops/restart', async (req) => {
    const body = (req.body || {}) as { flushCache?: boolean };
    return restartMihomo({ flushCache: Boolean(body.flushCache) });
  });

  app.post('/api/ops/reload', async () => {
    return hotReloadConfig();
  });

  app.post('/api/ops/flush-cache', async () => {
    return flushCacheFiles();
  });

  // Runtime log tail & SSE stream
  app.get('/api/ops/runtime-log', async (req) => {
    const q = (req.query || {}) as { lines?: string };
    const count = Number(q.lines || 200);
    const lines = await readRuntimeLogTail(Number.isFinite(count) ? count : 200);
    return { lines, path: path.join(config.mihomoDir, 'runtime.log') };
  });

  app.get('/api/ops/runtime-log/stream', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const logPath = path.join(config.mihomoDir, 'runtime.log');
    const initial = await readRuntimeLogTail(120);
    reply.raw.write(`event: init\ndata: ${JSON.stringify({ lines: initial })}\n\n`);

    let lastSize = 0;
    try {
      const st = await fs.stat(logPath);
      lastSize = st.size;
    } catch {
      lastSize = 0;
    }

    const timer = setInterval(async () => {
      try {
        const st = await fs.stat(logPath);
        if (st.size < lastSize) {
          lastSize = 0; // log truncated/rotated
        }
        if (st.size > lastSize) {
          const handle = await fs.open(logPath, 'r');
          try {
            const len = st.size - lastSize;
            const buf = Buffer.alloc(len);
            await handle.read(buf, 0, len, lastSize);
            lastSize = st.size;
            const chunk = buf.toString('utf8');
            const newLines = chunk.split(/\r?\n/).filter((l) => l.length > 0);
            if (newLines.length > 0) {
              reply.raw.write(`event: lines\ndata: ${JSON.stringify({ lines: newLines })}\n\n`);
            }
          } finally {
            await handle.close();
          }
        }
      } catch {
        // file may not exist yet
      }
    }, 800);

    const heartbeat = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 15000);

    req.raw.on('close', () => {
      clearInterval(timer);
      clearInterval(heartbeat);
    });
    return reply;
  });

  // Config YAML editor, validation, diff & backups
  app.get('/api/ops/config', async () => {
    return readCurrentConfig();
  });

  app.post('/api/ops/config/validate', async (req) => {
    const body = (req.body || {}) as { content?: string };
    return validateYamlContent(typeof body.content === 'string' ? body.content : '');
  });

  app.post('/api/ops/config/diff', async (req) => {
    const body = (req.body || {}) as { content?: string };
    return computeConfigDiff(typeof body.content === 'string' ? body.content : '');
  });

  app.put('/api/ops/config', async (req, reply) => {
    const body = (req.body || {}) as {
      content?: string;
      reloadMode?: 'none' | 'hot' | 'restart';
    };
    if (typeof body.content !== 'string') {
      return reply.code(400).send({ error: '缺少 content 字段' });
    }
    try {
      return await saveConfigContent(body.content, {
        reloadMode: body.reloadMode || 'hot',
        backupLabel: 'editor',
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/ops/config/backups', async () => {
    return { backups: await listConfigBackups() };
  });

  app.get('/api/ops/config/backups/:name/diff', async (req, reply) => {
    const { name } = req.params as { name: string };
    try {
      const content = await readBackupContent(name);
      return await computeConfigDiff(content, name);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ops/config/backups/:name/restore', async (req, reply) => {
    const { name } = req.params as { name: string };
    const body = (req.body || {}) as { reloadMode?: 'none' | 'hot' | 'restart' };
    try {
      return await restoreConfigBackup(name, body.reloadMode || 'hot');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Subscriptions management
  app.get('/api/ops/subscriptions', async () => {
    return { subscriptions: await listSubscriptions() };
  });

  app.post('/api/ops/subscriptions', async (req, reply) => {
    const body = (req.body || {}) as { name?: string; url?: string };
    try {
      return await addSubscription(body.name || '', body.url || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/ops/subscriptions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await deleteSubscription(id);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ops/subscriptions/preview', async (req, reply) => {
    const body = (req.body || {}) as { id?: string; url?: string };
    try {
      return await previewSubscriptionUpdate(body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ops/subscriptions/apply', async (req, reply) => {
    const body = (req.body || {}) as {
      id?: string;
      url?: string;
      reloadMode?: 'hot' | 'restart' | 'none';
    };
    try {
      return await applySubscriptionUpdate(body, body.reloadMode || 'hot');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Kernel Updater
  app.get('/api/ops/update/check', async (_req, reply) => {
    try {
      return await checkLatestRelease();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/ops/update/stream', async (req, reply) => {
    const q = (req.query || {}) as { version?: string };
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    await runKernelUpdate((ev) => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`event: progress\ndata: ${JSON.stringify(ev)}\n\n`);
      }
    }, q.version);

    if (!reply.raw.writableEnded) {
      reply.raw.end();
    }
    return reply;
  });

  app.post('/api/ops/update/rollback', async (_req, reply) => {
    try {
      return await rollbackKernelBinary();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
