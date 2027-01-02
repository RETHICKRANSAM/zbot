import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomCursor } from '../components/effects/CustomCursor';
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
  id: 'user-cursor-1',
  email: 'cursor@example.com',
  display_name: 'Elena',
  avatar_url: null,
  theme: 'light',
  provider: 'gemini',
  model: 'gemini-3.5-flash-lite',
  temperature: 0.7,
  max_tokens: 2048,
  system_prompt: 'You are Z.',
  web_search_enabled: true,
  features: BASE_FLAGS,
};

function mockMatchMedia(opts: { finePointer?: boolean; reducedMotion?: boolean } = {}) {
  const { finePointer = true, reducedMotion = false } = opts;
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('pointer: fine')
        ? finePointer
        : query.includes('prefers-reduced-motion: reduce')
        ? reducedMotion
        : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  );
}

describe('CustomCursor', () => {
  afterEach(() => {
    document.body.classList.remove('has-custom-cursor');
    vi.unstubAllGlobals();
  });

  it('renders dot and ring on desktop fine-pointer devices and toggles body class cleanly', () => {
    mockMatchMedia({ finePointer: true, reducedMotion: false });
    const { rerender, unmount } = render(<CustomCursor enabled={true} />);

    const layer = screen.getByTestId('custom-cursor');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('custom-cursor-ring')).toBeInTheDocument();
    expect(screen.getByTestId('custom-cursor-dot')).toBeInTheDocument();
    expect(document.body.classList.contains('has-custom-cursor')).toBe(true);

    rerender(<CustomCursor enabled={false} />);
    expect(screen.queryByTestId('custom-cursor')).toBeNull();
    expect(document.body.classList.contains('has-custom-cursor')).toBe(false);

    rerender(<CustomCursor enabled={true} />);
    expect(document.body.classList.contains('has-custom-cursor')).toBe(true);
    unmount();
    expect(document.body.classList.contains('has-custom-cursor')).toBe(false);
  });

  it('auto-disables on touch/coarse devices and when prefers-reduced-motion is enabled', () => {
    mockMatchMedia({ finePointer: false, reducedMotion: false });
    const { rerender } = render(<CustomCursor enabled={true} />);
    expect(screen.queryByTestId('custom-cursor')).toBeNull();
    expect(document.body.classList.contains('has-custom-cursor')).toBe(false);

    mockMatchMedia({ finePointer: true, reducedMotion: true });
    rerender(<CustomCursor enabled={true} />);
    expect(screen.queryByTestId('custom-cursor')).toBeNull();
    expect(document.body.classList.contains('has-custom-cursor')).toBe(false);
  });

  it('morphs cleanly for pointer, text, disabled targets and press states', () => {
    mockMatchMedia({ finePointer: true, reducedMotion: false });
    render(
      <div>
        <CustomCursor enabled={true} />
        <button data-testid="action-btn">Send</button>
        <input data-testid="chat-input" type="text" />
        <button data-testid="disabled-btn" disabled>
          Disabled
        </button>
      </div>
    );

    const ring = screen.getByTestId('custom-cursor-ring');
    const dot = screen.getByTestId('custom-cursor-dot');

    fireEvent.pointerMove(screen.getByTestId('action-btn'), { clientX: 120, clientY: 80 });
    expect(ring).toHaveAttribute('data-visible', 'true');
    expect(ring).toHaveAttribute('data-mode', 'pointer');
    expect(dot).toHaveAttribute('data-mode', 'pointer');

    fireEvent.pointerDown(screen.getByTestId('action-btn'), { clientX: 120, clientY: 80 });
    expect(ring).toHaveAttribute('data-pressed', 'true');
    expect(dot).toHaveAttribute('data-pressed', 'true');

    fireEvent.pointerUp(screen.getByTestId('action-btn'));
    expect(ring).toHaveAttribute('data-pressed', 'false');

    fireEvent.pointerMove(screen.getByTestId('chat-input'), { clientX: 200, clientY: 220 });
    expect(ring).toHaveAttribute('data-mode', 'text');
    expect(dot).toHaveAttribute('data-mode', 'text');

    fireEvent.pointerMove(screen.getByTestId('disabled-btn'), { clientX: 260, clientY: 220 });
    expect(ring).toHaveAttribute('data-mode', 'disabled');
    expect(dot).toHaveAttribute('data-mode', 'disabled');
  });

  it('renders Custom cursor toggle in SettingsModal and fires callback', () => {
    const onToggle = vi.fn();
    render(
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
        customCursorEnabled={true}
        onToggleCustomCursor={onToggle}
      />
    );

    const toggle = document.getElementById('settings-custom-cursor') as HTMLInputElement;
    expect(toggle).toBeInTheDocument();
    expect(toggle.checked).toBe(true);
    expect(screen.getByText('Custom cursor')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(false);
  });
});
