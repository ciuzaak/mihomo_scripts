// CLI adapter for sub_mhm.sh. Uses the same validation, overrides and recovery
// as Studio. Prefers zero-downtime API hot-reload when reachable, falling back
// to safe cold restart (or forced restart when --restart is passed).
import fs from 'node:fs/promises';
import { config } from './config.js';
import { readCurrentConfig, saveConfigContent } from './ops/configFile.js';
import { planSubscription } from './ops/runtimeFlags.js';

async function isApiReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${config.mihomoApiUrl}/version`, {
      redirect: 'error',
      headers: config.mihomoSecret ? { Authorization: `Bearer ${config.mihomoSecret}` } : {},
      signal: AbortSignal.timeout(1500),
    });
    return res.status === 200 && typeof (await res.json() as { version?: string }).version === 'string';
  } catch {
    return false;
  }
}

async function run() {
  const args = process.argv.slice(2);
  const forceRestart = args.includes('--restart');
  const candidate = args.find((a) => !a.startsWith('-'));
  if (!candidate || !process.env.MIHOMO_DIR || process.env.OPS_MODE !== 'production') {
    throw new Error('缺少订阅文件或 Mihomo 目录');
  }
  const reloadMode: 'hot' | 'restart' = !forceRestart && (await isApiReachable()) ? 'hot' : 'restart';
  const current = await readCurrentConfig();
  const plan = await planSubscription(await fs.readFile(candidate, 'utf8'));
  const result = await saveConfigContent(plan.content, {
    prefs: plan.prefs,
    expected: current.content,
    reloadMode,
    backupLabel: 'sub-cli',
  });
  console.log(result.reloadMessage || '已更新 config.yaml');
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
