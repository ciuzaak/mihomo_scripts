import React, { useEffect, useRef } from 'react';
import { formatSpeed, stripLeadingEmoji } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProxyMode } from '../types/mihomo';
import { ProxyAvatar } from './ProxyAvatar';

interface TrafficTopologyProps {
  mode: ProxyMode;
  upSpeed: number;
  downSpeed: number;
  activeGroup: string;
  activeGroupIcon?: string | null;
  activeNode: string;
  activeNodeIcon?: string | null;
  activeConnections: number;
  theme: 'light' | 'dark';
}

interface Particle {
  t: number;
  speed: number;
  lane: 0 | 1;
  size: number;
  alpha: number;
}

export const TrafficTopology: React.FC<TrafficTopologyProps> = ({
  mode,
  upSpeed,
  downSpeed,
  activeGroup,
  activeGroupIcon,
  activeNode,
  activeNodeIcon,
  activeConnections,
  theme,
}) => {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({ mode, upSpeed, downSpeed, theme });
  stateRef.current = { mode, upSpeed, downSpeed, theme };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const particles: Particle[] = Array.from({ length: 28 }, (_, idx) => ({
      t: Math.random(),
      speed: 0.002 + Math.random() * 0.003,
      lane: idx % 2 === 0 ? 0 : 1,
      size: 2 + Math.random() * 2,
      alpha: 0.45 + Math.random() * 0.55,
    }));

    let raf = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const evalCubic = (
      p0: [number, number],
      p1: [number, number],
      p2: [number, number],
      p3: [number, number],
      tVal: number,
    ): [number, number] => {
      const u = 1 - tVal;
      const tt = tVal * tVal;
      const uu = u * u;
      const uuu = uu * u;
      const ttt = tt * tVal;
      return [
        uuu * p0[0] + 3 * uu * tVal * p1[0] + 3 * u * tt * p2[0] + ttt * p3[0],
        uuu * p0[1] + 3 * uu * tVal * p1[1] + 3 * u * tt * p2[1] + ttt * p3[1],
      ];
    };

    const draw = () => {
      const { mode: curMode, upSpeed: up, downSpeed: down, theme: curTheme } = stateRef.current;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) {
        raf = requestAnimationFrame(draw);
        return;
      }

      ctx.clearRect(0, 0, w, h);
      const isDark = curTheme === 'dark';

      const primaryColor =
        curMode === 'direct' ? '#10b981' : curMode === 'global' ? '#f59e0b' : '#6366f1';
      const secondaryColor =
        curMode === 'direct' ? '#14b8a6' : curMode === 'global' ? '#fb7185' : '#06b6d4';

      const cy = h * 0.5;
      const nodes: Array<[number, number]> =
        curMode === 'direct'
          ? [
              [w * 0.16, cy],
              [w * 0.5, cy],
              [w * 0.84, cy],
            ]
          : [
              [w * 0.125, cy],
              [w * 0.375, cy],
              [w * 0.625, cy],
              [w * 0.875, cy],
            ];

      for (let i = 0; i < nodes.length - 1; i++) {
        // In Rule mode aggregate traffic ends at the rules engine.
        // The group and its selected node form a separate, static pair.
        if (curMode === 'rule' && i === 1) continue;
        const a = nodes[i];
        const b = nodes[i + 1];
        const midX = (a[0] + b[0]) / 2;

        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.bezierCurveTo(midX, a[1] - 28, midX, b[1] - 28, b[0], b[1]);
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.16)' : 'rgba(15,23,42,0.09)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.bezierCurveTo(midX, a[1] + 28, midX, b[1] + 28, b[0], b[1]);
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.07)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      const downBoost = 1 + Math.min(4.2, Math.log10(Math.max(1, down / 1024 + 1)) * 1.4);
      const upBoost = 1 + Math.min(3.5, Math.log10(Math.max(1, up / 1024 + 1)) * 1.3);

      const segCount = curMode === 'rule' ? 1 : nodes.length - 1;
      for (const p of particles) {
        const boost = p.lane === 0 ? downBoost : upBoost;
        p.t = (p.t + p.speed * boost) % 1;

        const progress = p.lane === 0 ? 1 - p.t : p.t;
        const scaled = progress * segCount;
        const segIdx = Math.min(segCount - 1, Math.floor(scaled));
        const localT = scaled - segIdx;

        const a = nodes[segIdx];
        const b = nodes[segIdx + 1];
        const midX = (a[0] + b[0]) / 2;
        const offset = p.lane === 0 ? -28 : 28;
        const [px, py] = evalCubic(a, [midX, a[1] + offset], [midX, b[1] + offset], b, localT);

        const color = p.lane === 0 ? secondaryColor : primaryColor;

        ctx.beginPath();
        ctx.arc(px, py, p.size * 2.4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = p.alpha * (isDark ? 0.22 : 0.16);
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = p.alpha;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      nodes.forEach(([nx, ny], idx) => {
        const isLast = idx === nodes.length - 1;
        const accent = isLast ? secondaryColor : primaryColor;

        ctx.beginPath();
        ctx.arc(nx, ny, 14, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = accent;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(nx, ny, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
      });

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const labels: Array<{
    title: string;
    sub: string;
    avatarName?: string;
    avatarIcon?: string | null;
  }> =
    mode === 'direct'
      ? [
          { title: t('topo.inbound'), sub: t('topo.activeConns', { n: activeConnections }) },
          { title: t('topo.directEngine'), sub: 'Bypass Proxy' },
          { title: 'DIRECT', sub: t('topo.directExit'), avatarName: 'DIRECT' },
        ]
      : [
          { title: t('topo.inbound'), sub: t('topo.activeConns', { n: activeConnections }) },
          {
            title: mode === 'global' ? t('topo.globalTakeover') : t('topo.rules'),
            sub: mode === 'global' ? 'GLOBAL' : t('topo.perConnection'),
          },
          {
            title: stripLeadingEmoji(activeGroup || 'Proxy'),
            sub: t('topo.group'),
            avatarName: activeGroup || 'Proxy',
            avatarIcon: activeGroupIcon,
          },
          {
            title: stripLeadingEmoji(activeNode || 'Auto'),
            sub: t(mode === 'rule' ? 'topo.selected' : 'topo.exit'),
            avatarName: activeNode || 'Auto',
            avatarIcon: activeNodeIcon,
          },
        ];

  return (
    <div className="relative w-full h-[192px] rounded-2xl overflow-hidden bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
      <div className="absolute top-3 left-4 right-4 z-10 flex items-center justify-between text-[11px] font-medium pointer-events-none">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="w-2 h-2 rounded-full bg-cyan-500" />
            {t('topo.down')}{' '}
            <strong className="font-mono-num text-[var(--text-primary)]">{formatSpeed(downSpeed)}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="w-2 h-2 rounded-full bg-indigo-500" />
            {t('topo.up')}{' '}
            <strong className="font-mono-num text-[var(--text-primary)]">{formatSpeed(upSpeed)}</strong>
          </span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
          {t(mode === 'rule' ? 'topo.totalTraffic' : 'topo.live')}
        </span>
      </div>

      <canvas ref={canvasRef} className="w-full h-full block" />

      <div
        className="absolute bottom-2.5 inset-x-2 z-10 grid pointer-events-none"
        style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}
      >
        {labels.map((item, idx) => (
          <div key={idx} className="flex flex-col items-center px-1 min-w-0">
            <div className="flex items-center justify-center gap-1.5 max-w-full">
              {item.avatarName && (
                <ProxyAvatar name={item.avatarName} icon={item.avatarIcon} size="xs" />
              )}
              <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                {item.title}
              </span>
            </div>
            <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">{item.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
