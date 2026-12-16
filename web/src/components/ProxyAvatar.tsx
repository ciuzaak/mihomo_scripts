import React, { useEffect, useState } from 'react';
import { extractNodeEmoji, getTwemojiUrl } from '../lib/format';

interface ProxyAvatarProps {
  name: string;
  icon?: string | null;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const SIZE_MAP = {
  xs: { box: 'w-5 h-5 rounded-md', img: 'w-4 h-4', emoji: 'text-sm' },
  sm: { box: 'w-6 h-6 rounded-lg', img: 'w-5 h-5', emoji: 'text-base' },
  md: { box: 'w-8 h-8 rounded-xl', img: 'w-6 h-6', emoji: 'text-lg' },
};

/**
 * Renders Mihomo proxy/group visual identity:
 * 1. Official Mihomo `icon` image URL (with graceful error fallback)
 * 2. Crisp Twemoji SVG for flag & Unicode emojis (prevents Windows "HK/US" text fallback!)
 * 3. Native emoji text fallback if offline/blocked
 */
export const ProxyAvatar: React.FC<ProxyAvatarProps> = ({
  name,
  icon,
  size = 'sm',
  className = '',
}) => {
  const [iconFailed, setIconFailed] = useState(false);
  const [twemojiFailed, setTwemojiFailed] = useState(false);

  useEffect(() => {
    setIconFailed(false);
  }, [icon]);

  useEffect(() => {
    setTwemojiFailed(false);
  }, [name]);

  const dims = SIZE_MAP[size];
  const validIcon = Boolean(icon && !iconFailed && /^(https?:\/\/|data:image\/)/i.test(icon));

  if (validIcon && icon) {
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 overflow-hidden bg-[var(--bg-subtle)] border border-[var(--border-subtle)] ${dims.box} ${className}`}
      >
        <img
          src={icon}
          alt={name}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setIconFailed(true)}
          className={`${dims.img} object-contain`}
        />
      </span>
    );
  }

  const emoji = extractNodeEmoji(name);
  const twemojiUrl = !twemojiFailed ? getTwemojiUrl(emoji) : null;

  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 select-none bg-[var(--bg-subtle)] ${dims.box} ${className}`}
      aria-hidden="true"
    >
      {twemojiUrl ? (
        <img
          src={twemojiUrl}
          alt={emoji}
          loading="lazy"
          onError={() => setTwemojiFailed(true)}
          className={`${dims.img} object-contain`}
        />
      ) : (
        <span className={`leading-none emoji-font ${dims.emoji}`}>{emoji}</span>
      )}
    </span>
  );
};
