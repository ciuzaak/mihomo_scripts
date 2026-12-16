import { translate, type Lang } from './i18n';

export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1));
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

export function formatRelativeTime(iso: string | null | undefined, lang: Lang = 'zh'): string {
  if (!iso) return translate(lang, 'fmt.never');
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return translate(lang, 'fmt.secAgo', { n: diffSec });
  if (diffSec < 3600) return translate(lang, 'fmt.minAgo', { n: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return translate(lang, 'fmt.hourAgo', { n: Math.floor(diffSec / 3600) });
  return translate(lang, 'fmt.dayAgo', { n: Math.floor(diffSec / 86400) });
}

export function formatExpireDays(expireUnix: number | null | undefined, lang: Lang = 'zh'): string {
  if (!expireUnix) return translate(lang, 'fmt.noExpire');
  const ms = expireUnix > 1e12 ? expireUnix : expireUnix * 1000;
  const diffDays = Math.ceil((ms - Date.now()) / (1000 * 86400));
  if (diffDays < 0) return translate(lang, 'fmt.expired');
  if (diffDays === 0) return translate(lang, 'fmt.expireToday');
  return translate(lang, 'fmt.expireDays', { n: diffDays });
}

export function getLatencyColor(
  delay: number | null | undefined,
  lang: Lang = 'zh',
): {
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
      label: translate(lang, 'fmt.timeout'),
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

// Matches regional indicator flag pairs or pictographic emojis (with optional variation selector)
const LEADING_EMOJI_RE =
  /^((?:[\u{1F1E6}-\u{1F1FF}]{2})|(?:[\p{Extended_Pictographic}\u{2600}-\u{27BF}](?:\uFE0F|\u200D[\p{Extended_Pictographic}])*))\s*/u;

const ANY_EMOJI_RE =
  /(?:[\u{1F1E6}-\u{1F1FF}]{2})|(?:[\p{Extended_Pictographic}](?:\uFE0F|\u200D[\p{Extended_Pictographic}])*)/u;

/**
 * Strips leading emoji from a proxy name so it isn't duplicated next to <ProxyAvatar />.
 */
export function stripLeadingEmoji(name: string): string {
  const stripped = name.replace(LEADING_EMOJI_RE, '').trim();
  return stripped || name;
}

export function extractNodeEmoji(name: string): string {
  const match = name.match(ANY_EMOJI_RE);
  if (match) return match[0];

  const lower = name.toLowerCase();
  if (/香港|hong\s*kong|\bhk\b/.test(lower)) return '🇭🇰';
  if (/日本|东京|大阪|japan|\bjp\b|tokyo|osaka/.test(lower)) return '🇯🇵';
  if (/新加坡|狮城|singapore|\bsg\b/.test(lower)) return '🇸🇬';
  if (/美国|洛杉矶|硅谷|西雅图|united\s*states|\bus\b|\busa\b|america/.test(lower)) return '🇺🇸';
  if (/台湾|台北|taiwan|\btw\b/.test(lower)) return '🇹🇼';
  if (/韩国|首尔|korea|\bkr\b|seoul/.test(lower)) return '🇰🇷';
  if (/英国|伦敦|\buk\b|britain|london|england/.test(lower)) return '🇬🇧';
  if (/德国|法兰克福|germany|\bde\b|frankfurt/.test(lower)) return '🇩🇪';
  if (/加拿大|canada|\bca\b|toronto|vancouver/.test(lower)) return '🇨🇦';
  if (/澳洲|澳大利亚|australia|\bau\b|sydney/.test(lower)) return '🇦🇺';
  if (/法国|france|\bfr\b|paris/.test(lower)) return '🇫🇷';
  if (/荷兰|netherlands|\bnl\b|amsterdam/.test(lower)) return '🇳🇱';
  if (/俄罗斯|russia|\bru\b|moscow/.test(lower)) return '🇷🇺';
  if (/印度|india|\bin\b|mumbai/.test(lower)) return '🇮🇳';
  if (/土耳其|turkey|\btr\b|istanbul/.test(lower)) return '🇹🇷';
  if (/阿根廷|argentina|\bar\b/.test(lower)) return '🇦🇷';
  if (/巴西|brazil|\bbr\b/.test(lower)) return '🇧🇷';
  if (/阿联酋|迪拜|emirates|\bae\b|dubai/.test(lower)) return '🇦🇪';
  if (/direct|直连|国内|中国/.test(lower)) return '⚡';
  if (/reject|拦截|广告|adblock/.test(lower)) return '🛡️';
  if (/auto|自动|故障|fallback|url-?test/.test(lower)) return '🧭';
  if (/openai|chatgpt|claude|gemini|\bai\b/.test(lower)) return '🤖';
  if (/netflix|disney|hbo|youtube|bilibili|spotify|media|流媒体|视频/.test(lower)) return '🎬';
  if (/game|游戏|steam|xbox|playstation/.test(lower)) return '🎮';
  if (/apple|icloud/.test(lower)) return '🍎';
  if (/google/.test(lower)) return '🔍';
  if (/telegram|\btg\b/.test(lower)) return '✈️';
  if (/microsoft|onedrive|office/.test(lower)) return '🪟';
  if (/paypal|finance|bank|金融/.test(lower)) return '💳';
  if (/global|proxy|节点|代理/.test(lower)) return '🚀';
  return '🌐';
}

/**
 * Converts a Unicode emoji (especially regional flag pairs) into a crisp Twemoji SVG URL.
 */
export function getTwemojiUrl(emoji: string): string | null {
  const codepoints: string[] = [];
  for (const ch of Array.from(emoji)) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp === 0xfe0f) continue;
    codepoints.push(cp.toString(16));
  }
  if (codepoints.length === 0) return null;
  return `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${codepoints.join('-')}.svg`;
}

export function getLatestDelay(history?: Array<{ delay: number }>): number | null {
  if (!history || history.length === 0) return null;
  return history[history.length - 1].delay;
}
