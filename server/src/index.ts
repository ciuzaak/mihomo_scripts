import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { registerAuthRoutes } from './auth.js';
import { config } from './config.js';
import { ensureSandboxInitialized } from './ops/sandbox.js';
import { registerMihomoProxy } from './proxy.js';
import { registerOpsRoutes } from './routes/opsRoutes.js';

async function main() {
  await ensureSandboxInitialized();

  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
    },
    bodyLimit: 16 * 1024 * 1024, // 16MB for large config.yaml files
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await app.register(websocket);

  app.get('/api/health', async () => ({
    ok: true,
    opsMode: config.opsMode,
    readOnlyProxy: config.readOnlyProxy,
    timestamp: new Date().toISOString(),
  }));

  registerAuthRoutes(app);
  registerMihomoProxy(app);
  registerOpsRoutes(app);

  // Serve built frontend static assets if present
  if (fs.existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/mihomo')) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      const indexHtml = path.join(config.webDistDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Frontend not built yet' });
    });
  }

  await app.listen({ port: config.port, host: config.host });

  app.log.info(
    {
      port: config.port,
      opsMode: config.opsMode,
      readOnlyProxy: config.readOnlyProxy,
      mihomoApiUrl: config.mihomoApiUrl,
      mihomoDir: config.mihomoDir,
      authEnabled: Boolean(config.panelSecret),
    },
    'Mihomo Studio server started',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
