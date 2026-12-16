// CLI adapter for sub_mhm.sh. Use the same validation, overrides and recovery
// as Studio. Do not fall back to the legacy global restart after an error.
import fs from 'node:fs/promises';
import { readCurrentConfig, saveConfigContent } from './ops/configFile.js';
import { planSubscription } from './ops/runtimeFlags.js';

async function run() {
  if (!process.argv[2] || !process.env.MIHOMO_DIR || process.env.OPS_MODE !== 'production') {
    throw new Error('缺少订阅文件或 Mihomo 目录');
  }
  const current = await readCurrentConfig();
  const plan = await planSubscription(await fs.readFile(process.argv[2], 'utf8'));
  const result = await saveConfigContent(plan.content, {
    prefs: plan.prefs, expected: current.content, reloadMode: 'restart', backupLabel: 'sub-cli',
  });
  console.log(result.reloadMessage);
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
