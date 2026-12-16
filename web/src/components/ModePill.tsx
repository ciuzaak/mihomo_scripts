import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Compass, Globe, Zap } from 'lucide-react';
import { mihomoApi } from '../lib/api';
import { useI18n, type MessageKey } from '../lib/i18n';
import { useAppStore } from '../store/useAppStore';
import type { ProxyMode } from '../types/mihomo';

const MODES: Array<{
  id: ProxyMode;
  labelKey: MessageKey;
  icon: React.ReactNode;
  activeClass: string;
}> = [
  {
    id: 'rule',
    labelKey: 'mode.rule',
    icon: <Compass className="w-3.5 h-3.5" />,
    activeClass: 'bg-indigo-500 text-white shadow-md shadow-indigo-500/30',
  },
  {
    id: 'global',
    labelKey: 'mode.global',
    icon: <Globe className="w-3.5 h-3.5" />,
    activeClass: 'bg-amber-500 text-white shadow-md shadow-amber-500/30',
  },
  {
    id: 'direct',
    labelKey: 'mode.direct',
    icon: <Zap className="w-3.5 h-3.5" />,
    activeClass: 'bg-emerald-500 text-white shadow-md shadow-emerald-500/30',
  },
];

export const ModePill: React.FC = () => {
  const { proxyMode, modeStale, setProxyMode, pushToast } = useAppStore();
  const { t } = useI18n();
  const [switching, setSwitching] = useState(false);

  const handleSelect = async (mode: ProxyMode) => {
    if ((!modeStale && mode === proxyMode) || switching) return;
    setSwitching(true);
    try {
      await mihomoApi.patchConfigs({ mode });
      setProxyMode(mode);
      const item = MODES.find((m) => m.id === mode);
      pushToast({ kind: 'success', title: t('mode.switched', { mode: item ? t(item.labelKey) : mode }) });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: t('mode.failed'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div
      className="inline-flex items-center p-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
      role="radiogroup"
      aria-label={t('mode.label')}
    >
      {modeStale && <span role="status" className="px-2 text-xs text-amber-600">{t('mode.unknown')}</span>}
      {MODES.map((m) => {
        const active = !modeStale && proxyMode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            disabled={switching}
            onClick={() => handleSelect(m.id)}
            className={`relative px-3 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              active ? 'text-white' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {active && (
              <motion.span
                layoutId="mode-pill-active"
                transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                className={`absolute inset-0 rounded-full ${m.activeClass}`}
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              {m.icon}
              <span>{t(m.labelKey)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
};
