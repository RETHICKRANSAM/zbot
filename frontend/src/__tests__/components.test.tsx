import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthScreen } from '../components/AuthScreen';
import { Composer } from '../components/Composer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { MessageList } from '../components/MessageList';
import { SettingsModal } from '../components/SettingsModal';
import { Sidebar } from '../components/Sidebar';
import { applyThemeToDocument, hasSavedThemePreference, useTheme } from '../hooks/useTheme';
import { ApiError, formatNetworkError, streamChat } from '../lib/api';
import type {
  ChatMessage,
  FeatureFlags,
  PublicConfig,
  ThemeMode,
  UpdateSettingsPayload,
  UserSettings,
} from '../types/api';

const R1_FLAGS: FeatureFlags = {
  memory: false,
  documents: false,
  feedback: false,
  web_search: false,
  voice: false,
  export: false,
};

describe('MarkdownRenderer', () => {
  it('sanitizes raw HTML / scripts while rendering formatted code blocks with Copy', () => {
    const md = [
      'Hello **world**',
      '',
      '<script>alert("xss")</script>',
      '',
      '```python',
      'def add(a, b):',
      '    return a + b',
      '```',
    ].join('\n');

    const { container } = render(<MarkdownRenderer content={md} />);
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('world')).toBeInTheDocument();
    expect(screen.getByText('python')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy code block/i })).toBeInTheDocument();
  });
});

describe('Composer', () => {
  it('shows Stop when streaming and hides disabled R2/R3 controls', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();

    const { rerender } = render(
      <Composer
        value="Hi there"
        onChange={() => {}}
        onSend={onSend}
        onStop={onStop}
        isStreaming={false}
        features={R1_FLAGS}
      />
    );

    expect(screen.queryByRole('button', { name: /attach/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /voice/i })).toBeNull();

    const sendBtn = screen.getByRole('button', { name: /send message/i });
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(
      <Composer
        value=""
        onChange={() => {}}
        onSend={onSend}
        onStop={onStop}
        isStreaming={true}
        features={R1_FLAGS}
      />
    );

    const stopBtn = screen.getByRole('button', { name: /stop generating/i });
    fireEvent.click(stopBtn);
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(
      <Composer
        value="With documents"
        onChange={() => {}}
        onSend={onSend}
        onStop={onStop}
        isStreaming={false}
        features={{ ...R1_FLAGS, documents: true }}
      />
    );
    expect(screen.getByRole('button', { name: /attach document/i })).toBeInTheDocument();
  });
});

describe('Sidebar', () => {
  it('renders error retry state and conversation rename/delete controls', async () => {
    const onRetry = vi.fn();
    const onRename = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <Sidebar
        isOpen={false}
        desktopOpen={true}
        onCloseMobile={() => {}}
        conversations={[]}
        activeConversationId={null}
        loading={false}
        error="Failed to load chats"
        searchQuery=""
        onSearchChange={() => {}}
        onRetryLoad={onRetry}
        onNewChat={() => {}}
        onSelectConversation={() => {}}
        onRenameConversation={onRename}
        onDeleteConversation={onDelete}
        userEmail="alice@example.com"
        displayName="Alice"
        isDark={false}
        onToggleTheme={() => {}}
        onOpenSettings={() => {}}
        onSignOut={() => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <Sidebar
        isOpen={false}
        desktopOpen={true}
        onCloseMobile={() => {}}
        conversations={[
          {
            id: 'conv-1',
            user_id: 'user-1',
            title: 'Python Debugging',
            created_at: '2026-12-05T00:00:00Z',
            updated_at: '2026-12-05T00:00:00Z',
          },
        ]}
        activeConversationId="conv-1"
        loading={false}
        error={null}
        searchQuery=""
        onSearchChange={() => {}}
        onRetryLoad={onRetry}
        onNewChat={() => {}}
        onSelectConversation={() => {}}
        onRenameConversation={onRename}
        onDeleteConversation={onDelete}
        userEmail="alice@example.com"
        displayName="Alice"
        isDark={false}
        onToggleTheme={() => {}}
        onOpenSettings={() => {}}
        onSignOut={() => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /rename python debugging/i }));
    const titleInput = screen.getByRole('textbox', { name: /edit conversation title/i });
    fireEvent.change(titleInput, { target: { value: 'Updated Title' } });
    fireEvent.keyDown(titleInput, { key: 'Enter' });

    await waitFor(() => {
      expect(onRename).toHaveBeenCalledWith('conv-1', 'Updated Title');
    });

    fireEvent.click(screen.getByRole('button', { name: /delete python debugging/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm delete python debugging/i }));

    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith('conv-1');
    });
  });
});

