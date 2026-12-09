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

  return (
    <div className={`relative inline-flex items-center justify-center shrink-0 ${className}`}>
      {glow && (
        <div
          aria-hidden="true"
          className="absolute -inset-2 rounded-3xl bg-[#D8BD91]/25 dark:bg-[#D8BD91]/20 blur-xl z-glow-pulse pointer-events-none"
        />
      )}
      <div
        aria-hidden="true"
        className={`relative inline-flex items-center justify-center overflow-hidden bg-gradient-to-br from-[#5B4035] to-[#3B2820] border border-[#D8BD91]/35 shadow-[0_8px_22px_-6px_rgba(24,14,10,0.45)] ring-1 ring-inset ring-[#D8BD91]/15 ${SIZE_CLASSES[size]}`}
      >
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_28%_20%,rgba(216,189,145,0.22),transparent_60%)]" />
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className={`relative ${ICON_CLASSES[size]}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id={gradId} x1="4" y1="6" x2="20" y2="18" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FAF4EC" />
              <stop offset="55%" stopColor="#D8BD91" />
              <stop offset="100%" stopColor="#C9A875" />
            </linearGradient>
          </defs>
          <path
            d="M6.25 7H17.75L6.5 17H17.75"
            stroke={`url(#${gradId})`}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.75" cy="7" r="1.35" fill="#D8BD91" />
          <circle cx="6.5" cy="17" r="1.15" fill="#B76532" />
        </svg>
      </div>
    </div>
  );
}
