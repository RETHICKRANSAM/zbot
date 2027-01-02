import { useEffect, useRef, useState } from 'react';

export interface CustomCursorProps {
  enabled?: boolean;
}

type CursorMode = 'default' | 'pointer' | 'text' | 'disabled';

const TEXT_SELECTOR =
  'input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="url"], input[type="tel"], input[type="number"], input:not([type]), textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

const INTERACTIVE_SELECTOR =
  'a[href], button, [role="button"], [role="switch"], [role="menuitem"], [role="tab"], select, summary, label[for], input[type="checkbox"], input[type="radio"], input[type="range"]';

const RING_FOLLOW_SPEED = 14; // Exponential smoothing rate (per second), ~0.21/frame at 60fps
const MAGNETIC_MAX_SIZE = 68;
const MAGNETIC_PULL = 0.42;

function getSupportsFinePointer(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function resolveCursorTarget(element: EventTarget | null): {
  mode: CursorMode;
  magneticEl: HTMLElement | null;
} {
  if (!(element instanceof Element)) {
    return { mode: 'default', magneticEl: null };
  }

  const disabledEl = element.closest(':disabled, [aria-disabled="true"]');
  if (disabledEl) {
    return { mode: 'disabled', magneticEl: null };
  }

  const textEl = element.closest(TEXT_SELECTOR);
  if (textEl) {
    return { mode: 'text', magneticEl: null };
  }

  const interactiveEl = element.closest<HTMLElement>(INTERACTIVE_SELECTOR);
  if (interactiveEl) {
    const rect = interactiveEl.getBoundingClientRect();
    const isSmallControl =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.width <= MAGNETIC_MAX_SIZE &&
      rect.height <= MAGNETIC_MAX_SIZE;
    return {
      mode: 'pointer',
      magneticEl: isSmallControl ? interactiveEl : null,
    };
  }

  return { mode: 'default', magneticEl: null };
}

/**
 * ZENITH GLASS luxury editorial custom cursor.
 * Exact 6px core dot + 30px metallic hairline lagging ring (44px on hover).
 * Auto-adapts between smoked bronze (Light) and champagne gold (Dark).
 * Automatically disabled on touch devices and when prefers-reduced-motion is set.
 */
export function CustomCursor({ enabled = true }: CustomCursorProps) {
  const dotRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const [finePointer, setFinePointer] = useState<boolean>(getSupportsFinePointer);
  const [reducedMotion, setReducedMotion] = useState<boolean>(getPrefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const fineMq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onFineChange = (e: MediaQueryListEvent) => setFinePointer(e.matches);
    const onMotionChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    fineMq.addEventListener?.('change', onFineChange);
    motionMq.addEventListener?.('change', onMotionChange);
    return () => {
      fineMq.removeEventListener?.('change', onFineChange);
      motionMq.removeEventListener?.('change', onMotionChange);
    };
  }, []);

  const isActive = enabled && finePointer && !reducedMotion;

  useEffect(() => {
    if (!isActive) {
      document.body.classList.remove('has-custom-cursor');
      return;
    }

    document.body.classList.add('has-custom-cursor');

    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) {
      return () => {
        document.body.classList.remove('has-custom-cursor');
      };
    }

    let pointerX = -100;
    let pointerY = -100;
    let ringX = -100;
    let ringY = -100;
    let visible = false;
    let pressed = false;
    let mode: CursorMode = 'default';
    let magneticEl: HTMLElement | null = null;
    let rafId = 0;
    let lastTime = 0;

    const applyVisualState = () => {
      const visibleVal = visible ? 'true' : 'false';
      const pressedVal = pressed ? 'true' : 'false';
      dot.dataset.visible = visibleVal;
      ring.dataset.visible = visibleVal;
      dot.dataset.mode = mode;
      ring.dataset.mode = mode;
      dot.dataset.pressed = pressedVal;
      ring.dataset.pressed = pressedVal;
    };

    const setDotTransform = () => {
      dot.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0) translate(-50%, -50%)`;
    };

    const setRingTransform = () => {
      ring.style.transform = `translate3d(${ringX}px, ${ringY}px, 0) translate(-50%, -50%)`;
    };

    const animate = (now: number) => {
      rafId = 0;
      if (document.hidden || !visible) {
        lastTime = 0;
        return;
      }

      const dt = lastTime ? Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;
      const lerp = 1 - Math.exp(-RING_FOLLOW_SPEED * dt);

      let targetX = pointerX;
      let targetY = pointerY;

      if (magneticEl && magneticEl.isConnected) {
        const rect = magneticEl.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        targetX = pointerX + (cx - pointerX) * MAGNETIC_PULL;
        targetY = pointerY + (cy - pointerY) * MAGNETIC_PULL;
      }

      const dx = targetX - ringX;
      const dy = targetY - ringY;
      ringX += dx * lerp;
      ringY += dy * lerp;

      setRingTransform();

      if (Math.abs(dx) > 0.08 || Math.abs(dy) > 0.08) {
        rafId = window.requestAnimationFrame(animate);
      } else {
        ringX = targetX;
        ringY = targetY;
        setRingTransform();
        lastTime = 0;
      }
    };

    const ensureAnimating = () => {
      if (!rafId && visible && !document.hidden) {
        lastTime = 0;
        rafId = window.requestAnimationFrame(animate);
      }
    };

    const updateTarget = (target: EventTarget | null) => {
      const next = resolveCursorTarget(target);
      if (next.mode !== mode || next.magneticEl !== magneticEl) {
        mode = next.mode;
        magneticEl = next.magneticEl;
        applyVisualState();
        ensureAnimating();
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      pointerX = e.clientX;
      pointerY = e.clientY;

      if (!visible) {
        ringX = pointerX;
        ringY = pointerY;
        visible = true;
        setRingTransform();
        applyVisualState();
      }

      setDotTransform();
      updateTarget(e.target);
      ensureAnimating();
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      pressed = true;
      setDotTransform();
      updateTarget(e.target);
      applyVisualState();
    };

    const handlePointerUp = () => {
      if (!pressed) return;
      pressed = false;
      applyVisualState();
    };

    const handleMouseLeave = () => {
      visible = false;
      pressed = false;
      magneticEl = null;
      applyVisualState();
    };

    const handleScroll = () => {
      if (magneticEl) {
        magneticEl = null;
        ensureAnimating();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden && rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    applyVisualState();

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('pointerup', handlePointerUp, { passive: true });
    window.addEventListener('pointercancel', handlePointerUp, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true, capture: true });
    document.addEventListener('mouseleave', handleMouseLeave);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.classList.remove('has-custom-cursor');
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      document.removeEventListener('mouseleave', handleMouseLeave);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isActive]);

  if (!isActive) {
    return null;
  }

  return (
    <div aria-hidden="true" data-testid="custom-cursor" className="z-cursor-layer">
      <div
        ref={ringRef}
        data-testid="custom-cursor-ring"
        className="z-cursor-ring"
      />
      <div
        ref={dotRef}
        data-testid="custom-cursor-dot"
        className="z-cursor-dot"
      />
    </div>
  );
}

export default CustomCursor;
