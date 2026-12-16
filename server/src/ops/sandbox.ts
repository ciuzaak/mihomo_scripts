import fs from 'node:fs/promises';
import path from 'node:path';
import { config, getBackupsDir, getStudioDataDir } from '../config.js';

const SAMPLE_CONFIG = `port: 17890
socks-port: 17891
allow-lan: false
mode: rule
log-level: info
unified-delay: true
tcp-concurrent: true
external-controller: '127.0.0.1:19090'

dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query

proxies:
  - name: "🇭🇰 Hong Kong 01"
    type: vless
    server: hk01.sandbox.local
    port: 443
    uuid: 00000000-0000-4000-8000-000000000001
  - name: "🇯🇵 Tokyo 01"
    type: trojan
    server: jp01.sandbox.local
    port: 443
    password: sandbox-password
  - name: "🇸🇬 Singapore 01"
    type: hysteria2
    server: sg01.sandbox.local
    port: 443
    password: sandbox-password

proxy-groups:
  - name: Proxy
    type: select
    proxies:
      - Auto
      - 🇭🇰 Hong Kong 01
      - 🇯🇵 Tokyo 01
      - 🇸🇬 Singapore 01
      - DIRECT
  - name: Auto
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - 🇭🇰 Hong Kong 01
      - 🇯🇵 Tokyo 01
      - 🇸🇬 Singapore 01

rules:
  - DOMAIN-SUFFIX,github.com,Proxy
  - DOMAIN-SUFFIX,google.com,Proxy
  - DOMAIN-SUFFIX,cn,DIRECT
  - GEOIP,LAN,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,Proxy
`;

export function buildMockMihomoBinary(version: string): string {
  return `#!/bin/bash
if [[ "$1" == "-v" ]]; then
  echo "Mihomo Meta ${version} linux amd64 with go1.26.11 (Sandbox Mock)"
  exit 0
fi
echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Start initial configuration in progress\\""
echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Mihomo ${version} listening in sandbox mode\\""
trap 'echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Graceful shutdown\\""; exit 0' TERM INT
while true; do
  sleep 15
  echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Heartbeat ok (pid=$$)\\""
done
`;
}

export async function ensureSandboxInitialized(): Promise<void> {
  if (config.opsMode !== 'sandbox') return;

  await fs.mkdir(config.mihomoDir, { recursive: true });
  await fs.mkdir(getStudioDataDir(), { recursive: true });
  await fs.mkdir(getBackupsDir(), { recursive: true });
  await fs.mkdir(path.join(config.mihomoDir, 'rule_provider'), { recursive: true });

  const configPath = path.join(config.mihomoDir, 'config.yaml');
  try {
    await fs.access(configPath);
  } catch {
    await fs.writeFile(configPath, SAMPLE_CONFIG, 'utf8');
  }

  const binPath = path.join(config.mihomoDir, 'mihomo');
  try {
    await fs.access(binPath);
  } catch {
    await fs.writeFile(binPath, buildMockMihomoBinary('v1.19.30'), { mode: 0o755 });
  }

  const logPath = path.join(config.mihomoDir, 'runtime.log');
  try {
    await fs.access(logPath);
  } catch {
    const now = new Date().toISOString();
    await fs.writeFile(
      logPath,
      [
        `time="${now}" level=info msg="[Sandbox] Initialized isolated Mihomo sandbox at ${config.mihomoDir}"`,
        `time="${now}" level=info msg="[Sandbox] Real /root/mihomo instance is completely untouched"`,
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // Create dummy cache files if missing so flush cache can be tested cleanly
  const dummyFiles = [
    path.join(config.mihomoDir, 'rule_provider', 'sandbox-rules.yaml'),
    path.join(config.mihomoDir, 'ASN.mmdb'),
    path.join(config.mihomoDir, 'geoip.metadb'),
  ];
  for (const file of dummyFiles) {
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, '# sandbox dummy cache file\n', 'utf8');
    }
  }
}
