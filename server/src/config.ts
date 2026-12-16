import path from 'node:path';

export type OpsMode = 'sandbox' | 'production';

export interface AppConfig {
  port: number;
  host: string;
  opsMode: OpsMode;
  readOnlyProxy: boolean;
  mihomoApiUrl: string;
  mihomoSecret: string;
  mihomoDir: string;
  mihomoLink: string;
  panelSecret: string;
  webDistDir: string;
}

const rawOpsMode = (process.env.OPS_MODE || 'sandbox').toLowerCase();
const opsMode: OpsMode = rawOpsMode === 'production' ? 'production' : 'sandbox';

const readOnlyProxyEnv = process.env.READ_ONLY_PROXY;
const readOnlyProxy =
  readOnlyProxyEnv !== undefined
    ? readOnlyProxyEnv.toLowerCase() === 'true' || readOnlyProxyEnv === '1'
    : opsMode === 'sandbox';

const defaultMihomoDir =
  opsMode === 'sandbox'
    ? process.env.SANDBOX_DIR || '/tmp/mihomo-sandbox'
    : process.env.MIHOMO_DIR || '/root/mihomo';

export const config: AppConfig = {
  port: Number(process.env.PORT || 9099),
  host: process.env.HOST || '0.0.0.0',
  opsMode,
  readOnlyProxy,
  mihomoApiUrl: (process.env.MIHOMO_API_URL || 'http://127.0.0.1:9090').replace(/\/+$/, ''),
  mihomoSecret: process.env.MIHOMO_SECRET || '',
  mihomoDir: path.resolve(defaultMihomoDir),
  mihomoLink: process.env.MIHOMO_LINK || '',
  panelSecret: process.env.PANEL_SECRET || '',
  webDistDir: path.resolve(
    process.env.WEB_DIST_DIR || path.join(import.meta.dirname, '../../web/dist'),
  ),
};

export function getStudioDataDir(): string {
  return path.join(config.mihomoDir, '.mihomo-studio');
}

export function getBackupsDir(): string {
  return path.join(getStudioDataDir(), 'backups');
}
