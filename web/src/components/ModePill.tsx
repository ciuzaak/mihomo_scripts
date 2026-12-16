import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Compass, Globe, Zap } from 'lucide-react';
import { mihomoApi } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { ProxyMode } from '../types/mihomo';

const MODES: Array<{
  id: ProxyMode;
  label: string;
  icon: React.ReactNode;
  activeClass: string;
}> = [
  {
    id: 'rule',
    label: '规则',
    icon: <Compass className="w-3.5 h-3.5" />,
    activeClass: 'bg-indigo-500 text-white shadow-md shadow-indigo-500/30',
  },
  {
    id: 'global',
    label: '全局',
    icon: <Globe className="w-3.5 h-3.5" />,
    activeClass: 'bg-amber-500 text-white shadow-md shadow-amber-500/30',
  },
  {
    id: 'direct',
    label: '直连',
    icon: <Zap className="w-3.5 h-3.5" />,
    activeClass: 'bg-emerald-500 text-white shadow-md shadow-emerald-500/30',
  },
];

export const ModePill: React.FC = () => {
  const { proxyMode, setProxyMode, pushToast } = useAppStore();
  const [switching, setSwitching] = useState(false);

  const handleSelect = async (mode: ProxyMode) => {
    if (mode === proxyMode || switching) return;
    setSwitching(true);
    try {
      await mihomoApi.patchConfigs({ mode });
      setProxyMode(mode);
      pushToast({ kind: 'success', title: `代理模式已切换为「${MODES.find((m) => m.id === mode)?.label}」` });
    } catch (err) {
      pushToast({
        kind: 'warning',
        title: '无法切换代理模式',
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
      aria-label="代理模式"
    >
      {MODES.map((m) => {
        const active = proxyMode === m.id;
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
              <span>{m.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
};
