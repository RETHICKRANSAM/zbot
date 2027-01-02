import { useEffect, useRef, useState } from 'react';

export interface ChampagneRippleEffectProps {
  enabled?: boolean;
  className?: string;
}

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseRadius: number;
  alpha: number;
  phase: number;
  driftSpeed: number;
  gold: boolean;
}

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
}

const MAX_RIPPLES = 6;
const MAX_SPARKS = 28;
const CONNECTION_RADIUS = 128;
const CURSOR_LINK_RADIUS = 190;
const CURSOR_REPEL_RADIUS = 145;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createMotes(width: number, height: number, count: number): Mote[] {
  const rand = createSeededRandom(0xc4a19a6e);
  const motes: Mote[] = [];
  for (let i = 0; i < count; i += 1) {
    const baseRadius = 1.8 + rand() * 2.6;
    motes.push({
      x: rand() * width,
      y: rand() * height,
      vx: (rand() - 0.5) * 0.24,
      vy: (rand() - 0.5) * 0.18,
      baseRadius,
      alpha: 0.5 + rand() * 0.34,
      phase: rand() * Math.PI * 2,
      driftSpeed: 0.006 + rand() * 0.008,
      gold: rand() < 0.55,
    });
  }
  return motes;
}

/**
 * Interactive Champagne Crystal ambient layer for Light Theme.
 * Replaces falling snow with sunlit floating champagne-gold motes,
 * gossamer cursor-reactive silk connections, and click/tap crystal ripples.
 * Strictly pointer-events: none so it never blocks UI interaction.
 */
