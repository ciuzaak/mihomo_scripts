import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { useI18n } from '../lib/i18n';

interface HoldToConfirmProps {
  label: string;
  holdingLabel?: string;
  durationMs?: number;
  variant?: 'danger' | 'warning' | 'primary';
  icon?: React.ReactNode;
  disabled?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  className?: string;
}

const VARIANT_STYLES = {
  danger: {
    base: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/25 hover:bg-rose-500/16',
    fill: 'bg-rose-500/25 dark:bg-rose-500/35',
    ring: '#f43f5e',
  },
  warning: {
    base: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25 hover:bg-amber-500/16',
    fill: 'bg-amber-500/25 dark:bg-amber-500/35',
    ring: '#f59e0b',
  },
  primary: {
    base: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/25 hover:bg-indigo-500/16',
    fill: 'bg-indigo-500/25 dark:bg-indigo-500/35',
    ring: '#6366f1',
  },
};

export const HoldToConfirm: React.FC<HoldToConfirmProps> = ({
  label,
  holdingLabel,
  durationMs = 1100,
  variant = 'danger',
  icon,
  disabled = false,
  loading = false,
  onConfirm,
  className = '',
}) => {
  const { t } = useI18n();
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const firedRef = useRef(false);

  const stopHolding = () => {
    setHolding(false);
    setProgress(0);
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const startHolding = () => {
    if (disabled || loading) return;
    firedRef.current = false;
    setHolding(true);
    startRef.current = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startRef.current;
      const pct = Math.min(1, elapsed / durationMs);
      setProgress(pct);
      if (pct >= 1) {
        if (!firedRef.current) {
          firedRef.current = true;
          stopHolding();
          void onConfirm();
        }
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const styles = VARIANT_STYLES[variant];
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);

  return (
    <motion.button
      type="button"
      disabled={disabled || loading}
      onPointerDown={startHolding}
      onPointerUp={stopHolding}
      onPointerLeave={stopHolding}
      onPointerCancel={stopHolding}
      whileTap={disabled || loading ? undefined : { scale: 0.97 }}
      className={`relative overflow-hidden select-none inline-flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${styles.base} ${className}`}
      title={t('hold.tip', { sec: (durationMs / 1000).toFixed(1) })}
    >
      <span
        className={`pointer-events-none absolute inset-y-0 left-0 ${styles.fill}`}
        style={{ width: `${progress * 100}%` }}
      />

      <span className="relative z-10 flex items-center gap-2">
        {holding ? (
          <svg width="18" height="18" viewBox="0 0 20 20" className="-rotate-90 shrink-0">
            <circle
              cx="10"
              cy="10"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="2.4"
            />
            <circle
              cx="10"
              cy="10"
              r={radius}
              fill="none"
              stroke={styles.ring}
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
        ) : (
          icon && <span className="shrink-0">{icon}</span>
        )}
        <span>{loading ? t('hold.running') : holding ? (holdingLabel || t('hold.default')) : label}</span>
      </span>
    </motion.button>
  );
};
