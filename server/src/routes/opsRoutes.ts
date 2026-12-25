import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import {
  computeConfigDiff,
  listConfigBackups,
  previewConfigBackup,
  readCurrentConfig,
  restoreConfigBackup,
  saveConfigContent,
  validateYamlContent,
  updateRuntimeFlags,
  ConfigConflictError,
} from '../ops/configFile.js';
import {
  flushCacheFiles,
  getProcessStatus,
  hotReloadConfig,
  readRuntimeLogTail,
  runtimeLogSnapshot,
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
  updateSubscription,
} from '../ops/subscription.js';
import { matchRouteLocally, type RouteRuleInput } from '../ops/routeLab.js';
import { flagStatus } from '../ops/runtimeFlags.js';
import { checkLatestRelease, rollbackKernelBinary, runKernelUpdate, type UpdateProgressEvent } from '../ops/updater.js';

export function registerOpsRoutes(app: FastifyInstance): void {
  type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  type Listener = (event: UpdateProgressEvent) => void;
  type Job = { id: string; latest?: UpdateProgressEvent; listeners: Set<Listener> };
  let job: Job | undefined;
  let busy = false;
  const conflict = (reply: FastifyReply) => reply.code(409).send({ error: '已有运维任务正在执行' });
  const exclusive = (handler: Handler) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (busy) return conflict(reply);
    busy = true;
    try { return await handler(req, reply); }
    finally { busy = false; }
  };

  // Process status & lifecycle
  app.get('/api/ops/status', async () => {
    return getProcessStatus();
  });

  app.post('/api/ops/start', exclusive(async () => {
    return startMihomo();
  }));

  app.post('/api/ops/stop', exclusive(async () => {
    return stopMihomo();
  }));

  app.post('/api/ops/restart', exclusive(async (req) => {
    const body = (req.body || {}) as { flushCache?: boolean };
    return restartMihomo({ flushCache: Boolean(body.flushCache) });
  }));

  app.post('/api/ops/reload', exclusive(async () => {
    return hotReloadConfig();
  }));

  app.post('/api/ops/flush-cache', exclusive(async () => {
    return flushCacheFiles();
  }));

  // Runtime log tail & SSE stream
  app.get('/api/ops/runtime-log', async (req) => {
    const q = (req.query || {}) as { lines?: string };
    const count = Number(q.lines || 200);
    const lines = await readRuntimeLogTail(Number.isFinite(count) ? count : 200);
    return { lines, path: path.join(config.mihomoDir, 'runtime.log') };
  });

  app.get('/api/ops/runtime-log/stream', async (req, reply) => {
    const logPath = path.join(config.mihomoDir, 'runtime.log');
    const initial = await runtimeLogSnapshot(120, true);
    reply.hijack();
    const stream = reply.raw;
    if (stream.destroyed) return;
    stream.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    stream.write(`event: init\ndata: ${JSON.stringify({ lines: initial.lines })}\n\n`);
    let { size: offset, ino } = initial;
    let reading = false;
    const decoder = new StringDecoder('utf8');
    let partial = decoder.write(initial.pending);
    const timer = setInterval(async () => {
      if (reading || stream.writableNeedDrain || stream.destroyed) return;
      reading = true;
      try {
        const file = await fs.open(logPath, 'r');
        try {
          const st = await file.stat();
          if (st.ino !== ino || st.size < offset) {
            offset = 0;
            ino = st.ino;
            partial = '';
            decoder.end();
          }
          if (st.size <= offset) return;
          const len = Math.min(65536, st.size - offset);
          const { bytesRead, buffer } = await file.read(Buffer.alloc(len), 0, len, offset);
          offset += bytesRead;
          const lines = (partial + decoder.write(buffer.subarray(0, bytesRead))).split(/\r?\n/);
          partial = lines.pop() || '';
          if (partial.length >= 65536) { lines.push(partial); partial = ''; }
          if (lines.length && !stream.destroyed) {
            stream.write(`event: lines\ndata: ${JSON.stringify({ lines })}\n\n`);
          }
        } finally {
          await file.close();
        }
      } catch {
        // Log may be absent during rotation.
      } finally {
        reading = false;
      }
    }, 800);
    const heartbeat = setInterval(() => {
      if (!stream.writableNeedDrain) stream.write(': keepalive\n\n');
    }, 15000);
    stream.once('close', () => {
      clearInterval(timer);
      clearInterval(heartbeat);
    });
  });

  app.get('/api/ops/runtime-flags', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return flagStatus((await readCurrentConfig()).content);
  });

  app.patch('/api/ops/runtime-flags', exclusive(async (req, reply) => {
    if (config.opsMode === 'production' && config.readOnlyProxy) {
      return reply.code(403).send({ error: '只读模式下无法修改开关', readOnlyBlocked: true });
    }
    try {
      return await updateRuntimeFlags(req.body);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  // Config YAML editor, validation, diff & backups
  app.get('/api/ops/config', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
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

  app.put('/api/ops/config', exclusive(async (req, reply) => {
    const body = (req.body || {}) as {
      content?: string;
      baseDigest?: string;
      reloadMode?: 'none' | 'hot' | 'restart';
    };
    if (typeof body.content !== 'string') {
      return reply.code(400).send({ error: '缺少 content 字段' });
    }
    if (typeof body.baseDigest !== 'string') {
      return reply.code(428).send({ error: '缺少配置版本，请先读取最新配置' });
    }
    try {
      const current = await readCurrentConfig();
      if (body.baseDigest !== current.digest) throw new ConfigConflictError();
      return await saveConfigContent(body.content, {
        expected: current.content,
        reloadMode: body.reloadMode || 'hot',
        backupLabel: 'editor',
      });
    } catch (err) {
      if (err instanceof ConfigConflictError) return reply.code(409).send({ error: err.message });
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.get('/api/ops/config/backups', async () => {
    return { backups: await listConfigBackups() };
  });

  app.get('/api/ops/config/backups/:name/diff', async (req, reply) => {
    const { name } = req.params as { name: string };
    try {
      reply.header('Cache-Control', 'no-store');
      return await previewConfigBackup(name);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ops/config/backups/:name/restore', exclusive(async (req, reply) => {
    const { name } = req.params as { name: string };
    const body = (req.body || {}) as { digest?: string; reloadMode?: 'none' | 'hot' | 'restart' };
    if (typeof body.digest !== 'string') return reply.code(428).send({ error: '请先预览备份' });
    try {
      return await restoreConfigBackup(name, body.digest, body.reloadMode || 'hot');
    } catch (err) {
      if (err instanceof ConfigConflictError) return reply.code(409).send({ error: err.message });
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  // Subscriptions management
  app.get('/api/ops/subscriptions', async () => {
    return { subscriptions: await listSubscriptions() };
  });

  app.post('/api/ops/subscriptions', exclusive(async (req, reply) => {
    const body = (req.body || {}) as { name?: string; url?: string };
    try {
      return await addSubscription(body.name || '', body.url || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.put('/api/ops/subscriptions/:id', exclusive(async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as { name?: string; url?: string };
    try {
      return await updateSubscription(id, body.name || '', body.url || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.delete('/api/ops/subscriptions/:id', exclusive(async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await deleteSubscription(id);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.post('/api/ops/subscriptions/preview', exclusive(async (req, reply) => {
    const body = (req.body || {}) as { id?: string; url?: string };
    try {
      return await previewSubscriptionUpdate(body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.post('/api/ops/subscriptions/apply', exclusive(async (req, reply) => {
    const body = (req.body || {}) as {
      id?: string;
      url?: string;
      digest?: string;
      reloadMode?: 'hot' | 'restart' | 'none';
    };
    try {
      return await applySubscriptionUpdate(body, body.reloadMode || 'hot');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.post('/api/ops/route-lab/match', async (req, reply) => {
    const body = (req.body || {}) as {
      domain?: string;
      rules?: RouteRuleInput[];
      ips?: string[];
    };
    if (typeof body.domain !== 'string' || !Array.isArray(body.rules) ||
        body.rules.some((rule) => typeof rule?.type !== 'string' || typeof rule.proxy !== 'string' ||
          (rule.payload != null && typeof rule.payload !== 'string'))) {
      return reply.code(400).send({ error: '缺少 domain 或 rules 参数' });
    }
    return matchRouteLocally(
      body.domain,
      body.rules,
      Array.isArray(body.ips) ? body.ips.filter((x): x is string => typeof x === 'string') : [],
    );
  });

  // Kernel Updater
  app.get('/api/ops/update/check', async (_req, reply) => {
    try {
      return await checkLatestRelease();
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ops/update', async (req, reply) => {
    if (busy) return conflict(reply);
    const { version } = (req.body || {}) as { version?: string };
    if (version !== undefined && (typeof version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(version))) {
      return reply.code(400).send({ error: '非法版本号格式' });
    }
    const current: Job = { id: randomUUID(), listeners: new Set() };
    job = current;
    busy = true;
    void runKernelUpdate((event) => {
      current.latest = event;
      for (const notify of current.listeners) notify(event);
    }, version).finally(() => { busy = false; });
    return reply.code(202).send({ id: current.id });
  });

  // A retrying EventSource only observes the last job, never starts a new one.
  app.get('/api/ops/update/stream', async (req, reply) => {
    const current = job;
    if (!current || (req.query as { id?: string }).id !== current.id) {
      return reply.code(404).send({ error: '未找到更新任务' });
    }
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });
    const send: Listener = (event) => {
      if (stream.destroyed || stream.writableEnded) return;
      stream.write(`event: progress\ndata: ${JSON.stringify(event)}\n\n`);
      if (event.stage === 'done' || event.stage === 'error') stream.end();
    };
    current.listeners.add(send);
    stream.once('close', () => current.listeners.delete(send));
    if (current.latest) send(current.latest);
  });

  app.post('/api/ops/update/rollback', exclusive(async (_req, reply) => {
    try {
      return await rollbackKernelBinary();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  }));
}
