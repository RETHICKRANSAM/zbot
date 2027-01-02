import { useMemo, type CSSProperties } from 'react';
import './SnowfallEffect.css';

export interface SnowfallEffectProps {
  enabled?: boolean;
  desktopCount?: number; // default 60
  mobileCount?: number;  // default 28
  className?: string;
}

export interface SnowflakeSpec {
  id: number;
  leftPercent: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  sparkle: boolean;
  champagne: boolean;
}

type SnowflakeStyle = CSSProperties & {
  '--z-snow-drift': string;
  '--z-snow-opacity': string;
};

const DEFAULT_DESKTOP_COUNT = 60;
const DEFAULT_MOBILE_COUNT = 28;
const DEFAULT_SEED = 0x5a0f2026;

/**
 * Seasonal default helper: returns true during winter months (December–February).
 */
export function isWinterSeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  return month === 11 || month === 0 || month === 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Deterministic Mulberry32 PRNG so renders stay stable across React
 * re-renders, SSR, and Vitest runs with zero external dependencies.
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic snowflake descriptors bounded to the minimal
 * Winter Snowfall specification (1-5px, 12-26s, negative delay, +-28px drift,
 * 0.22-0.82 opacity, ~18% sparkle, ~22% champagne).
 */
export function generateSnowflakes(
  count: number,
  seed: number = DEFAULT_SEED,
): SnowflakeSpec[] {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safeCount === 0) {
    return [];
  }

  const rand = createMulberry32(seed);
  const flakes: SnowflakeSpec[] = new Array(safeCount);

  for (let i = 0; i < safeCount; i += 1) {
    const sizeBucket = rand();
    let sizePx: number;
    if (sizeBucket < 0.14) {
      sizePx = 1 + rand() * 0.5;
    } else if (sizeBucket < 0.84) {
      sizePx = 1.5 + rand() * 2;
    } else {
      sizePx = 3.8 + rand() * 1.2;
    }
    sizePx = clamp(round2(sizePx), 1, 5);

    const sizeFactor = (sizePx - 1) / 4;
    const leftPercent = round2(rand() * 100);
    const durationSec = clamp(
      round2(12 + (1 - sizeFactor) * 5.5 + rand() * 8.5),
      12,
      26,
    );
    const delaySec = round2(-rand() * durationSec);
    const driftPx = clamp(round2((rand() * 2 - 1) * 28), -28, 28);
    const opacity = clamp(
      round2(0.26 + sizeFactor * 0.42 + (rand() - 0.5) * 0.18),
      0.22,
      0.82,
    );
    const sparkle = rand() < 0.18;
    const champagne = rand() < 0.22;

    flakes[i] = {
      id: i,
      leftPercent,
      sizePx,
      durationSec,
      delaySec,
      driftPx,
      opacity,
      sparkle,
      champagne,
    };
  }

  return flakes;
}

export function SnowfallEffect({
  enabled = true,
  desktopCount = DEFAULT_DESKTOP_COUNT,
  mobileCount = DEFAULT_MOBILE_COUNT,
  className,
}: SnowfallEffectProps) {
  const safeDesktopCount = Number.isFinite(desktopCount)
    ? Math.max(0, Math.floor(desktopCount))
    : DEFAULT_DESKTOP_COUNT;
  const safeMobileCount = Number.isFinite(mobileCount)
    ? Math.max(0, Math.min(safeDesktopCount, Math.floor(mobileCount)))
    : Math.min(safeDesktopCount, DEFAULT_MOBILE_COUNT);

  const flakes = useMemo(
    () => generateSnowflakes(safeDesktopCount),
    [safeDesktopCount],
  );

  if (!enabled) {
    return null;
  }

  const layerClassName = className ? `z-snow-layer ${className}` : 'z-snow-layer';

  return (
    <div
      className={layerClassName}
      aria-hidden="true"
      data-testid="snowfall-effect"
      data-particle-count={safeDesktopCount}
      data-mobile-count={safeMobileCount}
    >
      {flakes.map((flake) => {
        const flakeClasses = ['z-snow-flake'];
        if (flake.id >= safeMobileCount) {
          flakeClasses.push('z-snow-flake--desktop-only');
        }
        if (flake.champagne) {
          flakeClasses.push('z-snow-flake--champagne');
        }
        if (flake.sparkle) {
          flakeClasses.push('z-snow-flake--sparkle');
        }

        const style: SnowflakeStyle = {
          left: `${flake.leftPercent}%`,
          width: `${flake.sizePx}px`,
          height: `${flake.sizePx}px`,
          animationDuration: `${flake.durationSec}s`,
          animationDelay: `${flake.delaySec}s`,
          '--z-snow-drift': `${flake.driftPx}px`,
          '--z-snow-opacity': String(flake.opacity),
        };

        return (
          <span
            key={flake.id}
            className={flakeClasses.join(' ')}
            style={style}
          />
        );
      })}
    </div>
  );
}

export default SnowfallEffect;
