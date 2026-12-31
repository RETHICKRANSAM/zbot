interface BrandMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  glow?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'w-7 h-7 rounded-[9px]',
  sm: 'w-8 h-8 rounded-[10px]',
  md: 'w-10 h-10 rounded-[12px]',
  lg: 'w-12 h-12 rounded-[14px]',
  xl: 'w-14 h-14 rounded-[16px]',
};

const GLYPH_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'text-[17px] leading-none',
  sm: 'text-[20px] leading-none',
  md: 'text-[25px] leading-none',
  lg: 'text-[30px] leading-none',
  xl: 'text-[36px] leading-none',
};

const INSET_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  xs: 'inset-[2px] rounded-[7px]',
  sm: 'inset-[2.5px] rounded-[7.5px]',
  md: 'inset-[3px] rounded-[9px]',
  lg: 'inset-[3.5px] rounded-[10.5px]',
  xl: 'inset-[4px] rounded-[12px]',
};

export function BrandMark({ size = 'sm', glow = false, className = '' }: BrandMarkProps) {
  const isHeroSize = size === 'lg' || size === 'xl';
  const useBackdropBlur = size !== 'xs' && size !== 'sm';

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
      <div
        aria-hidden="true"
        className={`relative inline-flex items-center justify-center overflow-hidden select-none ${
          useBackdropBlur ? 'backdrop-blur-[16px] saturate-[125%]' : ''
        } bg-[rgba(255,255,255,0.68)] dark:bg-[rgba(41,34,31,0.78)] border border-[rgba(165,139,97,0.34)] dark:border-[rgba(197,167,123,0.32)] shadow-[inset_0_1px_0_rgba(255,255,255,0.88),0_10px_24px_-12px_rgba(36,34,31,0.20)] dark:shadow-[inset_0_1px_0_rgba(242,233,220,0.12),0_12px_28px_-10px_rgba(0,0,0,0.65)] ${SIZE_CLASSES[size]}`}
      >
        <div className="absolute inset-0 bg-[linear-gradient(145deg,rgba(255,255,255,0.65)_0%,rgba(214,195,160,0.10)_54%,rgba(255,255,255,0.24)_100%)] dark:bg-[linear-gradient(145deg,rgba(197,167,123,0.12)_0%,rgba(41,34,31,0.06)_52%,rgba(21,19,17,0.28)_100%)] pointer-events-none" />
        <div
          className={`absolute border border-[rgba(165,139,97,0.16)] dark:border-[rgba(197,167,123,0.14)] pointer-events-none ${INSET_CLASSES[size]}`}
        />
        <span
          className={`relative font-editorial font-medium tracking-[-0.02em] text-[#24221F] dark:text-[#F2E9DC] -translate-y-[0.03em] ${GLYPH_CLASSES[size]}`}
        >
          Z
        </span>
      </div>
    </div>
  );
}

export const ZBrandMark = BrandMark;