export function ChampagneRippleEffect({
  enabled = true,
  className,
}: ChampagneRippleEffectProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (!enabled || reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const targetCount = width < 768 ? 22 : 44;
    let motes = createMotes(width, height, targetCount);
    const ripples: Ripple[] = [];
    const sparks: Spark[] = [];

    const pointer = {
      x: width / 2,
      y: height / 2,
      targetX: width / 2,
      targetY: height / 2,
      active: false,
      glow: 0,
    };

    const handlePointerMove = (e: PointerEvent) => {
      pointer.targetX = e.clientX;
      pointer.targetY = e.clientY;
      pointer.active = true;
    };

    const handlePointerLeave = () => {
      pointer.active = false;
    };

    const handlePointerDown = (e: PointerEvent) => {
      const x = e.clientX;
      const y = e.clientY;
      pointer.targetX = x;
      pointer.targetY = y;
      pointer.active = true;

      if (ripples.length >= MAX_RIPPLES) {
        ripples.shift();
      }
      ripples.push({
        x,
        y,
        radius: 6,
        maxRadius: width < 768 ? 104 : 152,
        alpha: 0.68,
      });

      const burst = width < 768 ? 5 : 7;
      for (let i = 0; i < burst; i += 1) {
        if (sparks.length >= MAX_SPARKS) {
          sparks.shift();
        }
        const angle = (Math.PI * 2 * i) / burst + (Math.random() - 0.5) * 0.45;
        const speed = 0.7 + Math.random() * 1.45;
        sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.25,
          radius: 1.5 + Math.random() * 2.0,
          life: 0,
          maxLife: 40 + Math.random() * 24,
        });
      }
    };

    const handleResize = () => {
      const prevW = width || 1;
      const prevH = height || 1;
      resize();
      const nextCount = width < 768 ? 22 : 44;
      if (nextCount !== motes.length) {
        motes = createMotes(width, height, nextCount);
      } else {
        for (const m of motes) {
          m.x = (m.x / prevW) * width;
          m.y = (m.y / prevH) * height;
        }
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('mouseleave', handlePointerLeave);

    let rafId = 0;
    let tick = 0;

    const renderFrame = () => {
      if (document.hidden) {
        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }

      tick += 1;
      ctx.clearRect(0, 0, width, height);

      // Smooth pointer inertia
      pointer.x += (pointer.targetX - pointer.x) * 0.12;
      pointer.y += (pointer.targetY - pointer.y) * 0.12;
      const targetGlow = pointer.active ? 1 : 0;
      pointer.glow += (targetGlow - pointer.glow) * 0.06;

      // Soft warm bronze halo following the cursor
      if (pointer.glow > 0.01) {
        const halo = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          200,
        );
        halo.addColorStop(0, `rgba(128, 102, 62, ${0.2 * pointer.glow})`);
        halo.addColorStop(0.45, `rgba(108, 86, 52, ${0.09 * pointer.glow})`);
        halo.addColorStop(1, 'rgba(108, 86, 52, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, 200, 0, Math.PI * 2);
        ctx.fill();
      }

      // Update motes with gentle harmonic drift + soft cursor repulsion
      for (const m of motes) {
        m.phase += m.driftSpeed;
        m.x += m.vx + Math.sin(m.phase) * 0.14;
        m.y += m.vy + Math.cos(m.phase * 0.85) * 0.1;

        if (pointer.active) {
          const dx = m.x - pointer.x;
          const dy = m.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq > 0.01 && distSq < CURSOR_REPEL_RADIUS * CURSOR_REPEL_RADIUS) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / CURSOR_REPEL_RADIUS) * 0.55;
            m.x += (dx / dist) * force * 2.2;
            m.y += (dy / dist) * force * 2.2;
          }
        }

        // Wrap gracefully across viewport edges
        if (m.x < -16) m.x = width + 16;
        if (m.x > width + 16) m.x = -16;
        if (m.y < -16) m.y = height + 16;
        if (m.y > height + 16) m.y = -16;
      }

      // Burnished bronze silk threads connecting nearby motes
      for (let i = 0; i < motes.length; i += 1) {
        const a = motes[i];
        ctx.lineWidth = 1.05;
        for (let j = i + 1; j < motes.length; j += 1) {
          const b = motes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < CONNECTION_RADIUS * CONNECTION_RADIUS) {
            const dist = Math.sqrt(distSq);
            const lineAlpha = (1 - dist / CONNECTION_RADIUS) * 0.36;
            ctx.strokeStyle = `rgba(92, 72, 44, ${lineAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        // Crisp bronze links reaching from nearby motes to the pointer
        if (pointer.active && pointer.glow > 0.05) {
          const dx = a.x - pointer.x;
          const dy = a.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < CURSOR_LINK_RADIUS * CURSOR_LINK_RADIUS) {
            const dist = Math.sqrt(distSq);
            const linkAlpha = (1 - dist / CURSOR_LINK_RADIUS) * 0.54 * pointer.glow;
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = `rgba(74, 58, 38, ${linkAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.stroke();
          }
        }
      }

      // Draw dark bronze & antique-gold dust motes
      for (const m of motes) {
        const pulse = 0.84 + Math.sin(tick * 0.025 + m.phase * 2) * 0.16;
        const r = m.baseRadius * pulse;
        ctx.fillStyle = m.gold
          ? `rgba(108, 86, 52, ${(Math.min(1, m.alpha * pulse)).toFixed(3)})`
          : `rgba(74, 58, 38, ${(Math.min(1, m.alpha * 0.96 * pulse)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Expanding concentric crystal ripples on click / tap
      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        const rip = ripples[i];
        rip.radius += (rip.maxRadius - rip.radius) * 0.068 + 0.9;
        rip.alpha *= 0.952;
        if (rip.alpha < 0.015 || rip.radius >= rip.maxRadius) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(74, 58, 38, ${rip.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.arc(rip.x, rip.y, rip.radius, 0, Math.PI * 2);
        ctx.stroke();

        if (rip.radius > 20) {
          ctx.strokeStyle = `rgba(108, 86, 52, ${(rip.alpha * 0.75).toFixed(3)})`;
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.arc(rip.x, rip.y, rip.radius * 0.64, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Deep bronze burst sparks radiating from click / tap
      for (let i = sparks.length - 1; i >= 0; i -= 1) {
        const sp = sparks[i];
        sp.life += 1;
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vx *= 0.96;
        sp.vy *= 0.96;
        if (sp.life >= sp.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        const fade = 1 - sp.life / sp.maxLife;
        ctx.fillStyle = `rgba(74, 58, 38, ${(fade * 0.9).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.radius * (0.6 + fade * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('mouseleave', handlePointerLeave);
    };
  }, [enabled, reducedMotion]);

  if (!enabled || reducedMotion) {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="champagne-ripple-effect"
      className={
        className
          ? `fixed inset-0 z-[5] pointer-events-none select-none ${className}`
          : 'fixed inset-0 z-[5] pointer-events-none select-none'
      }
    />
  );
}

export default ChampagneRippleEffect;
