import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SnowfallEffect, generateSnowflakes, isWinterSeason } from '../components/effects/SnowfallEffect';
import { ChampagneRippleEffect } from '../components/effects/ChampagneRippleEffect';
import { SettingsModal } from '../components/SettingsModal';
import type { PublicConfig, UserSettings } from '../types/api';

const BASE_FLAGS = {
  memory: true,
  documents: true,
  feedback: true,
  web_search: true,
  voice: true,
  export: true,
};

const TEST_PUBLIC_CONFIG: PublicConfig = {
  app_name: 'Z Chatbot',
  default_provider: 'gemini',
  default_model: 'gemini-3.5-flash-lite',
  default_temperature: 0.7,
  default_max_tokens: 2048,
  default_system_prompt: 'You are Z.',
  providers: [{ id: 'gemini', label: 'Gemini', models: ['gemini-3.5-flash-lite'] }],
  features: BASE_FLAGS,
};

const TEST_SETTINGS: UserSettings = {
  id: 'user-snow-1',
  email: 'snow@example.com',
  display_name: 'Elena',
  avatar_url: null,
  theme: 'dark',
  provider: 'gemini',
  model: 'gemini-3.5-flash-lite',
  temperature: 0.7,
  max_tokens: 2048,
  system_prompt: 'You are Z.',
  web_search_enabled: true,
  features: BASE_FLAGS,
};

describe('Winter Snowfall effect', () => {
  it('renders 60 flakes by default with 28 mobile and 32 desktop-only flakes, and returns null when disabled', () => {
    const { container, rerender } = render(<SnowfallEffect />);

    const layer = screen.getByTestId('snowfall-effect');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer).toHaveAttribute('data-particle-count', '60');
    expect(layer).toHaveAttribute('data-mobile-count', '28');
    expect(layer).toHaveClass('z-snow-layer');

    const allFlakes = container.querySelectorAll('.z-snow-flake');
    const desktopOnlyFlakes = container.querySelectorAll('.z-snow-flake--desktop-only');
    expect(allFlakes).toHaveLength(60);
    expect(desktopOnlyFlakes).toHaveLength(32);

    rerender(<SnowfallEffect enabled={false} />);
    expect(screen.queryByTestId('snowfall-effect')).toBeNull();
  });

  it('generates deterministic snowflakes within all visual and timing bounds', () => {
    const a = generateSnowflakes(60);
    const b = generateSnowflakes(60);
    expect(a).toEqual(b);
    expect(a).toHaveLength(60);

    let sparkleCount = 0;
    let champagneCount = 0;
    for (const flake of a) {
      expect(flake.sizePx).toBeGreaterThanOrEqual(1);
      expect(flake.sizePx).toBeLessThanOrEqual(5);
      expect(flake.leftPercent).toBeGreaterThanOrEqual(0);
      expect(flake.leftPercent).toBeLessThanOrEqual(100);
      expect(flake.durationSec).toBeGreaterThanOrEqual(12);
      expect(flake.durationSec).toBeLessThanOrEqual(26);
      expect(flake.delaySec).toBeLessThanOrEqual(0);
      expect(flake.delaySec).toBeGreaterThanOrEqual(-flake.durationSec);
      expect(flake.driftPx).toBeGreaterThanOrEqual(-28);
      expect(flake.driftPx).toBeLessThanOrEqual(28);
      expect(flake.opacity).toBeGreaterThanOrEqual(0.22);
      expect(flake.opacity).toBeLessThanOrEqual(0.82);
      if (flake.sparkle) sparkleCount += 1;
      if (flake.champagne) champagneCount += 1;
    }

    expect(sparkleCount).toBeGreaterThan(0);
    expect(champagneCount).toBeGreaterThan(0);
    expect(generateSnowflakes(0)).toEqual([]);
  });

  it('enables seasonal snowfall default only in December, January, and February', () => {
    expect(isWinterSeason(new Date(2026, 11, 15))).toBe(true);
    expect(isWinterSeason(new Date(2027, 0, 2))).toBe(true);
    expect(isWinterSeason(new Date(2027, 1, 28))).toBe(true);
    expect(isWinterSeason(new Date(2027, 2, 1))).toBe(false);
    expect(isWinterSeason(new Date(2027, 5, 15))).toBe(false);
    expect(isWinterSeason(new Date(2027, 10, 30))).toBe(false);
  });

  it('defines theme-aware colors, pointer-events: none, mobile media query, and reduced-motion rules in SnowfallEffect.css', async () => {
    const nodeFsSpecifier = 'node:fs';
    const nodePathSpecifier = 'node:path';
    const fs = (await import(/* @vite-ignore */ nodeFsSpecifier)) as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, encoding: string) => string;
    };
    const path = (await import(/* @vite-ignore */ nodePathSpecifier)) as {
      resolve: (...paths: string[]) => string;
    };
    const cssPath = fs.existsSync(path.resolve('src/components/effects/SnowfallEffect.css'))
      ? path.resolve('src/components/effects/SnowfallEffect.css')
      : path.resolve('frontend/src/components/effects/SnowfallEffect.css');
    const css = fs.readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

    expect(css).toContain('pointer-events: none;');
    expect(css).toContain('position: fixed;');
    expect(css).toContain('z-index: 5;');
    expect(css).toContain('.dark .z-snow-layer');
    expect(css).toContain('rgba(232, 210, 172, 0.68)');
    expect(css).toContain('rgba(145, 152, 165, 0.72)');
    expect(css).toContain('rgba(165, 139, 97, 0.58)');
    expect(css).toContain('@media (max-width: 767px)');
    expect(css).toContain('.z-snow-flake--desktop-only');
    expect(css).toContain('display: none;');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('animation: none !important;');
    expect(css).toContain('translate3d(');
    expect(css).not.toContain('box-shadow');
  });

  it('renders Winter snowfall toggle inside SettingsModal and calls onToggleWinterSnowfall cleanly', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={TEST_PUBLIC_CONFIG}
        settings={TEST_SETTINGS}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={async () => {}}
        onThemeChange={() => {}}
        winterSnowfallEnabled={true}
        onToggleWinterSnowfall={onToggle}
      />
    );

    const toggle = document.getElementById('settings-winter-snowfall') as HTMLInputElement;
    expect(toggle).toBeInTheDocument();
    expect(toggle.checked).toBe(true);
    expect(screen.getByText('Winter snowfall')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(false);

    rerender(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={TEST_PUBLIC_CONFIG}
        settings={TEST_SETTINGS}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={async () => {}}
        onThemeChange={() => {}}
        winterSnowfallEnabled={false}
        onToggleWinterSnowfall={onToggle}
      />
    );

    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('renders interactive ChampagneRippleEffect canvas safely and returns null when disabled', () => {
    const { rerender } = render(<ChampagneRippleEffect enabled={true} />);
    const canvas = screen.getByTestId('champagne-ripple-effect');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(canvas.className).toContain('pointer-events-none');

    rerender(<ChampagneRippleEffect enabled={false} />);
    expect(screen.queryByTestId('champagne-ripple-effect')).toBeNull();
  });
});