describe('SettingsModal & AuthScreen', () => {
  it('saves updated provider, model, temperature, and theme in SettingsModal', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onThemeChange = vi.fn();

    const publicConfig: PublicConfig = {
      app_name: 'Z Chatbot API',
      default_provider: 'openai',
      default_model: 'gpt-4o-mini',
      default_temperature: 0.4,
      default_max_tokens: 2048,
      default_system_prompt: 'Helpful assistant.',
      providers: [
        { id: 'openai', label: 'OpenAI', models: ['gpt-4o-mini', 'gpt-4o'] },
        { id: 'openrouter', label: 'OpenRouter', models: ['anthropic/claude-3.5-sonnet'] },
      ],
      features: R1_FLAGS,
    };

    const settings: UserSettings = {
      id: 'user-1',
      email: 'alice@example.com',
      display_name: 'Alice',
      avatar_url: null,
      theme: 'light',
      provider: 'openai',
      model: 'gpt-4o-mini',
      temperature: 0.4,
      max_tokens: 2048,
      system_prompt: 'Helpful assistant.',
      web_search_enabled: true,
      features: R1_FLAGS,
    };

    render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={publicConfig}
        settings={settings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={onSave}
        onThemeChange={onThemeChange}
      />
    );

    expect(screen.queryByRole('heading', { name: /voice & speech/i })).toBeNull();

    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openrouter' } });
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'openrouter',
          model: 'anthropic/claude-3.5-sonnet',
          theme: 'dark',
        })
      );
    });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('voice_enabled');
  });

  it('switches between Sign In and Create Account tabs in AuthScreen', () => {
    render(<AuthScreen theme="light" isDark={false} onToggleTheme={() => {}} />);
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Create Account' }));
    expect(screen.getByRole('button', { name: 'Create Account' })).toBeInTheDocument();
  });
});

