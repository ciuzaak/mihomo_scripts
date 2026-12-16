import type { ProxyNode } from '../types/mihomo';

// A node called Proxy is not necessarily a selectable group.
export function primarySelector(proxies: Record<string, ProxyNode>) {
  const selectors = Object.values(proxies).filter((p) =>
    p.type === 'Selector' && !p.hidden && p.name !== 'GLOBAL' && p.all?.length,
  );
  return selectors.find((p) => p.name === 'Proxy') ?? selectors[0];
}

const fixedPolicies = new Set(['DIRECT', 'REJECT', 'REJECT-DROP']);
const groupTypes = new Set(['selector', 'urltest', 'fallback', 'loadbalance', 'relay', 'smart']);

// Matching a policy does not prove where its chain ends. Preserve even a
// partial chain, but require a known terminal before claiming an exit.
export function tracePolicy(policy: string | undefined, proxies: Record<string, ProxyNode>) {
  const seen = new Set<string>();
  let current = policy;
  let complete = false;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (fixedPolicies.has(current)) {
      complete = true;
      break;
    }
    if (!Object.hasOwn(proxies, current)) break;
    const node: ProxyNode = proxies[current];
    const type = node.type.toLowerCase();
    if (!type || type === 'pass' || type === 'loadbalance' || type === 'relay') break;
    if (!node.now) {
      complete = !node.all && !groupTypes.has(type);
      break;
    }
    current = node.now;
  }
  return { resolvedChain: Array.from(seen), exitKnown: complete };
}
