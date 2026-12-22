import { useCallback, useEffect, useState } from 'react';
import type { ThemeMode } from '../types/api';

const STORAGE_KEY = 'zchatbot-theme';

function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  return typeof media?.matches === 'boolean' ? media.matches : true;
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark' || (theme === 'system' && getSystemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.classList.toggle('light', !isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
}

export function hasSavedThemePreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return isValidThemeMode(localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function useTheme(initialTheme?: ThemeMode) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    if (isValidThemeMode(initialTheme)) return initialTheme;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (isValidThemeMode(saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return 'dark';
  });
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());

  const setTheme = useCallback((next: ThemeMode) => {
    if (!isValidThemeMode(next)) return;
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
    if (theme !== 'system' || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    if (!media) return;

    const syncSystemTheme = (matches: boolean) => {
      setSystemPrefersDark(matches);
      if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.classList.toggle('dark', matches);
        root.classList.toggle('light', !matches);
        root.style.colorScheme = matches ? 'dark' : 'light';
      }
    };

    syncSystemTheme(typeof media.matches === 'boolean' ? media.matches : true);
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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !isValidThemeMode(event.newValue)) return;
      const next = event.newValue;
      if (next === 'system') {
        setSystemPrefersDark(getSystemPrefersDark());
      }
      setThemeState(next);
      applyThemeToDocument(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const isDark = theme === 'dark' || (theme === 'system' && systemPrefersDark);

  return { theme, setTheme, isDark };
}
