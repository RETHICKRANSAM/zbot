import { useCallback, useEffect, useState } from 'react';
import type { ThemeMode } from '../types/api';

const STORAGE_KEY = 'zchatbot-theme';

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark' || (theme === 'system' && getSystemPrefersDark());
  document.documentElement.classList.toggle('dark', isDark);
}

export function hasSavedThemePreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' || saved === 'system';
  } catch {
    return false;
  }
}

export function useTheme(initialTheme?: ThemeMode) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    if (initialTheme) return initialTheme;
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as ThemeMode | null;
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore storage errors
    }
    return 'dark';
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());

  const setTheme = useCallback((next: ThemeMode) => {
    if (next === 'system') {
      setSystemPrefersDark(getSystemPrefersDark());
    }
    setThemeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    applyThemeToDocument(next);
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme);
    if (theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const syncSystemTheme = (matches: boolean) => {
      setSystemPrefersDark(matches);
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', matches);
      }
    };

    syncSystemTheme(media.matches);
    const listener = (event: MediaQueryListEvent) => {
      const nextMatches = typeof event?.matches === 'boolean' ? event.matches : media.matches;
      syncSystemTheme(nextMatches);
    };

    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    }
    media.addListener?.(listener);
    return () => media.removeListener?.(listener);
  }, [theme]);

  const isDark = theme === 'dark' || (theme === 'system' && systemPrefersDark);

  return { theme, setTheme, isDark };
}
