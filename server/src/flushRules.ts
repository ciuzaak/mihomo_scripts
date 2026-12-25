import { flushRuleCache } from './ops/ruleCache.js';

if (!process.env.MIHOMO_DIR) throw new Error('Missing MIHOMO_DIR');
for (const file of await flushRuleCache(process.env.MIHOMO_DIR)) {
  console.log(`Flushed HTTP rule cache: ${file}`);
}
