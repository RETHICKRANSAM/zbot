import { useId } from 'react';

interface BrandMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  glow?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'w-7 h-7 rounded-lg',
  sm: 'w-8 h-8 rounded-xl',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-12 h-12 rounded-2xl',
  xl: 'w-14 h-14 rounded-2xl',
};

const ICON_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
  xl: 'w-7 h-7',
};

export function BrandMark({ size = 'sm', glow = false, className = '' }: BrandMarkProps) {
  const gradId = useId();
  const isHeroSize = size === 'lg' || size === 'xl';
  const useBackdropBlur = size !== 'xs' && size !== 'sm';

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 ${className}`}>
      {glow && (
        <div
          aria-hidden="true"
          className={
            isHeroSize
              ? 'absolute -inset-5 rounded-full bg-[#090909]/[0.08] dark:bg-white/[0.14] blur-2xl z-glow-pulse motion-reduce:animate-none pointer-events-none'
              : 'absolute -inset-1.5 rounded-full bg-[#090909]/[0.06] dark:bg-white/[0.08] blur-lg z-glow-pulse motion-reduce:animate-none pointer-events-none'
          }
        />
      )}
      <div
        aria-hidden="true"
        className={`relative inline-flex items-center justify-center overflow-hidden ${
          useBackdropBlur ? 'backdrop-blur-[18px]' : ''
        } bg-gradient-to-b from-white/92 to-white/68 dark:bg-none dark:bg-[rgba(255,255,255,0.06)] border border-[#090909]/12 dark:border-[var(--glass-border)] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_8px_20px_-8px_rgba(9,9,9,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_10px_28px_-8px_rgba(0,0,0,0.75)] ${SIZE_CLASSES[size]}`}
      >
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_16%,rgba(255,255,255,0.58),transparent_62%)] dark:bg-[radial-gradient(circle_at_30%_16%,rgba(255,255,255,0.16),transparent_62%)] pointer-events-none" />
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className={`relative text-[#141414] dark:text-[#F5F5F5] ${ICON_CLASSES[size]}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id={gradId} x1="5" y1="6" x2="19" y2="18" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="currentColor" stopOpacity="1" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.82" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.62" />
            </linearGradient>
          </defs>
          <path
            d="M6.5 7H17.5L6.5 17H17.5"
            stroke={`url(#${gradId})`}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.5" cy="7" r="1.2" fill="currentColor" />
          <circle cx="6.5" cy="17" r="1.1" fill="currentColor" fillOpacity="0.7" />
        </svg>
      </div>
    </div>
  );
}
