import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import {
  SUPPORTED_VOICE_LANGUAGES,
  type ChatMessage,
  type Conversation,
  type FeatureFlags,
  type PublicConfig,
  type StreamCallbacks,
  type UserSettings,
} from '../types/api';

const mockGetSession = vi.fn();
const mockOnAuthStateChange = vi.fn();
const mockSignOut = vi.fn();
const mockRefreshSession = vi.fn();

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      refreshSession: (...args: unknown[]) => mockRefreshSession(...args),
    },
  },
}));

const mockFetchPublicConfig = vi.fn();
const mockFetchSettings = vi.fn();
const mockUpdateSettings = vi.fn();
const mockListConversations = vi.fn();
const mockGetConversationDetail = vi.fn();
const mockStreamChat = vi.fn();
const mockEditChatMessageStream = vi.fn();
const mockStopChatStream = vi.fn();
const mockListMemories = vi.fn();
const mockCreateMemory = vi.fn();
const mockListDocuments = vi.fn();
const mockUploadDocument = vi.fn();
const mockListFeedback = vi.fn();
const mockSubmitFeedback = vi.fn();
const mockExportAccountData = vi.fn();
const mockDeleteAccountData = vi.fn();
const mockSynthesizeVoice = vi.fn();
const mockSynthesizeVoiceStream = vi.fn();

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    fetchPublicConfig: (...args: unknown[]) => mockFetchPublicConfig(...args),
    fetchSettings: (...args: unknown[]) => mockFetchSettings(...args),
    updateSettings: (...args: unknown[]) => mockUpdateSettings(...args),
    listConversations: (...args: unknown[]) => mockListConversations(...args),
    getConversationDetail: (...args: unknown[]) => mockGetConversationDetail(...args),
    streamChat: (...args: unknown[]) => mockStreamChat(...args),
    editChatMessageStream: (...args: unknown[]) => mockEditChatMessageStream(...args),
    stopChatStream: (...args: unknown[]) => mockStopChatStream(...args),
    listMemories: (...args: unknown[]) => mockListMemories(...args),
    createMemory: (...args: unknown[]) => mockCreateMemory(...args),
    listDocuments: (...args: unknown[]) => mockListDocuments(...args),
    uploadDocument: (...args: unknown[]) => mockUploadDocument(...args),
    listFeedback: (...args: unknown[]) => mockListFeedback(...args),
    submitFeedback: (...args: unknown[]) => mockSubmitFeedback(...args),
    exportAccountData: (...args: unknown[]) => mockExportAccountData(...args),
    deleteAccountData: (...args: unknown[]) => mockDeleteAccountData(...args),
    synthesizeVoice: (...args: unknown[]) => mockSynthesizeVoice(...args),
    synthesizeVoiceStream: (...args: unknown[]) => mockSynthesizeVoiceStream(...args),
  };
});

import App from '../App';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { SettingsModal } from '../components/SettingsModal';
import { Sidebar } from '../components/Sidebar';

const ALL_FEATURES: FeatureFlags = {
  memory: true,
  documents: true,
  feedback: true,
  web_search: true,
  voice: true,
  export: true,
};

const NON_MONOCHROME_CLASS_RE =
  /(?:^|\s)(?:[a-z0-9-]+:)*(?:bg|text|border|ring|from|to|via|fill|stroke|accent|shadow|outline|decoration)-(?:blue|purple|indigo|violet|cyan|sky|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|mocha|stone|slate|zinc|gray|neutral)(?:-|\b)|\bmocha\b/i;

function assertMonochromeDom(root: HTMLElement) {
  const nodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>('[class]'))];
  for (const el of nodes) {
    const cls = el.getAttribute('class') || '';
    expect(cls).not.toMatch(NON_MONOCHROME_CLASS_RE);
  }
}

function makeConversation(id: string, title = `Chat ${id}`): Conversation {
  return {
    id,
    user_id: 'user-1',
    title,
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-20T10:00:00Z',
  };
}

function makeMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'assistant',
    content: 'Grounded answer.',
    status: 'completed',
    model: 'gemini-2.5-flash',
    metadata: {},
    created_at: '2026-12-20T10:00:05Z',
    updated_at: '2026-12-20T10:00:05Z',
    ...overrides,
  };
}

