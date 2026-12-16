import React, { useEffect, useRef } from 'react';
import { formatSpeed } from '../lib/format';
import type { ProxyMode } from '../types/mihomo';

interface TrafficTopologyProps {
  mode: ProxyMode;
  upSpeed: number;
  downSpeed: number;
  activeGroup: string;
  activeNode: string;
  activeConnections: number;
  theme: 'light' | 'dark';
}

interface Particle {
  t: number;
  speed: number;
  lane: 0 | 1; // 0 = upper (download), 1 = lower (upload)
  size: number;
  alpha: number;
}

export const TrafficTopology: React.FC<TrafficTopologyProps> = ({
  mode,
  upSpeed,
  downSpeed,
  activeGroup,
  activeNode,
  activeConnections,
  theme,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({ mode, upSpeed, downSpeed, activeGroup, activeNode, activeConnections, theme });
  stateRef.current = { mode, upSpeed, downSpeed, activeGroup, activeNode, activeConnections, theme };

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
      t: number,
    ): [number, number] => {
      const u = 1 - t;
      const tt = t * t;
      const uu = u * u;
      const uuu = uu * u;
      const ttt = tt * t;
      return [
        uuu * p0[0] + 3 * uu * t * p1[0] + 3 * u * tt * p2[0] + ttt * p3[0],
        uuu * p0[1] + 3 * uu * t * p1[1] + 3 * u * tt * p2[1] + ttt * p3[1],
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

      const cy = h * 0.52;
      const nodes: Array<[number, number]> =
        curMode === 'direct'
          ? [
              [w * 0.12, cy],
              [w * 0.5, cy],
              [w * 0.88, cy],
            ]
          : [
              [w * 0.1, cy],
              [w * 0.37, cy],
              [w * 0.64, cy],
              [w * 0.9, cy],
            ];

      // Draw subtle guide curves between consecutive nodes
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const midX = (a[0] + b[0]) / 2;

        // Upper arc (download)
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.bezierCurveTo(midX, a[1] - 28, midX, b[1] - 28, b[0], b[1]);
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.16)' : 'rgba(15,23,42,0.09)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Lower arc (upload)
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.bezierCurveTo(midX, a[1] + 28, midX, b[1] + 28, b[0], b[1]);
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.07)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Compute speed boost (logarithmic so idle is gently alive and bursts feel energetic)
      const downBoost = 1 + Math.min(4.2, Math.log10(Math.max(1, down / 1024 + 1)) * 1.4);
      const upBoost = 1 + Math.min(3.5, Math.log10(Math.max(1, up / 1024 + 1)) * 1.3);

      const segCount = nodes.length - 1;
      for (const p of particles) {
        const boost = p.lane === 0 ? downBoost : upBoost;
        p.t = (p.t + p.speed * boost) % 1;

        // Download flows right->left on upper curve; Upload flows left->right on lower curve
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

        // Soft halo
        ctx.beginPath();
        ctx.arc(px, py, p.size * 2.4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = p.alpha * (isDark ? 0.22 : 0.16);
        ctx.fill();

        // Core dot
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = p.alpha;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Draw glowing anchor nodes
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

  const labels =
    mode === 'direct'
      ? [
          { title: '入站流量', sub: `${activeConnections} 条活跃连接` },
          { title: '直连引擎', sub: 'Bypass Proxy' },
          { title: 'DIRECT', sub: '本地直出' },
        ]
      : [
          { title: '入站流量', sub: `${activeConnections} 条活跃连接` },
          { title: mode === 'global' ? '全局接管' : '规则 & 嗅探', sub: mode === 'global' ? 'GLOBAL' : 'Sniffer + Rules' },
          { title: activeGroup || 'Proxy', sub: '策略分组' },
          { title: activeNode || 'Auto', sub: '当前出口' },
        ];

  return (
    <div className="relative w-full h-[185px] rounded-2xl overflow-hidden bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
      {/* Top speed pill legend */}
      <div className="absolute top-3 left-4 right-4 z-10 flex items-center justify-between text-[11px] font-medium pointer-events-none">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="w-2 h-2 rounded-full bg-cyan-500" />
            下行 <strong className="font-mono-num text-[var(--text-primary)]">{formatSpeed(downSpeed)}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="w-2 h-2 rounded-full bg-indigo-500" />
            上行 <strong className="font-mono-num text-[var(--text-primary)]">{formatSpeed(upSpeed)}</strong>
          </span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
          Live Packet Flow
        </span>
      </div>

      <canvas ref={canvasRef} className="w-full h-full block" />

      {/* Node labels aligned beneath anchor points */}
      <div className="absolute bottom-2.5 inset-x-3 z-10 grid pointer-events-none" style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}>
        {labels.map((item, idx) => (
          <div key={idx} className="text-center px-1">
            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{item.title}</div>
            <div className="text-[10px] text-[var(--text-muted)] truncate">{item.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
