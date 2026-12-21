import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthScreen } from '../components/AuthScreen';
import { Composer } from '../components/Composer';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { MessageList } from '../components/MessageList';
import { SettingsModal } from '../components/SettingsModal';
import { Sidebar } from '../components/Sidebar';
import { ApiError, formatNetworkError, streamChat } from '../lib/api';
import type { FeatureFlags, PublicConfig, UserSettings } from '../types/api';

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

    expect(screen.getByText('What can I help you with?')).toBeInTheDocument();
    expect(screen.getByText('Think, explore, create and discover with Z.')).toBeInTheDocument();
    expect(screen.getByText('Explain a concept')).toBeInTheDocument();
    expect(screen.getByText('Write something')).toBeInTheDocument();
    expect(screen.getByText('Help me code')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Explore an idea'));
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