const MOCK_SESSION = {
  access_token: 'jwt-wave3',
  token_type: 'bearer',
  expires_in: 3600,
  refresh_token: 'rt-wave3',
  user: {
    id: 'user-1',
    email: 'alice@example.com',
    user_metadata: { full_name: 'Alice' },
  },
} as unknown as Session;

const MOCK_CONFIG: PublicConfig = {
  app_name: 'Z Chatbot API',
  default_provider: 'gemini',
  default_model: 'gemini-2.5-flash',
  default_temperature: 0.4,
  default_max_tokens: 2048,
  default_system_prompt: 'Helpful assistant.',
  providers: [{ id: 'gemini', label: 'Google Gemini', models: ['gemini-2.5-flash'] }],
  features: ALL_FEATURES,
  image_generation_enabled: false,
};

const MOCK_SETTINGS: UserSettings = {
  id: 'user-1',
  email: 'alice@example.com',
  display_name: 'Alice',
  avatar_url: null,
  theme: 'dark',
  provider: 'gemini',
  model: 'gemini-2.5-flash',
  temperature: 0.4,
  max_tokens: 2048,
  system_prompt: 'Helpful assistant.',
  web_search_enabled: true,
  voice_enabled: true,
  voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
  voice_language: 'auto',
  voice_speed: 1.0,
  voice_stability: 0.65,
  voice_similarity_boost: 0.8,
  voice_style: 0.25,
  auto_speak: false,
  memory_enabled: true,
  preferred_language: 'tamil',
  features: ALL_FEATURES,
};

