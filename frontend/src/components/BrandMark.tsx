import { useId } from 'react';

interface BrandMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  glow?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'w-7 h-7',
  sm: 'w-8 h-8',
  md: 'w-10 h-10',
  lg: 'w-12 h-12',
  xl: 'w-14 h-14',
};

export function BrandMark({ size = 'sm', glow = false, className = '' }: BrandMarkProps) {
  const rawId = useId().replace(/:/g, '');
  const bgId = `znap-bg-${rawId}`;
  const goldId = `znap-g-${rawId}`;
  const blushId = `znap-b-${rawId}`;
  const isHeroSize = size === 'lg' || size === 'xl';
  const animateZzz = size !== 'xs';

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 ${className}`}>
      {glow && (
        <div
          aria-hidden="true"
          className={
            isHeroSize
              ? 'absolute -inset-5 rounded-full bg-[radial-gradient(circle,rgba(197,167,123,0.28)_0%,rgba(214,195,160,0.12)_52%,transparent_76%)] dark:bg-[radial-gradient(circle,rgba(197,167,123,0.22)_0%,rgba(73,57,47,0.14)_52%,transparent_76%)] blur-2xl z-glow-pulse motion-reduce:animate-none pointer-events-none'
              : 'absolute -inset-1.5 rounded-full bg-[radial-gradient(circle,rgba(197,167,123,0.24)_0%,rgba(214,195,160,0.08)_58%,transparent_80%)] dark:bg-[radial-gradient(circle,rgba(197,167,123,0.18)_0%,transparent_72%)] blur-lg z-glow-pulse motion-reduce:animate-none pointer-events-none'
          }
        />
      )}
      <svg
        viewBox="0 0 100 100"
        aria-hidden="true"
        className={`relative block select-none shrink-0 drop-shadow-[0_6px_14px_rgba(36,34,31,0.18)] dark:drop-shadow-[0_8px_20px_rgba(0,0,0,0.5)] ${SIZE_CLASSES[size]}`}
      >
        <defs>
          <linearGradient id={bgId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#332922" />
            <stop offset="100%" stopColor="#100D0C" />
          </linearGradient>
          <linearGradient id={goldId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFF5DF" />
            <stop offset="55%" stopColor="#D4B582" />
            <stop offset="100%" stopColor="#8A6E43" />
          </linearGradient>
          <radialGradient id={blushId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#D4844E" stopOpacity="0.72" />
            <stop offset="100%" stopColor="#D4844E" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect
          x="4"
          y="4"
          width="92"
          height="92"
          rx="26"
          fill={`url(#${bgId})`}
          stroke="rgba(224,200,158,0.42)"
          strokeWidth="1.6"
        />
        <rect x="17" y="34" width="60" height="44" rx="20" fill="#F2E9DC" />
        <path
          d="M29 53q7 6.5 14 0"
          fill="none"
          stroke="#1E1815"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <path
          d="M52 53q7 6.5 14 0"
          fill="none"
          stroke="#1E1815"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <circle cx="29" cy="63" r="6.5" fill={`url(#${blushId})`} />
        <circle cx="65" cy="63" r="6.5" fill={`url(#${blushId})`} />
        <ellipse
          cx="47"
          cy="65"
          rx="3"
          ry="3.6"
          fill="#2A211C"
          className={animateZzz ? 'z-nap-breathe' : undefined}
        />
        <g className={animateZzz ? 'z-nap-zzz-1' : undefined}>
          <path
            d="M58 24h13l-10 11h10"
            fill="none"
            stroke={`url(#${goldId})`}
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g className={animateZzz ? 'z-nap-zzz-2' : undefined}>
          <path
            d="M72 18h9l-7 8h7"
            fill="none"
            stroke={`url(#${goldId})`}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <ellipse
          cx="30"
          cy="18"
          rx="18"
          ry="6"
          fill="rgba(255,255,255,0.10)"
          transform="rotate(-14 30 18)"
        />
      </svg>
    </div>
  );
}

export const ZBrandMark = BrandMark;