describe('Monochrome Glassmorphism Redesign UI', () => {
  it('renders the monochrome welcome screen with 4 starter cards', () => {
    const onSelectPrompt = vi.fn();
    render(
      <MessageList
        messages={[]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={onSelectPrompt}
        onRegenerate={() => {}}
      />
    );

    expect(screen.getByText(/intelligence, refined\./i)).toBeInTheDocument();
    expect(screen.getByText(/What shall we explore\?/)).toBeInTheDocument();
    expect(screen.getByText('Think deeper. Create freely. Discover more.')).toBeInTheDocument();
    expect(screen.getByText('Explore a topic')).toBeInTheDocument();
    expect(screen.getByText('Build something')).toBeInTheDocument();
    expect(screen.getByText('Learn with Z')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Search the web'));
    expect(onSelectPrompt).toHaveBeenCalledTimes(1);
  });

  it('supports Composer model selector and image upload button while keeping Sidebar image entry working', () => {
    const onSelectModel = vi.fn();
    const onUploadImage = vi.fn();
    const onSelectWorkspaceMode = vi.fn();

    render(
      <>
        <Sidebar
          isOpen={false}
          desktopOpen={true}
          onCloseMobile={() => {}}
          conversations={[]}
          activeConversationId={null}
          loading={false}
          error={null}
          searchQuery=""
          onSearchChange={() => {}}
          onRetryLoad={() => {}}
          onNewChat={() => {}}
          onSelectConversation={() => {}}
          onRenameConversation={async () => {}}
          onDeleteConversation={async () => {}}
          userEmail="alice@example.com"
          displayName="Alice"
          isDark={true}
          onToggleTheme={() => {}}
          onOpenSettings={() => {}}
          onSignOut={() => {}}
          imageGenerationEnabled={true}
          workspaceMode="chat"
          onSelectWorkspaceMode={onSelectWorkspaceMode}
        />
        <Composer
          value="Test"
          onChange={() => {}}
          onSend={() => {}}
          onStop={() => {}}
          isStreaming={false}
          features={R1_FLAGS}
          imageGenerationEnabled={true}
          onUploadImage={onUploadImage}
          models={['gemini-3.5-flash-lite', 'gemini-2.5-flash']}
          selectedModel="gemini-3.5-flash-lite"
          onSelectModel={onSelectModel}
        />
      </>
    );

    fireEvent.click(screen.getByRole('button', { name: /image generation/i }));
    expect(onSelectWorkspaceMode).toHaveBeenCalledWith('images');

    fireEvent.change(screen.getByLabelText('Select AI model'), {
      target: { value: 'gemini-2.5-flash' },
    });
    expect(onSelectModel).toHaveBeenCalledWith('gemini-2.5-flash');

    const imgFile = new File([new Uint8Array([137, 80, 78, 71])], 'test.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Upload photo file'), {
      target: { files: [imgFile] },
    });
    expect(onUploadImage).toHaveBeenCalledWith(imgFile);
  });
});

describe('API stream resilience & network error formatting', () => {
  it('formats browser network errors clearly while preserving ApiError messages', () => {
    expect(formatNetworkError(new TypeError('network error'))).toMatch(/Connection interrupted/i);
    expect(formatNetworkError(new TypeError('Failed to fetch'))).toMatch(/Connection interrupted/i);
    expect(formatNetworkError(new ApiError(429, 'voice_quota_exhausted', 'ElevenLabs voice quota exceeded.'))).toBe(
      'ElevenLabs voice quota exceeded.'
    );
  });

  it('retries initial transient 503 on streamChat and raises stream_interrupted on premature EOF after delta', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    const encoder = new TextEncoder();

    try {
      // 1st attempt: transient 503 before stream starts; 2nd attempt: partial SSE without done/error
      fetchSpy.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
      const truncatedStream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            encoder.encode(
              ': keep-alive\n\nevent: delta\ndata: {"message_id":"a1","text":"def hello():"}\n\n'
            )
          );
          c.close();
        },
      });
      fetchSpy.mockResolvedValueOnce(
        new Response(truncatedStream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      );

      const deltas: string[] = [];
      await expect(
        streamChat(
          'jwt-test',
          { content: 'write python' },
          {
            onMeta: vi.fn(),
            onRetry: vi.fn(),
            onDelta: (p) => deltas.push(p.text),
            onDone: vi.fn(),
            onError: vi.fn(),
          },
          controller.signal
        )
      ).rejects.toMatchObject({
        status: 502,
        code: 'stream_interrupted',
      });

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(deltas).toEqual(['def hello():']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('aborts stalled streams cleanly when no SSE bytes arrive before idle timeout', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const controller = new AbortController();

    try {
      const hangingStream = new ReadableStream<Uint8Array>({
        start() {
          // Intentionally never enqueue or close to simulate half-open proxy hang
        },
      });
      fetchSpy.mockResolvedValueOnce(
        new Response(hangingStream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      );

      await expect(
        streamChat(
          'jwt-test',
          { content: 'diff between docker' },
          {
            onMeta: vi.fn(),
            onRetry: vi.fn(),
            onDelta: vi.fn(),
            onDone: vi.fn(),
            onError: vi.fn(),
          },
          controller.signal,
          40
        )
      ).rejects.toMatchObject({
        status: 504,
        code: 'stream_timeout',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

const NON_MONOCHROME_COLOR_CLASS_RE =
  /(?:^|\s)(?:[a-z0-9-]+:)*(?:bg|text|border|ring|from|to|via|fill|stroke|accent|shadow|outline|decoration)-(?:blue|purple|indigo|violet|cyan|sky|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|mocha|stone|slate|zinc|gray|neutral)(?:-|\b)|\bmocha\b/i;

function assertMonochromeDom(root: HTMLElement) {
  const nodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>('[class]'))];
  expect(nodes.length).toBeGreaterThan(0);
  for (const el of nodes) {
    const cls = el.getAttribute('class') || '';
    expect(cls).not.toMatch(NON_MONOCHROME_COLOR_CLASS_RE);
  }
}

function createMatchMediaStub(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === 'function') {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      }
    },
    addListener: (listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeListener: (listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  const matchMediaMock = vi.fn().mockImplementation(() => mql);
  vi.stubGlobal('matchMedia', matchMediaMock);
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: matchMediaMock,
  });

  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next, media: '(prefers-color-scheme: dark)' } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

const THEME_TEST_PUBLIC_CONFIG: PublicConfig = {
  app_name: 'Z Chatbot API',
  default_provider: 'openai',
  default_model: 'gpt-4o-mini',
  default_temperature: 0.4,
  default_max_tokens: 2048,
  default_system_prompt: 'Helpful assistant.',
  providers: [{ id: 'openai', label: 'OpenAI', models: ['gpt-4o-mini', 'gpt-4o'] }],
  features: R1_FLAGS,
};

function ThemeSettingsHarness({
  initialTheme,
  isOpen = true,
  onSave = vi.fn().mockResolvedValue(undefined),
  onClose = vi.fn(),
}: {
  initialTheme?: ThemeMode;
  isOpen?: boolean;
  onSave?: (payload: UpdateSettingsPayload) => Promise<void>;
  onClose?: () => void;
}) {
  const { theme, setTheme, isDark } = useTheme(initialTheme);
  const settings: UserSettings = {
    id: 'user-1',
    email: 'alice@example.com',
    display_name: 'Alice',
    avatar_url: null,
    theme,
    provider: 'openai',
    model: 'gpt-4o-mini',
    temperature: 0.4,
    max_tokens: 2048,
    system_prompt: 'Helpful assistant.',
    web_search_enabled: true,
    features: R1_FLAGS,
  };

  return (
    <div>
      <span data-testid="active-theme">{theme}</span>
      <span data-testid="is-dark">{String(isDark)}</span>
      <SettingsModal
        isOpen={isOpen}
        onClose={onClose}
        publicConfig={THEME_TEST_PUBLIC_CONFIG}
        settings={settings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={onSave}
        onThemeChange={setTheme}
      />
    </div>
  );
}

describe('Pearl-White Light Theme & Monochrome Compliance', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('defines exact ZENITH GLASS light (Champagne Crystal) and dark (Smoked Mocha) theme tokens under :where(:root, .light) and .dark', async () => {
    const nodeFsSpecifier = 'node:fs';
    const nodePathSpecifier = 'node:path';
    const fs = (await import(/* @vite-ignore */ nodeFsSpecifier)) as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, encoding: string) => string;
    };
    const path = (await import(/* @vite-ignore */ nodePathSpecifier)) as {
      resolve: (...paths: string[]) => string;
    };
    const cssPath = fs.existsSync(path.resolve('src/index.css'))
      ? path.resolve('src/index.css')
      : path.resolve('frontend/src/index.css');
    const indexCss = fs.readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

    const baseLayerMatch = indexCss.match(/@layer base\s*\{([\s\S]*?)\n\s*body\s*\{/);
    expect(baseLayerMatch).not.toBeNull();
    const baseTokensSection = baseLayerMatch![1];

    const lightBlockMatch = baseTokensSection.match(/:where\(:root,\s*\.light\)\s*\{([\s\S]*?)\n\s*\}/);
    const darkBlockMatch = baseTokensSection.match(/\.dark\s*\{([\s\S]*?)\n\s*\}/);

    expect(lightBlockMatch).not.toBeNull();
    expect(darkBlockMatch).not.toBeNull();

    const lightBlock = lightBlockMatch![1];
    const darkBlock = darkBlockMatch![1];

    expect(lightBlock).toContain('color-scheme: light;');
    expect(lightBlock).toContain('--bg-primary: #F7F5F0;');
    expect(lightBlock).toContain('--bg-secondary: #EAE4D8;');
    expect(lightBlock).toContain('--glass-bg: rgba(255, 255, 255, 0.55);');
    expect(lightBlock).toContain('--glass-bg-strong: rgba(255, 255, 255, 0.72);');
    expect(lightBlock).toContain('--glass-border: rgba(165, 139, 97, 0.18);');
    expect(lightBlock).toContain('--text-primary: #24221F;');
    expect(lightBlock).toContain('--text-secondary: #5E574D;');
    expect(lightBlock).toContain('--accent-silver: #A58B61;');
    expect(lightBlock).toContain('--z-champagne: #D6C3A0;');
    expect(lightBlock).toContain('--z-text-muted: #665E53;');
    expect(lightBlock).toContain('--z-accent: #7A6340;');

    expect(darkBlock).toContain('color-scheme: dark;');
    expect(darkBlock).toContain('--bg-primary: #151311;');
    expect(darkBlock).toContain('--bg-secondary: #29221F;');
    expect(darkBlock).toContain('--glass-bg: rgba(41, 34, 31, 0.64);');
    expect(darkBlock).toContain('--text-primary: #F2E9DC;');
    expect(darkBlock).toContain('--text-secondary: #B0A397;');
    expect(darkBlock).toContain('--accent-silver: #C5A77B;');
    expect(darkBlock).toContain('--z-champagne: #C5A77B;');
    expect(darkBlock).toContain('--z-mocha: #49392F;');
    expect(darkBlock).toContain('--z-text-muted: #9F9184;');

    expect(indexCss).toContain('.font-editorial');
    expect(indexCss).toContain('Cormorant Garamond');
  });

  it('toggles light/dark/system via useTheme & SettingsModal controls and persists zchatbot-theme across reloads', async () => {
    const mediaStub = createMatchMediaStub(false);
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    expect(hasSavedThemePreference()).toBe(false);

    const { rerender, unmount } = render(
      <ThemeSettingsHarness onSave={onSave} onClose={onClose} />
    );

    const quickGroup = screen.getByRole('group', { name: 'Quick theme mode' });
    const lightBtn = within(quickGroup).getByRole('button', { name: 'light' });
    const darkBtn = within(quickGroup).getByRole('button', { name: 'dark' });
    const systemBtn = within(quickGroup).getByRole('button', { name: 'system' });
    const themeSelect = document.getElementById('settings-theme') as HTMLSelectElement;

    expect(themeSelect).toBeInstanceOf(HTMLSelectElement);
    expect(screen.getByTestId('active-theme')).toHaveTextContent('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement).not.toHaveClass('light');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    // Switch dark -> light via quick monochrome button
    fireEvent.click(lightBtn);
    expect(localStorage.getItem('zchatbot-theme')).toBe('light');
    expect(hasSavedThemePreference()).toBe(true);
    expect(screen.getByTestId('active-theme')).toHaveTextContent('light');
    expect(screen.getByTestId('is-dark')).toHaveTextContent('false');
    expect(themeSelect.value).toBe('light');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(darkBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('light');

    // Switch light -> dark via <select id="settings-theme">
    fireEvent.change(themeSelect, { target: { value: 'dark' } });
    expect(localStorage.getItem('zchatbot-theme')).toBe('dark');
    expect(screen.getByTestId('active-theme')).toHaveTextContent('dark');
    expect(screen.getByTestId('is-dark')).toHaveTextContent('true');
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement).not.toHaveClass('light');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    // Switch dark -> system (OS prefers light first, then flips to dark)
    fireEvent.click(systemBtn);
    expect(localStorage.getItem('zchatbot-theme')).toBe('system');
    expect(themeSelect.value).toBe('system');
    expect(systemBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('is-dark')).toHaveTextContent('false');
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('light');

    act(() => {
      mediaStub.setMatches(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId('is-dark')).toHaveTextContent('true');
    });
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement).not.toHaveClass('light');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    // Save light theme explicitly and ensure re-render + close-without-save behavior stay accurate
    fireEvent.click(lightBtn);
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: 'light' }));
    });

    rerender(<ThemeSettingsHarness onSave={onSave} onClose={onClose} />);
    expect(localStorage.getItem('zchatbot-theme')).toBe('light');
    expect(document.documentElement).toHaveClass('light');

    // Uncommitted change in modal reverts cleanly on Close
    fireEvent.change(themeSelect, { target: { value: 'dark' } });
    expect(document.documentElement).toHaveClass('dark');
    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('zchatbot-theme')).toBe('light');
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');

    // Simulate fresh page reload: unmount, wipe DOM root classes, re-apply from localStorage & remount
    unmount();
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';

    expect(hasSavedThemePreference()).toBe(true);
    applyThemeToDocument(localStorage.getItem('zchatbot-theme') as ThemeMode);
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('light');

    render(<ThemeSettingsHarness onSave={onSave} onClose={onClose} />);
    expect(screen.getByTestId('active-theme')).toHaveTextContent('light');
    expect(screen.getByTestId('is-dark')).toHaveTextContent('false');
    expect((document.getElementById('settings-theme') as HTMLSelectElement).value).toBe('light');
    expect(
      within(screen.getByRole('group', { name: 'Quick theme mode' })).getByRole('button', {
        name: 'light',
      })
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('maintains strict monochrome CSS compliance on Welcome and Chat surfaces under .light', () => {
    applyThemeToDocument('light');
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');

    const chatMessages: ChatMessage[] = [
      {
        id: 'user-light-1',
        conversation_id: 'conv-light-1',
        user_id: 'user-1',
        role: 'user',
        content: 'Show me a monochrome Pearl-White code example.',
        status: 'completed',
        model: null,
        metadata: {},
        created_at: '2026-12-22T10:00:00Z',
        updated_at: '2026-12-22T10:00:00Z',
      },
      {
        id: 'assistant-light-1',
        conversation_id: 'conv-light-1',
        user_id: 'user-1',
        role: 'assistant',
        content: [
          '### Pearl-White Theme',
          '',
          '> Pure monochrome contrast with zero Tailwind named color classes.',
          '',
          '```ts',
          'export const bgPrimary = "#F8F9FC";',
          '```',
          '',
          'Inline `token` and [docs](https://example.com).',
        ].join('\n'),
        status: 'completed',
        model: 'gemini-3.5-flash-lite',
        metadata: {
          web_search: {
            status: 'grounded',
            queries: ['pearl white glassmorphism'],
            sources: [{ title: 'Design Spec', uri: 'https://example.com/spec', domain: 'example.com' }],
          },
        },
        created_at: '2026-12-22T10:00:05Z',
        updated_at: '2026-12-22T10:00:05Z',
      },
      {
        id: 'assistant-light-err',
        conversation_id: 'conv-light-1',
        user_id: 'user-1',
        role: 'assistant',
        content: '',
        status: 'error',
        model: 'gemini-3.5-flash-lite',
        metadata: {
          error_message: 'Transient upstream error',
        },
        created_at: '2026-12-22T10:00:10Z',
        updated_at: '2026-12-22T10:00:10Z',
      },
    ];

    const lightFeatures: FeatureFlags = {
      ...R1_FLAGS,
      documents: true,
      web_search: true,
      voice: true,
    };

    const welcomeRender = render(
      <div>
        <Sidebar
          isOpen={false}
          desktopOpen={true}
          onCloseMobile={() => {}}
          conversations={[
            {
              id: 'conv-light-1',
              user_id: 'user-1',
              title: 'Light Theme Review',
              created_at: '2026-12-22T10:00:00Z',
              updated_at: '2026-12-22T10:00:00Z',
            },
          ]}
          activeConversationId={null}
          loading={false}
          error={null}
          searchQuery=""
          onSearchChange={() => {}}
          onRetryLoad={() => {}}
          onNewChat={() => {}}
          onSelectConversation={() => {}}
          onRenameConversation={async () => {}}
          onDeleteConversation={async () => {}}
          userEmail="alice@example.com"
          displayName="Alice"
          isDark={false}
          onToggleTheme={() => {}}
          onOpenSettings={() => {}}
          onSignOut={() => {}}
          imageGenerationEnabled={true}
          workspaceMode="chat"
          onSelectWorkspaceMode={() => {}}
        />
        <MessageList
          messages={[]}
          loading={false}
          error={null}
          isStreaming={false}
          retryNotice={null}
          onRetryLoad={() => {}}
          onSelectPrompt={() => {}}
          onRegenerate={() => {}}
        />
        <Composer
          value="Ask in light mode"
          onChange={() => {}}
          onSend={() => {}}
          onStop={() => {}}
          isStreaming={false}
          features={lightFeatures}
          webSearchEnabled={true}
          onToggleWebSearch={() => {}}
          imageGenerationEnabled={true}
          onUploadImage={() => {}}
          models={['gemini-3.5-flash-lite']}
          selectedModel="gemini-3.5-flash-lite"
          onSelectModel={() => {}}
        />
      </div>
    );

    expect(screen.getByText(/What shall we explore\?/)).toBeInTheDocument();
    assertMonochromeDom(welcomeRender.container);
    welcomeRender.unmount();

    const chatRender = render(
      <div>
        <MessageList
          messages={chatMessages}
          loading={false}
          error={null}
          isStreaming={false}
          retryNotice={null}
          onRetryLoad={() => {}}
          onSelectPrompt={() => {}}
          onRegenerate={() => {}}
          voiceEnabled={true}
        />
        <Composer
          value=""
          onChange={() => {}}
          onSend={() => {}}
          onStop={() => {}}
          isStreaming={true}
          features={lightFeatures}
          webSearchEnabled={true}
          onToggleWebSearch={() => {}}
          imageGenerationEnabled={true}
          onUploadImage={() => {}}
          models={['gemini-3.5-flash-lite']}
          selectedModel="gemini-3.5-flash-lite"
          onSelectModel={() => {}}
        />
        <ThemeSettingsHarness initialTheme="light" />
      </div>
    );

    expect(screen.getByText('Pearl-White Theme')).toBeInTheDocument();
    expect(screen.getByText('Web search completed.')).toBeInTheDocument();
    assertMonochromeDom(chatRender.container);
  });

  it('renders dynamic editorial greeting based on local time of day', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 9, 30, 0));
      const { unmount: unmountMorning } = render(
        <MessageList
          messages={[]}
          loading={false}
          error={null}
          isStreaming={false}
          retryNotice={null}
          onRetryLoad={() => {}}
          onSelectPrompt={() => {}}
          onRegenerate={() => {}}
        />
      );
      expect(screen.getByText(/Good morning\./)).toBeInTheDocument();
      unmountMorning();

      vi.setSystemTime(new Date(2026, 11, 31, 14, 15, 0));
      const { unmount: unmountAfternoon } = render(
        <MessageList
          messages={[]}
          loading={false}
          error={null}
          isStreaming={false}
          retryNotice={null}
          onRetryLoad={() => {}}
          onSelectPrompt={() => {}}
          onRegenerate={() => {}}
        />
      );
      expect(screen.getByText(/Good afternoon\./)).toBeInTheDocument();
      unmountAfternoon();

      vi.setSystemTime(new Date(2026, 11, 31, 20, 45, 0));
      render(
        <MessageList
          messages={[]}
          loading={false}
          error={null}
          isStreaming={false}
          retryNotice={null}
          onRetryLoad={() => {}}
          onSelectPrompt={() => {}}
          onRegenerate={() => {}}
        />
      );
      expect(screen.getByText(/Good evening\./)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to a monogram initial when a web search source favicon fails to load', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u-fav',
        conversation_id: 'c-fav',
        user_id: 'user-1',
        role: 'user',
        content: 'Latest release notes?',
        model: null,
        status: 'completed',
        created_at: '2026-12-31T08:00:00Z',
        updated_at: '2026-12-31T08:00:00Z',
        metadata: {},
      },
      {
        id: 'a-fav',
        conversation_id: 'c-fav',
        user_id: 'user-1',
        role: 'assistant',
        content: 'Here is the summary [1].',
        model: 'gemini-3.5-flash-lite',
        status: 'completed',
        created_at: '2026-12-31T08:00:02Z',
        updated_at: '2026-12-31T08:00:02Z',
        metadata: {
          web_search: {
            status: 'grounded',
            queries: ['release notes'],
            sources: [
              {
                title: 'Example Docs',
                uri: 'https://docs.example.org/releases',
                domain: 'docs.example.org',
                published_date: '2026-12-01',
              },
            ],
          },
        },
      },
    ];

    const { container } = render(
      <MessageList
        messages={messages}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    const toggle = screen.queryByRole('button', { name: /Sources \(1\)/i });
    if (toggle && toggle.getAttribute('aria-expanded') === 'false') {
      fireEvent.click(toggle);
    }

    const img = container.querySelector('img[src*="favicons"]') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector('img[src*="favicons"]')).toBeNull();
    expect(screen.getByText('D')).toBeInTheDocument();
  });

  it('renders the collapsed icon-only desktop sidebar rail and expands on search click', () => {
    const onCollapseDesktop = vi.fn();
    const onNewChat = vi.fn();
    const onOpenSettings = vi.fn();

    const { container } = render(
      <Sidebar
        isOpen={false}
        desktopOpen={false}
        onCloseMobile={() => {}}
        onCollapseDesktop={onCollapseDesktop}
        conversations={[]}
        activeConversationId={null}
        loading={false}
        error={null}
        searchQuery=""
        onSearchChange={() => {}}
        onRetryLoad={() => {}}
        onNewChat={onNewChat}
        onSelectConversation={() => {}}
        onRenameConversation={async () => {}}
        onDeleteConversation={async () => {}}
        userEmail="alice@example.com"
        displayName="Alice"
        isDark={false}
        onToggleTheme={() => {}}
        onOpenSettings={onOpenSettings}
        onSignOut={() => {}}
      />
    );

    const aside = container.querySelector('aside');
    expect(aside).toHaveAttribute('data-collapsed', 'true');
    const rail = container.querySelector('[data-rail="true"]');
    expect(rail).not.toBeNull();
    expect(rail?.className).toContain('w-[68px]');

    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));
    expect(onNewChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Search conversations' }));
    expect(onCollapseDesktop).toHaveBeenCalledTimes(1);
  });
});