describe('Wave 3 Sidebar triggers & pagination', () => {
  it('gates Memories, Documents, Export Markdown, and Load more pagination buttons cleanly', () => {
    const onOpenMemories = vi.fn();
    const onOpenDocuments = vi.fn();
    const onExport = vi.fn();
    const onLoadMore = vi.fn();

    const baseProps = {
      isOpen: false,
      desktopOpen: true,
      onCloseMobile: () => {},
      conversations: [makeConversation('conv-1', 'RAG Chat')],
      activeConversationId: 'conv-1',
      loading: false,
      error: null,
      searchQuery: '',
      onSearchChange: () => {},
      onRetryLoad: () => {},
      onNewChat: () => {},
      onSelectConversation: () => {},
      onRenameConversation: async () => {},
      onDeleteConversation: async () => {},
      userEmail: 'alice@example.com',
      displayName: 'Alice',
      isDark: true,
      onToggleTheme: () => {},
      onOpenSettings: () => {},
      onSignOut: () => {},
      onOpenMemories,
      onOpenDocuments,
      onExportActiveConversation: onExport,
      onLoadMoreConversations: onLoadMore,
    };

    const { rerender, container } = render(
      <Sidebar
        {...baseProps}
        features={{ memory: false, documents: false, export: false }}
        hasMoreConversations={false}
        canExportActiveConversation={false}
      />
    );

    expect(screen.queryByRole('button', { name: /open memories/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /open documents/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /export active chat/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();

    rerender(
      <Sidebar
        {...baseProps}
        features={ALL_FEATURES}
        hasMoreConversations={true}
        canExportActiveConversation={true}
      />
    );

    assertMonochromeDom(container);
    fireEvent.click(screen.getByRole('button', { name: /open memories/i }));
    fireEvent.click(screen.getByRole('button', { name: /open documents/i }));
    fireEvent.click(screen.getByRole('button', { name: /export active chat/i }));
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));

    expect(onOpenMemories).toHaveBeenCalledTimes(1);
    expect(onOpenDocuments).toHaveBeenCalledTimes(1);
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});

describe('Wave 3 MessageList: Document citations, Feedback, and Inline Edit', () => {
  it('renders expandable document RAG citations card in monochrome style', () => {
    const { container } = render(
      <MessageList
        messages={[
          makeMessage({
            metadata: {
              document_citations: [
                {
                  document_id: 'doc-1',
                  document_name: 'design.pdf',
                  page: 4,
                  label: 'design.pdf, p. 4',
                  similarity: 0.91,
                },
                {
                  document_id: 'doc-2',
                  document_name: 'notes.md',
                  page: 1,
                  label: 'notes.md, p. 1',
                  similarity: 0.78,
                },
              ],
            },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    assertMonochromeDom(container);
    expect(screen.getByText('From your documents')).toBeInTheDocument();
    expect(screen.getByText('design.pdf, p. 4')).toBeInTheDocument();
    expect(screen.getByText('Page 4 · 91% match')).toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: /citations \(2\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('design.pdf, p. 4')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('design.pdf, p. 4')).toBeInTheDocument();
  });

  it('renders thumbs up/down feedback on completed assistant messages only', () => {
    const onSubmitFeedback = vi.fn();

    render(
      <MessageList
        messages={[
          makeMessage({ id: 'a-done', status: 'completed', content: 'Done reply' }),
          makeMessage({ id: 'a-err', status: 'error', content: 'Partial err' }),
          makeMessage({ id: 'a-stream', status: 'streaming', content: 'Streaming...' }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        feedbackEnabled={true}
        feedbackByMessageId={{ 'a-done': 1 }}
        onSubmitFeedback={onSubmitFeedback}
      />
    );

    const upBtns = screen.getAllByRole('button', { name: /mark response helpful/i });
    const downBtns = screen.getAllByRole('button', { name: /mark response not helpful/i });
    expect(upBtns).toHaveLength(1);
    expect(downBtns).toHaveLength(1);
    expect(upBtns[0]).toHaveAttribute('aria-pressed', 'true');
    expect(downBtns[0]).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(downBtns[0]);
    expect(onSubmitFeedback).toHaveBeenCalledWith('a-done', -1);
  });

  it('supports inline Edit & Save/Resend and falls back to draft copy when onSaveEditMessage is omitted', async () => {
    const userMsg = makeMessage({
      id: 'u-1',
      role: 'user',
      content: 'Original question',
      model: null,
    });
    const onSaveEditMessage = vi.fn().mockResolvedValue(undefined);
    const onEditMessage = vi.fn();

    const { rerender } = render(
      <MessageList
        messages={[userMsg]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        onEditMessage={onEditMessage}
        onSaveEditMessage={onSaveEditMessage}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /edit prompt/i }));
    const editor = screen.getByLabelText('Edit message content');
    fireEvent.change(editor, { target: { value: 'Updated question' } });
    fireEvent.click(screen.getByRole('button', { name: /save & resend/i }));

    await waitFor(() => {
      expect(onSaveEditMessage).toHaveBeenCalledWith('u-1', 'Updated question');
    });
    expect(onEditMessage).not.toHaveBeenCalled();

    // Fallback when onSaveEditMessage is omitted
    rerender(
      <MessageList
        messages={[userMsg]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        onEditMessage={onEditMessage}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /edit prompt/i }));
    expect(onEditMessage).toHaveBeenCalledWith('Original question');
  });
});

describe('Wave 3 Composer: browser Web Speech API fallback', () => {
  const origMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const origMediaRecorder = globalThis.MediaRecorder;
  const origSpeech = (window as unknown as Record<string, unknown>).SpeechRecognition;
  const origWebkit = (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

  afterEach(() => {
    if (origMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', origMediaDevices);
    } else {
      delete (navigator as { mediaDevices?: MediaDevices }).mediaDevices;
    }
    globalThis.MediaRecorder = origMediaRecorder;
    (window as unknown as Record<string, unknown>).SpeechRecognition = origSpeech;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = origWebkit;
  });

  it('uses browser SpeechRecognition fallback with live interim transcript when MediaRecorder is unavailable and never auto-starts on mount', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
    // @ts-expect-error simulating browser without MediaRecorder
    globalThis.MediaRecorder = undefined;

    let instance: {
      lang: string;
      onstart: (() => void) | null;
      onend: (() => void) | null;
      onresult: ((ev: unknown) => void) | null;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
    } | null = null;

    class MockSpeechRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onresult: ((ev: unknown) => void) | null = null;
      start = vi.fn(() => {
        this.onstart?.();
      });
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
      constructor() {
        instance = this;
      }
    }

    (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    const onChange = vi.fn();
    render(
      <Composer
        value=""
        onChange={onChange}
        onSend={vi.fn()}
        onStop={vi.fn()}
        isStreaming={false}
        features={ALL_FEATURES}
        voiceLanguage="tamil"
      />
    );

    // Never auto-started on mount; no web search toggle in Composer
    expect(instance).toBeNull();
    expect(screen.queryByRole('button', { name: /web search/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    expect(instance).not.toBeNull();
    expect(instance!.lang).toBe('ta-IN');
    expect(screen.getByText('Listening')).toBeInTheDocument();

    act(() => {
      instance!.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: false, length: 1, 0: { transcript: 'vanakkam', confidence: 0.7 } }],
      });
    });
    expect(screen.getByLabelText('Live transcript')).toHaveTextContent('vanakkam');

    act(() => {
      instance!.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, length: 1, 0: { transcript: 'vanakkam nanba', confidence: 0.95 } }],
      });
    });
    expect(onChange).toHaveBeenCalledWith('vanakkam nanba');

    fireEvent.click(screen.getByRole('button', { name: /stop dictation/i }));
    expect(instance!.stop).toHaveBeenCalledTimes(1);
  });
});

describe('Wave 3 SettingsModal: 15 languages, voice sliders, auto-speak, memory, account & privacy', () => {
  it('renders and saves all new Settings sections in strict monochrome', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onOpenMemories = vi.fn();
    const onExport = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onSignOut = vi.fn();

    const { container } = render(
      <SettingsModal
        isOpen={true}
        onClose={vi.fn()}
        publicConfig={MOCK_CONFIG}
        settings={MOCK_SETTINGS}
        loading={false}
        error={null}
        onRetryLoad={vi.fn()}
        onSave={onSave}
        onThemeChange={vi.fn()}
        userEmail="alice@example.com"
        onOpenMemories={onOpenMemories}
        onExportAccountData={onExport}
        onDeleteAccount={onDelete}
        onSignOut={onSignOut}
      />
    );

    assertMonochromeDom(container);

    const prefLang = screen.getByLabelText('Preferred Language') as HTMLSelectElement;
    const voiceLang = screen.getByLabelText('Language Preference') as HTMLSelectElement;
    expect(Array.from(prefLang.options).map((o) => o.value)).toEqual([...SUPPORTED_VOICE_LANGUAGES]);
    expect(Array.from(voiceLang.options).map((o) => o.value)).toEqual([...SUPPORTED_VOICE_LANGUAGES]);
    expect(prefLang.value).toBe('tamil');

    // Update controls
    fireEvent.change(prefLang, { target: { value: 'hindi' } });
    fireEvent.click(screen.getByLabelText(/auto-speak responses/i));
    fireEvent.change(screen.getByLabelText('Voice Stability'), { target: { value: '0.8' } });
    fireEvent.change(screen.getByLabelText('Voice Style'), { target: { value: '0.45' } });
    fireEvent.click(screen.getByLabelText(/long-term memory/i));

    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          preferred_language: 'hindi',
          auto_speak: true,
          voice_stability: 0.8,
          voice_style: 0.45,
          memory_enabled: false,
        })
      );
    });

    // Account & Logout
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    expect(onSignOut).toHaveBeenCalledTimes(1);

    // Privacy exports & inline delete confirmation
    fireEvent.click(screen.getByRole('button', { name: /export data \(json\)/i }));
    await waitFor(() => expect(onExport).toHaveBeenCalledWith('json'));
    fireEvent.click(screen.getByRole('button', { name: /export data \(markdown\)/i }));
    await waitFor(() => expect(onExport).toHaveBeenCalledWith('markdown'));

    fireEvent.click(screen.getByRole('button', { name: /^delete account$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm delete account/i }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));

    // Open Memories shortcut
    fireEvent.click(screen.getByRole('button', { name: /open memories/i }));
    expect(onOpenMemories).toHaveBeenCalledTimes(1);
  });
});

