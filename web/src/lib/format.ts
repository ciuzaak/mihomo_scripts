export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`;
}

export function formatSpeed(bytesPerSec: number | null | undefined): string {
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '--';
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '从未';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export function formatExpireDays(expireUnix: number | null | undefined): string {
  if (!expireUnix) return '长期有效';
  const ms = expireUnix > 1e12 ? expireUnix : expireUnix * 1000;
  const diffDays = Math.ceil((ms - Date.now()) / (1000 * 86400));
  if (diffDays < 0) return '已过期';
  if (diffDays === 0) return '今日到期';
  return `剩余 ${diffDays} 天`;
}

export function getLatencyColor(delay: number | null | undefined): {
  text: string;
  bg: string;
  dot: string;
  label: string;
} {
  if (delay === null || delay === undefined) {
    return {
      text: 'text-[var(--text-muted)]',
      bg: 'bg-[var(--bg-subtle)]',
      dot: 'bg-slate-400',
      label: '--',
    };
  }
  if (delay <= 0) {
    return {
      text: 'text-rose-500 dark:text-rose-400',
      bg: 'bg-rose-500/10',
      dot: 'bg-rose-500',
      label: '超时',
    };
  }
  if (delay < 120) {
    return {
      text: 'text-emerald-600 dark:text-emerald-400',
      bg: 'bg-emerald-500/12',
      dot: 'bg-emerald-500',
      label: `${delay} ms`,
    };
  }
  if (delay < 300) {
    return {
      text: 'text-amber-600 dark:text-amber-400',
      bg: 'bg-amber-500/12',
      dot: 'bg-amber-500',
      label: `${delay} ms`,
    };
  }
  return {
    text: 'text-rose-600 dark:text-rose-400',
    bg: 'bg-rose-500/12',
    dot: 'bg-rose-500',
    label: `${delay} ms`,
  };
}

export function extractNodeFlag(name: string): string {
  const flagMatch = name.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u);
  if (flagMatch) return flagMatch[0];
  const lower = name.toLowerCase();
  if (/香港|hong\s*kong|\bhk\b/.test(lower)) return '🇭🇰';
  if (/日本|东京|大阪|japan|\bjp\b|tokyo/.test(lower)) return '🇯🇵';
  if (/新加坡|狮城|singapore|\bsg\b/.test(lower)) return '🇸🇬';
  if (/美国|洛杉矶|硅谷|西雅图|united\s*states|\bus\b|\busa\b/.test(lower)) return '🇺🇸';
  if (/台湾|台北|taiwan|\btw\b/.test(lower)) return '🇹🇼';
  if (/韩国|首尔|korea|\bkr\b/.test(lower)) return '🇰🇷';
  if (/英国|伦敦|uk|britain|london/.test(lower)) return '🇬🇧';
  if (/德国|法兰克福|germany|\bde\b/.test(lower)) return '🇩🇪';
  if (/加拿大|canada|\bca\b/.test(lower)) return '🇨🇦';
  if (/澳洲|澳大利亚|australia|\bau\b/.test(lower)) return '🇦🇺';
  if (/法国|france|\bfr\b/.test(lower)) return '🇫🇷';
  if (/荷兰|netherlands|\bnl\b/.test(lower)) return '🇳🇱';
  if (/direct|直连/.test(lower)) return '⚡';
  if (/reject|拦截|广告/.test(lower)) return '🛡️';
  if (/auto|自动|故障|fallback/.test(lower)) return '🧭';
  return '🌐';
}

export function getLatestDelay(history?: Array<{ delay: number }>): number | null {
  if (!history || history.length === 0) return null;
  return history[history.length - 1].delay;
}
