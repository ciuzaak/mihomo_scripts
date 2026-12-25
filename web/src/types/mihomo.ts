export type NavView = 'overview' | 'proxies' | 'connections' | 'rules' | 'logs' | 'ops';

export type ProxyMode = 'rule' | 'global' | 'direct';

export interface AuthStatus {
  instanceId: string;
  enabled: boolean;
  authenticated: boolean;
  opsMode: 'sandbox' | 'production';
  readOnlyProxy: boolean;
  mihomoApiUrl: string;
  mihomoDir: string;
}

export interface MihomoVersion {
  version: string;
  meta?: boolean;
  premium?: boolean;
}

export interface MihomoConfig {
  port: number;
  'socks-port': number;
  'redir-port'?: number;
  'tproxy-port'?: number;
  'mixed-port'?: number;
  'allow-lan': boolean;
  'bind-address'?: string;
  mode: string;
  'log-level': string;
  ipv6: boolean;
  'unified-delay'?: boolean;
  'tcp-concurrent'?: boolean;
  tun?: {
    enable?: boolean;
    stack?: string;
    device?: string;
  };
  sniffer?: {
    enable?: boolean;
  };
  sniffing?: boolean;
  'find-process-mode'?: string;
  'interface-name'?: string;
  'global-client-fingerprint'?: string;
}

export interface DelayHistoryItem {
  time: string;
  delay: number;
}

export interface ProxyNode {
  name: string;
  type: string;
  udp?: boolean;
  xudp?: boolean;
  tfo?: boolean;
  alive?: boolean;
  now?: string;
  fixed?: string;
  all?: string[];
  hidden?: boolean;
  icon?: string;
  history?: DelayHistoryItem[];
  extra?: Record<string, { alive: boolean; history: DelayHistoryItem[] }>;
}

export interface ProxiesResponse {
  proxies: Record<string, ProxyNode>;
}

export interface SubscriptionInfo {
  Upload?: number;
  Download?: number;
  Total?: number;
  Expire?: number;
}

export interface ProxyProvider {
  name: string;
  type: string;
  vehicleType: string;
  proxies: ProxyNode[];
  updatedAt?: string;
  subscriptionInfo?: SubscriptionInfo;
}

export interface ProxyProvidersResponse {
  providers: Record<string, ProxyProvider>;
}

export interface ConnectionMetadata {
  network: string;
  type: string;
  sourceIP: string;
  destinationIP: string;
  sourcePort: string;
  destinationPort: string;
  host: string;
  dnsMode?: string;
  process?: string;
  processPath?: string;
  sniffHost?: string;
  remoteDestination?: string;
  inboundName?: string;
  inboundIP?: string;
  inboundPort?: string;
}

export interface ConnectionItem {
  id: string;
  metadata: ConnectionMetadata;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
  // Computed client-side speed delta
  uploadSpeed?: number;
  downloadSpeed?: number;
}

export interface ConnectionsPayload {
  downloadTotal: number;
  uploadTotal: number;
  connections: ConnectionItem[] | null;
  memory?: number;
}

export interface RuleItem {
  index?: number;
  extra?: { disabled?: boolean };
  type: string;
  payload: string;
  proxy: string;
  size?: number;
  disabled?: boolean;
}

export interface RouteMatchResult {
  domain: string;
  matchedRule: RuleItem | null;
  matchedSubRule: string | null;
  unresolvedBeforeMatch: RuleItem[];
  confidence: 'exact' | 'possible-earlier-dynamic' | 'unresolved';
}

export interface RuleProvider {
  name: string;
  type: string;
  vehicleType: string;
  behavior: string;
  ruleCount: number;
  updatedAt?: string;
  format?: string;
}

export interface DnsQueryResponse {
  Status: number;
  Question?: Array<{ Name: string; Qtype: number }>;
  Answer?: Array<{ name: string; type: number; TTL: number; data: string }>;
}

export interface LogEntry {
  id: number;
  type: 'debug' | 'info' | 'warning' | 'error';
  payload: string;
  time: string;
}

export interface TrafficPoint {
  ts: number;
  up: number;
  down: number;
}

export interface DataFileInfo {
  name: string;
  exists: boolean;
  size: number;
  mtime: string | null;
  fileCount?: number;
}

export interface ProcessStatus {
  running: boolean;
  pid: number | null;
  pids: number[];
  uptimeSec: number | null;
  rssBytes: number | null;
  version: string;
  opsMode: 'sandbox' | 'production';
  readOnlyProxy: boolean;
  mihomoDir: string;
  hasBackupBinary: boolean;
  cacheFiles: {
    ruleProvider: boolean;
    rulesDir?: boolean;
    asnMmdb: boolean;
    countryMmdb?: boolean;
    geoipMetadb: boolean;
    cacheDb: boolean;
  };
  dataFiles?: DataFileInfo[];
}

export interface OpsSubscription {
  id: string;
  name: string;
  url: string;
  maskedUrl: string;
  fromEnv?: boolean;
  lastUpdated: string | null;
  lastError: string | null;
  userInfo: {
    upload: number;
    download: number;
    total: number;
    expire: number | null;
  } | null;
}

export interface ConfigBackup {
  name: string;
  size: number;
  mtime: string;
  isPrimaryBackup: boolean;
}

export interface ReleaseCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl: string;
  arch: string;
  opsMode: string;
}

export interface UpdateProgressEvent {
  stage: 'checking' | 'downloading' | 'extracting' | 'installing' | 'restarting' | 'done' | 'error';
  percent: number;
  message: string;
  bytesDownloaded?: number;
  bytesTotal?: number;
  version?: string;
}
