export const colors = {
  obsidian: '#090909',
  graphite: '#191919',
  charcoal: '#303030',
  silver: '#C8C8C8',
  white: '#F5F5F5',

  background: '#090909',
  surfaceBase: '#191919',
  surfaceSolid: '#303030',
  surfaceGlass: 'rgba(25, 25, 25, 0.72)',
  surfaceGlassElevated: 'rgba(48, 48, 48, 0.56)',
  surfaceGlassPressed: 'rgba(48, 48, 48, 0.82)',

  textPrimary: '#F5F5F5',
  textSecondary: '#C8C8C8',
  textMuted: '#8F8F8F',

  borderSubtle: 'rgba(200, 200, 200, 0.14)',
  borderMedium: 'rgba(200, 200, 200, 0.24)',
  borderStrong: 'rgba(245, 245, 245, 0.34)',

  highlightSoft: 'rgba(200, 200, 200, 0.10)',
  glowSilver: 'rgba(200, 200, 200, 0.18)',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;

export const typography = {
  heroSize: 28,
  heroLineHeight: 34,
  titleSize: 20,
  titleLineHeight: 26,
  subtitleSize: 15,
  subtitleLineHeight: 22,
  bodySize: 14,
  bodyLineHeight: 20,
  captionSize: 12,
  captionLineHeight: 16,
  microSize: 11,
  microLineHeight: 14,
} as const;

export const glass = {
  blurIntensityDefault: 32,
  blurIntensityElevated: 48,
  blurTint: 'dark' as const,
} as const;

export const theme = {
  colors,
  spacing,
  radii,
  typography,
  glass,
} as const;

export type AppTheme = typeof theme;