describe('Wave 3 App integration: pagination, auto-speak, TTS sliders, SSE citations, shortcuts, delete account', () => {
  const originalAudio = globalThis.Audio;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION }, error: null });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mockSignOut.mockResolvedValue({ error: null });
    mockRefreshSession.mockResolvedValue({ data: { session: null }, error: null });
    mockFetchPublicConfig.mockResolvedValue(MOCK_CONFIG);
    mockFetchSettings.mockResolvedValue({ ...MOCK_SETTINGS, auto_speak: true });
    mockUpdateSettings.mockResolvedValue({ ...MOCK_SETTINGS, auto_speak: true });
    mockListFeedback.mockResolvedValue([]);
    mockSubmitFeedback.mockResolvedValue({
      id: 'fb-1',
      message_id: 'a-new-1',
      user_id: 'user-1',
      rating: 1,
    });
    mockListMemories.mockResolvedValue([]);
    mockListDocuments.mockResolvedValue([]);
    mockDeleteAccountData.mockResolvedValue({
      status: 'data_deleted',
      user_id: 'user-1',
      deleted_counts: {},
      auth_user_deleted: false,
      message: 'Deleted.',
    });
    mockSynthesizeVoice.mockResolvedValue(new Blob(['mp3'], { type: 'audio/mpeg' }));

    class MockAudio {
      src: string;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn().mockResolvedValue(undefined);
      pause = vi.fn();
      load = vi.fn();
      removeAttribute = vi.fn();
      constructor(src = '') {
        this.src = src;
      }
    }
    globalThis.Audio = MockAudio as unknown as typeof Audio;
    URL.createObjectURL = vi.fn(() => 'blob:wave3');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    globalThis.Audio = originalAudio;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('paginates conversations with limit=50 and offset, supports keyboard shortcuts, and opens lazy Memories/Documents modals', async () => {
    const firstPage = Array.from({ length: 50 }, (_, i) => makeConversation(`conv-${i}`, `Chat ${i}`));
    const secondPage = [makeConversation('conv-50', 'Chat 50')];

    mockListConversations
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);

    render(<App />);
    await screen.findByRole('button', { name: 'Chat 0' });
    expect(mockListConversations).toHaveBeenNthCalledWith(
      1,
      'jwt-wave3',
      '',
      expect.any(AbortSignal),
      { limit: 50, offset: 0 }
    );

    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await screen.findByRole('button', { name: 'Chat 50' });
    expect(mockListConversations).toHaveBeenNthCalledWith(
      2,
      'jwt-wave3',
      '',
      expect.any(AbortSignal),
      { limit: 50, offset: 50 }
    );

    // Ctrl+K focuses search input
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Search conversations'));
    });

    // Ctrl+, opens Settings modal
    fireEvent.keyDown(window, { key: ',', ctrlKey: true });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Open lazy Memories & Documents modals
    fireEvent.click(screen.getByRole('button', { name: /open memories/i }));
    expect(await screen.findByRole('heading', { name: 'Memories' })).toBeInTheDocument();
    expect(mockListMemories).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: /open documents/i }));
    expect(await screen.findByRole('heading', { name: 'Documents' })).toBeInTheDocument();
    expect(mockListDocuments).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });

    // Alt+N starts new chat
    fireEvent.keyDown(window, { key: 'n', altKey: true });
    expect(await screen.findByText(/What shall we explore\?/)).toBeInTheDocument();
  }, 15000);

  it('auto-speaks ONLY newly completed assistant messages (never historical), forwards voice sliders to TTS, renders SSE document citations, and stops stream on Esc', async () => {
    const conv = makeConversation('conv-1', 'RAG Session');
    const histUser = makeMessage({ id: 'u-hist', role: 'user', content: 'Old Q', model: null });
    const histAssistant = makeMessage({ id: 'a-hist', role: 'assistant', content: 'Old A' });
    mockListConversations.mockResolvedValue([conv]);
    mockGetConversationDetail.mockResolvedValue({
      conversation: conv,
      messages: [histUser, histAssistant],
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'RAG Session' }));
    await screen.findByText('Old A');

    // Historical message MUST NOT auto-speak even with auto_speak: true
    expect(mockSynthesizeVoice).not.toHaveBeenCalled();

    // New streamed message with document_citations SSE -> triggers auto_speak with stability/similarity_boost/style
    mockStreamChat.mockImplementationOnce(
      async (_token: string, _payload: unknown, callbacks: StreamCallbacks) => {
        const userMsg = makeMessage({ id: 'u-new-1', role: 'user', content: 'Check docs', model: null });
        const streamingMsg = makeMessage({ id: 'a-new-1', status: 'streaming', content: '' });
        const doneMsg = makeMessage({
          id: 'a-new-1',
          status: 'completed',
          content: 'Found in design.pdf.',
          metadata: {
            document_citations: [
              {
                document_id: 'doc-1',
                document_name: 'design.pdf',
                page: 2,
                label: 'design.pdf, p. 2',
                similarity: 0.88,
              },
            ],
          },
        });
        callbacks.onMeta({ conversation: conv, user_message: userMsg, assistant_message: streamingMsg });
        callbacks.onDocumentCitations?.({
          message_id: 'a-new-1',
          citations: doneMsg.metadata.document_citations!,
        });
        callbacks.onDelta({ message_id: 'a-new-1', text: 'Found in design.pdf.' });
        callbacks.onDone({ message: doneMsg, status: 'completed' });
      }
    );

    const input = screen.getByLabelText('Message input');
    fireEvent.change(input, { target: { value: 'Check docs' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));

    expect(await screen.findByText('design.pdf, p. 2')).toBeInTheDocument();
    await waitFor(() => {
      expect(mockSynthesizeVoice).toHaveBeenCalledWith(
        'jwt-wave3',
        expect.objectContaining({
          text: 'Found in design.pdf.',
          stability: 0.65,
          similarity_boost: 0.8,
          style: 0.25,
        }),
        expect.any(AbortSignal)
      );
    });

    // Submit feedback on newly completed message
    const upButtons = screen.getAllByRole('button', { name: /mark response helpful/i });
    fireEvent.click(upButtons[upButtons.length - 1]);
    await waitFor(() => {
      expect(mockSubmitFeedback).toHaveBeenCalledWith('jwt-wave3', {
        message_id: 'a-new-1',
        rating: 1,
      });
    });

    // Esc stops an active stream when no modal is open
    mockStreamChat.mockImplementationOnce(
      (_token: string, _payload: unknown, callbacks: StreamCallbacks, signal: AbortSignal) => {
        const userMsg = makeMessage({ id: 'u-stop', role: 'user', content: 'Long task', model: null });
        const streamingMsg = makeMessage({ id: 'a-stop', status: 'streaming', content: 'Working...' });
        callbacks.onMeta({ conversation: conv, user_message: userMsg, assistant_message: streamingMsg });
        return new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
    );
    mockStopChatStream.mockResolvedValueOnce({
      message_id: 'a-stop',
      status: 'stopped',
      content: 'Working...',
    });

    fireEvent.change(input, { target: { value: 'Long task' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    await screen.findByRole('button', { name: /stop generating/i });

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(mockStopChatStream).toHaveBeenCalledWith('jwt-wave3', 'conv-1', 'a-stop');
    });
  });

  it('wires inline Edit & Save/Resend to editChatMessageStream and signs out after Delete Account', async () => {
    const conv = makeConversation('conv-1', 'Edit Session');
    const histUser = makeMessage({ id: 'u-1', role: 'user', content: 'First prompt', model: null });
    const histAssistant = makeMessage({ id: 'a-1', role: 'assistant', content: 'First answer' });
    mockListConversations.mockResolvedValue([conv]);
    mockGetConversationDetail.mockResolvedValue({
      conversation: conv,
      messages: [histUser, histAssistant],
    });
    mockEditChatMessageStream.mockImplementationOnce(
      async (_token: string, _payload: unknown, callbacks: StreamCallbacks) => {
        const updatedUser = makeMessage({
          id: 'u-1',
          role: 'user',
          content: 'Edited prompt',
          model: null,
        });
        const newAssistant = makeMessage({
          id: 'a-2',
          role: 'assistant',
          content: 'Edited answer',
        });
        callbacks.onMeta({ conversation: conv, user_message: updatedUser, assistant_message: newAssistant });
        callbacks.onDone({ message: newAssistant, status: 'completed' });
      }
    );

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Session' }));
    await screen.findByText('First answer');

    fireEvent.click(screen.getByRole('button', { name: /edit prompt/i }));
    fireEvent.change(screen.getByLabelText('Edit message content'), {
      target: { value: 'Edited prompt' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save & resend/i }));

    await waitFor(() => {
      expect(mockEditChatMessageStream).toHaveBeenCalledWith(
        'jwt-wave3',
        expect.objectContaining({
          conversation_id: 'conv-1',
          message_id: 'u-1',
          content: 'Edited prompt',
        }),
        expect.any(Object),
        expect.any(AbortSignal)
      );
    });
    expect(await screen.findByText('Edited answer')).toBeInTheDocument();

    // Delete account signs out cleanly
    fireEvent.click(screen.getByRole('button', { name: /model and system settings/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^delete account$/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm delete account/i }));

    await waitFor(() => {
      expect(mockDeleteAccountData).toHaveBeenCalledWith('jwt-wave3');
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });
  });
});
