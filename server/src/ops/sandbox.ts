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
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('非法沙箱版本');
  return `#!/bin/bash
if [[ "$1" == "-v" ]]; then
  echo "Mihomo Meta ${version} linux amd64 with go1.26.11 (Sandbox Mock)"
  exit 0
fi
echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Start initial configuration in progress\\""
echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Mihomo ${version} listening in sandbox mode\\""
trap 'kill "$!" 2>/dev/null || true; echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Graceful shutdown\\""; exit 0' TERM INT
while true; do
  sleep 15 &
  wait $!
  echo "time=\\"$(date -Iseconds)\\" level=info msg=\\"[Sandbox] Heartbeat ok (pid=$$)\\""
done
`;
}

async function privateDirectory(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || (process.getuid && (await fs.realpath(dir)) !== dir) ||
      (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077) !== 0))) {
    throw new Error(`沙箱目录必须由当前用户独占且不能为符号链接 (0700): ${dir}`);
  }
}

async function checkFile(file: string): Promise<void> {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.nlink !== 1 ||
      (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o022) !== 0))) {
    throw new Error(`不可信的沙箱文件: ${file}`);
  }
}

export async function mockVersion(file: string): Promise<string> {
  await checkFile(file);
  const text = await fs.readFile(file, 'utf8');
  const version = text.match(/Mihomo Meta (v\d+\.\d+\.\d+) /)?.[1];
  if (!version || text !== buildMockMihomoBinary(version)) {
    throw new Error('拒绝执行非 Studio 生成的沙箱程序');
  }
  return version;
}

async function seed(file: string, content: string, mode = 0o600) {
  try {
    await fs.writeFile(file, content, { mode, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    await checkFile(file);
  }
}

export async function ensureSandboxInitialized(): Promise<void> {
  if (config.opsMode !== 'sandbox') return;
  const dir = config.mihomoDir;
  // Refuse symlinked or replaceable parents before creating any sandbox files.
  if (process.getuid) {
    for (let parent = path.dirname(dir); parent !== '/'; parent = path.dirname(parent)) {
      const st = await fs.lstat(parent).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (st && (!st.isDirectory() || ![0, process.getuid()].includes(st.uid) ||
          ((st.mode & 0o022) !== 0 && !(st.mode & 0o1000)))) {
        throw new Error(`不可信的沙箱父目录: ${parent}`);
      }
    }
  }
  await privateDirectory(dir);
  const bin = path.join(dir, 'mihomo');
  await seed(bin, buildMockMihomoBinary('v1.19.30'), 0o700);
  await mockVersion(bin);
  await privateDirectory(getStudioDataDir());
  await privateDirectory(getBackupsDir());
  await privateDirectory(path.join(dir, 'rule_provider'));
  await seed(path.join(dir, 'config.yaml'), SAMPLE_CONFIG);
  await seed(path.join(dir, 'runtime.log'),
    `time="${new Date().toISOString()}" level=info msg="[Sandbox] Initialized at ${dir}"\n`);
  for (const file of ['rule_provider/sandbox-rules.yaml', 'ASN.mmdb', 'geoip.metadb']) {
    await seed(path.join(dir, file), '# sandbox dummy cache file\n');
  }
}
