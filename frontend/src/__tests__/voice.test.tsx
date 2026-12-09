import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import type {
  ChatMessage,
  Conversation,
  FeatureFlags,
  PublicConfig,
  StreamCallbacks,
  UserSettings,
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
const mockTranscribeVoice = vi.fn();
const mockSynthesizeVoice = vi.fn();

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
    transcribeVoice: (...args: unknown[]) => mockTranscribeVoice(...args),
    synthesizeVoice: (...args: unknown[]) => mockSynthesizeVoice(...args),
  };
});

import App from '../App';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { ApiError } from '../lib/api';

const BASE_FLAGS: FeatureFlags = {
  memory: false,
  documents: true,
  feedback: false,
  web_search: true,
  voice: false,
  export: false,
};

const VOICE_FLAGS: FeatureFlags = {
  ...BASE_FLAGS,
  voice: true,
};

const MOCK_SESSION = {
  access_token: 'test-jwt-token',
  token_type: 'bearer',
  expires_in: 3600,
  refresh_token: 'refresh-token',
  user: {
    id: 'user-1',
    email: 'alice@example.com',
    user_metadata: {
      full_name: 'Alice',
    },
  },
} as unknown as Session;

const MOCK_PUBLIC_CONFIG: PublicConfig = {
  app_name: 'Z Chatbot API',
  default_provider: 'gemini',
  default_model: 'gemini-3.5-flash-lite',
  default_temperature: 0.4,
  default_max_tokens: 2048,
  default_system_prompt: 'Helpful assistant.',
  providers: [
    {
      id: 'gemini',
      label: 'Google Gemini',
      models: ['gemini-3.5-flash-lite', 'gemini-2.5-flash'],
    },
  ],
  features: VOICE_FLAGS,
  image_generation_enabled: false,
};

const MOCK_SETTINGS: UserSettings = {
  id: 'user-1',
  email: 'alice@example.com',
  display_name: 'Alice',
  avatar_url: null,
  theme: 'dark',
  provider: 'gemini',
  model: 'gemini-3.5-flash-lite',
  temperature: 0.4,
  max_tokens: 2048,
  system_prompt: 'Helpful assistant.',
  web_search_enabled: true,
  features: VOICE_FLAGS,
};

const MOCK_CONVERSATION: Conversation = {
  id: 'conv-voice-1',
  user_id: 'user-1',
  title: 'Multilingual Voice Chat',
  created_at: '2026-12-09T10:00:00Z',
  updated_at: '2026-12-09T10:00:00Z',
};

function makeMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    conversation_id: 'conv-voice-1',
    user_id: 'user-1',
    role: 'assistant',
    content: 'Hello from Z Chatbot.',
    status: 'completed',
    model: 'gemini-3.5-flash-lite',
    metadata: {},
    created_at: '2026-12-09T10:00:05Z',
    updated_at: '2026-12-09T10:00:05Z',
    ...overrides,
  };
}

interface MockTrack {
  kind: string;
  stop: ReturnType<typeof vi.fn>;
}

class MockMediaRecorder {
  static isTypeSupported = vi.fn((type: string) => type.startsWith('audio/webm'));
  static instances: MockMediaRecorder[] = [];
  static nextBlob: Blob | null = null;

  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  mimeType: string;
  stream: MediaStream;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onstop: (() => void) | null = null;

  start = vi.fn(() => {
    this.state = 'recording';
  });

  stop = vi.fn(() => {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const blob =
      MockMediaRecorder.nextBlob ??
      new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])], {
        type: this.mimeType || 'audio/webm',
      });
    if (this.ondataavailable && blob.size > 0) {
      this.ondataavailable({ data: blob } as BlobEvent);
    }
    this.onstop?.();
  });

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.stream = stream;
    this.mimeType = options?.mimeType || 'audio/webm';
    MockMediaRecorder.instances.push(this);
  }
}

class MockAudio {
  static instances: MockAudio[] = [];

  src: string;
  paused = true;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onpause: (() => void) | null = null;
  onplay: (() => void) | null = null;

  play = vi.fn(async () => {
    this.paused = false;
  });

  pause = vi.fn(() => {
    this.paused = true;
  });

  load = vi.fn();

  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') {
      this.src = '';
    }
  });

  constructor(src = '') {
    this.src = src;
    MockAudio.instances.push(this);
  }
}

function StatefulComposerHarness({
  initialValue = '',
  features = VOICE_FLAGS,
  onSend,
  onTranscribeVoice,
}: {
  initialValue?: string;
  features?: FeatureFlags;
  onSend: (sentValue: string) => void;
  onTranscribeVoice: (audioBlob: Blob, filename: string, signal: AbortSignal) => Promise<string>;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <Composer
      value={value}
      onChange={setValue}
      onSend={() => onSend(value)}
      onStop={() => {}}
      isStreaming={false}
      features={features}
      webSearchEnabled={true}
      onToggleWebSearch={() => {}}
      models={['gemini-3.5-flash-lite', 'gemini-2.5-flash']}
      selectedModel="gemini-3.5-flash-lite"
      onSelectModel={() => {}}
      onTranscribeVoice={onTranscribeVoice}
    />
  );
}

const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalMediaRecorder = globalThis.MediaRecorder;
const originalAudio = globalThis.Audio;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalInnerWidth = window.innerWidth;

let mockGetUserMedia: ReturnType<typeof vi.fn>;
let mockTracks: MockTrack[];
let objectUrlCounter = 0;

function installVoiceBrowserMocks() {
  mockTracks = [
    { kind: 'audio', stop: vi.fn() },
    { kind: 'audio', stop: vi.fn() },
  ];
  const mockStream = {
    getTracks: () => mockTracks,
  } as unknown as MediaStream;

  mockGetUserMedia = vi.fn().mockResolvedValue(mockStream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: mockGetUserMedia,
    },
  });

  MockMediaRecorder.instances = [];
  MockMediaRecorder.nextBlob = null;
  MockMediaRecorder.isTypeSupported.mockClear();
  globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;

  MockAudio.instances = [];
  globalThis.Audio = MockAudio as unknown as typeof Audio;

  objectUrlCounter = 0;
  URL.createObjectURL = vi.fn(() => {
    objectUrlCounter += 1;
    return `blob:mock-audio-${objectUrlCounter}`;
  });
  URL.revokeObjectURL = vi.fn();
}

function restoreVoiceBrowserMocks() {
  if (originalMediaDevicesDescriptor) {
    Object.defineProperty(navigator, 'mediaDevices', originalMediaDevicesDescriptor);
  } else {
    delete (navigator as { mediaDevices?: MediaDevices }).mediaDevices;
  }
  globalThis.MediaRecorder = originalMediaRecorder;
  globalThis.Audio = originalAudio;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
}

describe('Voice Input (Composer)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installVoiceBrowserMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    restoreVoiceBrowserMocks();
    vi.restoreAllMocks();
  });

  it('hides mic button when features.voice is false, shows it when true, and never auto-calls getUserMedia on mount', () => {
    const { rerender } = render(
      <Composer
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={false}
        features={BASE_FLAGS}
      />
    );

    expect(screen.queryByRole('button', { name: /start voice recording/i })).toBeNull();
    expect(mockGetUserMedia).not.toHaveBeenCalled();

    rerender(
      <Composer
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={false}
        features={VOICE_FLAGS}
      />
    );

    const micButton = screen.getByRole('button', { name: /start voice recording/i });
    expect(micButton).toBeInTheDocument();
    expect(micButton).toBeEnabled();
    expect(mockGetUserMedia).not.toHaveBeenCalled();

    rerender(
      <Composer
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={true}
        features={VOICE_FLAGS}
      />
    );

    const disabledMic = screen.getByRole('button', { name: /start voice recording/i });
    expect(disabledMic).toBeDisabled();
    fireEvent.click(disabledMic);
    expect(mockGetUserMedia).not.toHaveBeenCalled();
  });

  it('displays a clear permission alert on NotAllowedError without crashing and allows dismissal', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      new DOMException('Permission denied by user', 'NotAllowedError')
    );
    const onChange = vi.fn();

    render(
      <Composer
        value="Draft message"
        onChange={onChange}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={false}
        features={VOICE_FLAGS}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/microphone permission was denied/i);
    expect(screen.getByRole('button', { name: /start voice recording/i })).toBeEnabled();
    expect(screen.getByLabelText('Message input')).toHaveValue('Draft message');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /dismiss voice error/i }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('runs recording timer (00:00+), and Cancel stops tracks cleanly without calling transcribeVoice', async () => {
    vi.useFakeTimers();
    const onTranscribeVoice = vi.fn();

    render(
      <Composer
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={false}
        features={VOICE_FLAGS}
        onTranscribeVoice={onTranscribeVoice}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    expect(screen.getByText(/requesting microphone access/i)).toBeInTheDocument();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockGetUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(MockMediaRecorder.instances).toHaveLength(1);
    expect(MockMediaRecorder.instances[0].start).toHaveBeenCalledTimes(1);

    const timer = screen.getByLabelText('Recording duration');
    expect(timer).toHaveTextContent('00:00');
    expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel recording/i })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByLabelText('Recording duration')).toHaveTextContent('00:03');

    fireEvent.click(screen.getByRole('button', { name: /cancel recording/i }));

    expect(MockMediaRecorder.instances[0].stop).toHaveBeenCalledTimes(1);
    expect(mockTracks[0].stop).toHaveBeenCalledTimes(1);
    expect(mockTracks[1].stop).toHaveBeenCalledTimes(1);
    expect(onTranscribeVoice).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /start voice recording/i })).toBeInTheDocument();
  });

  it('transcribes English, Tamil, and Tanglish recordings into editable input without auto-sending', async () => {
    const onSend = vi.fn();
    let resolveTranscribe!: (value: string) => void;
    const onTranscribeVoice = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTranscribe = resolve;
        })
    );

    render(
      <StatefulComposerHarness
        onSend={onSend}
        onTranscribeVoice={onTranscribeVoice}
      />
    );

    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;

    // 1. English transcript + user edit before Send
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    expect(await screen.findByText(/transcribing/i)).toBeInTheDocument();
    expect(screen.getByText('Transcribing voice...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel transcription/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send message/i })).toBeDisabled();

    await act(async () => {
      resolveTranscribe('Explain Python decorators');
    });

    await waitFor(() => {
      expect(input.value).toBe('Explain Python decorators');
    });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.change(input, {
      target: { value: 'Explain Python decorators with a short example' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    expect(onSend).toHaveBeenCalledWith('Explain Python decorators with a short example');

    // Reset input manually to simulate cleared draft after send for Tamil test
    fireEvent.change(input, { target: { value: '' } });

    // 2. Pure Tamil transcript + user edit before Send
    onTranscribeVoice.mockResolvedValueOnce('வணக்கம், எனக்கு பைதான் பற்றி சொல்லுங்கள்');
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    await waitFor(() => {
      expect(input.value).toBe('வணக்கம், எனக்கு பைதான் பற்றி சொல்லுங்கள்');
    });
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.change(input, {
      target: { value: 'வணக்கம், எனக்கு பைதான் பற்றி எளிமையாக சொல்லுங்கள்' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    expect(onSend).toHaveBeenLastCalledWith('வணக்கம், எனக்கு பைதான் பற்றி எளிமையாக சொல்லுங்கள்');

    fireEvent.change(input, { target: { value: '' } });

    // 3. Tanglish transcript + user edit before Send
    onTranscribeVoice.mockResolvedValueOnce(
      'Vanakkam! Inniku Python machine learning easy ah explain pannu.'
    );
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    await waitFor(() => {
      expect(input.value).toBe('Vanakkam! Inniku Python machine learning easy ah explain pannu.');
    });
    expect(onSend).toHaveBeenCalledTimes(2);

    fireEvent.change(input, {
      target: { value: 'Vanakkam! Inniku Python machine learning easy ah Tamil la explain pannu.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    expect(onSend).toHaveBeenLastCalledWith(
      'Vanakkam! Inniku Python machine learning easy ah Tamil la explain pannu.'
    );
  });

  it('preserves existing draft text on transcription failure and appends on subsequent success', async () => {
    const onSend = vi.fn();
    const onTranscribeVoice = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(502, 'voice_provider_error', 'Speech transcription failed. Please try again.'))
      .mockResolvedValueOnce('with code examples');

    render(
      <StatefulComposerHarness
        initialValue="Explain FastAPI middleware"
        onSend={onSend}
        onTranscribeVoice={onTranscribeVoice}
      />
    );

    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;
    expect(input.value).toBe('Explain FastAPI middleware');

    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Speech transcription failed. Please try again.');
    expect(input.value).toBe('Explain FastAPI middleware');
    expect(screen.getByRole('button', { name: /start voice recording/i })).toBeEnabled();

    // Retry and verify it appends rather than replacing the preserved draft
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    await waitFor(() => {
      expect(input.value).toBe('Explain FastAPI middleware with code examples');
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Voice Output Playback UI (MessageList)', () => {
  it('renders Listen, loading, playing animation + Pause/Stop, paused Resume/Stop, and error states cleanly', () => {
    const msg1 = makeMessage({ id: 'msg-1', content: 'Vanakkam! Here is your explanation.' });
    const msg2 = makeMessage({ id: 'msg-2', content: 'வணக்கம்! பதில் இங்கே உள்ளது.' });
    const onPlayVoice = vi.fn();
    const onPauseVoice = vi.fn();
    const onResumeVoice = vi.fn();
    const onStopVoice = vi.fn();

    const { rerender } = render(
      <MessageList
        messages={[msg1, msg2]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={false}
        voicePlayback={{ messageId: null, status: 'idle', error: null }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    expect(screen.queryByRole('button', { name: /play voice response/i })).toBeNull();

    // Idle with voiceEnabled=true
    rerender(
      <MessageList
        messages={[msg1, msg2]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={true}
        voicePlayback={{ messageId: null, status: 'idle', error: null }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    const playButtons = screen.getAllByRole('button', { name: /play voice response/i });
    expect(playButtons).toHaveLength(2);
    fireEvent.click(playButtons[0]);
    expect(onPlayVoice).toHaveBeenCalledWith(msg1);

    // Loading state for msg1 while msg2 stays Listen
    rerender(
      <MessageList
        messages={[msg1, msg2]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={true}
        voicePlayback={{ messageId: 'msg-1', status: 'loading', error: null }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    expect(screen.getByText('Loading audio...')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /cancel voice playback/i }));
    expect(onStopVoice).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(1);

    // Playing state: animated bars + Pause + Stop
    const { container } = render(
      <MessageList
        messages={[msg1]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={true}
        voicePlayback={{ messageId: 'msg-1', status: 'playing', error: null }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThanOrEqual(4);
    fireEvent.click(screen.getByRole('button', { name: /pause voice playback/i }));
    expect(onPauseVoice).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    expect(onStopVoice).toHaveBeenCalledTimes(2);

    // Paused state: Resume + Stop
    rerender(
      <MessageList
        messages={[msg1, msg2]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={true}
        voicePlayback={{ messageId: 'msg-1', status: 'paused', error: null }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /resume voice playback/i }));
    expect(onResumeVoice).toHaveBeenCalledTimes(1);

    // Error state: clear inline alert + dismiss
    rerender(
      <MessageList
        messages={[msg1, msg2]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
        voiceEnabled={true}
        voicePlayback={{
          messageId: 'msg-1',
          status: 'error',
          error: 'ElevenLabs quota exhausted.',
        }}
        onPlayVoice={onPlayVoice}
        onPauseVoice={onPauseVoice}
        onResumeVoice={onResumeVoice}
        onStopVoice={onStopVoice}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('ElevenLabs quota exhausted.');
    fireEvent.click(screen.getByRole('button', { name: /dismiss voice playback error/i }));
    expect(onStopVoice).toHaveBeenCalledTimes(3);
  });
});

describe('App Voice Integration, Playback Orchestration & Responsive Controls', () => {
  const historicalMessages: ChatMessage[] = [
    makeMessage({
      id: 'u-hist-1',
      role: 'user',
      content: 'Vanakkam! Tell me about React hooks.',
      model: null,
      created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
    }),
    makeMessage({
      id: 'a-hist-1',
      role: 'assistant',
      content: 'React hooks let function components use state and lifecycle features cleanly.',
      created_at: '2026-12-09T10:00:02Z',
      updated_at: '2026-12-09T10:00:02Z',
    }),
    makeMessage({
      id: 'a-hist-2',
      role: 'assistant',
      content: 'வணக்கம்! useState மற்றும் useEffect ஆகியவை முக்கியமான hooks ஆகும்.',
      created_at: '2026-12-09T10:00:04Z',
      updated_at: '2026-12-09T10:00:04Z',
    }),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    installVoiceBrowserMocks();

    mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION }, error: null });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mockSignOut.mockResolvedValue({ error: null });
    mockRefreshSession.mockResolvedValue({ data: { session: null }, error: null });

    mockFetchPublicConfig.mockResolvedValue(MOCK_PUBLIC_CONFIG);
    mockFetchSettings.mockResolvedValue(MOCK_SETTINGS);
    mockUpdateSettings.mockResolvedValue(MOCK_SETTINGS);
    mockListConversations.mockResolvedValue([MOCK_CONVERSATION]);
    mockGetConversationDetail.mockResolvedValue({
      conversation: MOCK_CONVERSATION,
      messages: historicalMessages,
    });
  });

  afterEach(() => {
    cleanup();
    restoreVoiceBrowserMocks();
    vi.restoreAllMocks();
  });

  async function renderLoadedConversationApp() {
    const renderResult = render(<App />);

    const convButton = await screen.findByRole(
      'button',
      { name: 'Multilingual Voice Chat' },
      { timeout: 3000 }
    );
    fireEvent.click(convButton);

    await screen.findByText(/React hooks let function components/i);
    await screen.findByText(/useState மற்றும் useEffect/i);
    return renderResult;
  }

  it('never auto-plays historical messages and manages Play -> Pause -> Resume -> Stop -> onended cleanly', async () => {
    await renderLoadedConversationApp();

    // Never auto-called on mount or when loading historical conversation
    expect(mockGetUserMedia).not.toHaveBeenCalled();
    expect(mockSynthesizeVoice).not.toHaveBeenCalled();
    expect(MockAudio.instances).toHaveLength(0);

    let resolveSynth!: (blob: Blob) => void;
    mockSynthesizeVoice.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveSynth = resolve;
        })
    );

    const playButtons = screen.getAllByRole('button', { name: /play voice response/i });
    expect(playButtons).toHaveLength(2);

    fireEvent.click(playButtons[0]);
    expect(await screen.findByText('Loading audio...')).toBeInTheDocument();
    expect(mockSynthesizeVoice).toHaveBeenCalledWith(
      'test-jwt-token',
      { text: historicalMessages[1].content },
      expect.any(AbortSignal)
    );

    await act(async () => {
      resolveSynth(new Blob(['fake-mp3-1'], { type: 'audio/mpeg' }));
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /pause voice playback/i })).toBeInTheDocument();
    });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(1);
    const audio1 = MockAudio.instances[0];
    expect(audio1.src).toBe('blob:mock-audio-1');
    expect(audio1.play).toHaveBeenCalledTimes(1);

    // Pause
    fireEvent.click(screen.getByRole('button', { name: /pause voice playback/i }));
    expect(audio1.pause).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /resume voice playback/i })).toBeInTheDocument();

    // Resume
    fireEvent.click(screen.getByRole('button', { name: /resume voice playback/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /pause voice playback/i })).toBeInTheDocument();
    });
    expect(audio1.play).toHaveBeenCalledTimes(2);

    // Stop cleans up object URL & element
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    expect(audio1.pause).toHaveBeenCalledTimes(2);
    expect(audio1.removeAttribute).toHaveBeenCalledWith('src');
    expect(audio1.load).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-1');
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(2);

    // Natural onended cleanup on second playback
    mockSynthesizeVoice.mockResolvedValueOnce(new Blob(['fake-mp3-2'], { type: 'audio/mpeg' }));
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    const audio2 = MockAudio.instances[1];

    act(() => {
      audio2.onended?.();
    });

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-2');
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(2);
  });

  it('stops/aborts previous audio when playing a second message so two messages never play simultaneously', async () => {
    await renderLoadedConversationApp();

    // 1. Start playing message 1
    mockSynthesizeVoice.mockResolvedValueOnce(new Blob(['mp3-msg-1'], { type: 'audio/mpeg' }));
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });

    const audio1 = MockAudio.instances[0];
    expect(audio1.paused).toBe(false);

    // 2. Click Listen on message 2 while message 1 is still playing
    mockSynthesizeVoice.mockResolvedValueOnce(new Blob(['mp3-msg-2'], { type: 'audio/mpeg' }));
    fireEvent.click(screen.getByRole('button', { name: /play voice response/i }));

    // Previous audio is stopped & revoked immediately
    expect(audio1.pause).toHaveBeenCalled();
    expect(audio1.removeAttribute).toHaveBeenCalledWith('src');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-1');

    await waitFor(() => {
      expect(MockAudio.instances).toHaveLength(2);
    });
    const audio2 = MockAudio.instances[1];
    expect(audio2.src).toBe('blob:mock-audio-2');
    expect(audio2.play).toHaveBeenCalledTimes(1);
    expect(audio1.paused).toBe(true);
    expect(audio2.paused).toBe(false);
    expect(screen.getAllByRole('button', { name: /pause voice playback/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(1);

    // 3. Click Listen on message 1 while message 2 is still in-flight loading -> aborts signal
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    let abortedSignal!: AbortSignal;
    let resolveStale!: (blob: Blob) => void;
    mockSynthesizeVoice
      .mockImplementationOnce((_token: string, _payload: unknown, signal: AbortSignal) => {
        abortedSignal = signal;
        return new Promise<Blob>((resolve) => {
          resolveStale = resolve;
        });
      })
      .mockResolvedValueOnce(new Blob(['mp3-msg-2-fresh'], { type: 'audio/mpeg' }));

    const bothPlayButtons = screen.getAllByRole('button', { name: /play voice response/i });
    fireEvent.click(bothPlayButtons[0]);
    await screen.findByText('Loading audio...');

    // Switch immediately to message 2 before message 1 finishes fetching
    fireEvent.click(screen.getByRole('button', { name: /play voice response/i }));
    expect(abortedSignal.aborted).toBe(true);

    // Even if stale promise resolves late, it must NOT create a third Audio instance
    await act(async () => {
      resolveStale(new Blob(['stale-audio'], { type: 'audio/mpeg' }));
    });

    await waitFor(() => {
      expect(MockAudio.instances).toHaveLength(3);
    });
    expect(MockAudio.instances[2].play).toHaveBeenCalledTimes(1);
  });

  it('displays clear TTS error alert on quota/API failure without crashing', async () => {
    await renderLoadedConversationApp();

    mockSynthesizeVoice.mockRejectedValueOnce(
      new ApiError(429, 'voice_quota_exhausted', 'Voice quota exhausted. Check your ElevenLabs billing.')
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Voice quota exhausted. Check your ElevenLabs billing.');
    expect(MockAudio.instances).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(2);
  });

  it('dictates via microphone, lets user edit text in Composer, and sends via streamChat', async () => {
    mockTranscribeVoice.mockResolvedValueOnce({
      text: 'Vanakkam! Explain TypeScript generics',
      language_code: 'tam',
      model_id: 'scribe_v2',
    });
    mockStreamChat.mockImplementationOnce(
      async (_token: string, _payload: unknown, callbacks: StreamCallbacks) => {
        const userMsg = makeMessage({
          id: 'u-live-1',
          role: 'user',
          content: 'Vanakkam! Explain TypeScript generics simply',
          model: null,
        });
        const assistantMsg = makeMessage({
          id: 'a-live-1',
          role: 'assistant',
          content: 'Generics let you write reusable, type-safe components.',
        });
        callbacks.onMeta({
          conversation: MOCK_CONVERSATION,
          user_message: userMsg,
          assistant_message: assistantMsg,
        });
        callbacks.onDelta({ message_id: assistantMsg.id, text: assistantMsg.content });
        callbacks.onDone({ message: assistantMsg, status: 'completed' });
      }
    );

    await renderLoadedConversationApp();

    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(input.value).toBe('Vanakkam! Explain TypeScript generics');
    });
    expect(mockTranscribeVoice).toHaveBeenCalledWith(
      'test-jwt-token',
      expect.any(Blob),
      expect.objectContaining({
        filename: 'voice-recording.webm',
        signal: expect.any(AbortSignal),
      })
    );
    expect(mockStreamChat).not.toHaveBeenCalled();

    // User edits transcript before sending
    fireEvent.change(input, {
      target: { value: 'Vanakkam! Explain TypeScript generics simply' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(mockStreamChat).toHaveBeenCalledWith(
        'test-jwt-token',
        expect.objectContaining({
          conversation_id: 'conv-voice-1',
          content: 'Vanakkam! Explain TypeScript generics simply',
        }),
        expect.any(Object),
        expect.any(AbortSignal)
      );
    });
    expect(await screen.findByText('Generics let you write reusable, type-safe components.')).toBeInTheDocument();
  });

  it('renders existing chat & responsive controls cleanly on both mobile and desktop viewports/classes', async () => {
    const { container } = await renderLoadedConversationApp();

    // Mobile & desktop header toggle controls with proper responsive utility classes
    const mobileMenuBtn = screen.getByRole('button', { name: 'Open sidebar' });
    expect(mobileMenuBtn.className).toContain('lg:hidden');

    const desktopCollapseBtn = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(desktopCollapseBtn.className).toContain('hidden');
    expect(desktopCollapseBtn.className).toContain('lg:inline-flex');

    const desktopSidebar = container.querySelector('aside');
    expect(desktopSidebar).not.toBeNull();
    expect(desktopSidebar?.className).toContain('hidden');
    expect(desktopSidebar?.className).toContain('lg:flex');

    // Existing chat & Composer controls remain intact alongside Voice controls
    expect(screen.getByRole('button', { name: /start voice recording/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /attach document/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /disable web search/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Select AI model')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /copy response/i })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /regenerate response/i })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(2);

    // Desktop collapse -> Expand & New Chat controls appear
    fireEvent.click(desktopCollapseBtn);
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start new chat' }).className).toContain('lg:inline-flex');

    // Simulate mobile viewport -> open and close mobile sidebar drawer while Composer stays usable
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 375,
    });
    fireEvent(window, new Event('resize'));

    fireEvent.click(mobileMenuBtn);
    const closeMobileBtn = screen.getByRole('button', { name: 'Close sidebar' });
    expect(closeMobileBtn.className).toContain('lg:hidden');
    const drawerWrapper = closeMobileBtn.closest('.fixed.inset-0');
    expect(drawerWrapper).not.toBeNull();
    expect(within(drawerWrapper as HTMLElement).getByLabelText('Search conversations')).toBeInTheDocument();

    fireEvent.click(closeMobileBtn);
    expect(screen.queryByRole('button', { name: 'Close sidebar' })).toBeNull();
    expect(screen.getByRole('button', { name: /start voice recording/i })).toBeVisible();
    expect(screen.getByLabelText('Message input')).toBeVisible();
  });
});

describe('Voice API client helpers (lib/api.ts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends multipart audio for transcribeVoice and MP3 JSON payload for synthesizeVoice with ApiError parsing', async () => {
    const realApi = await vi.importActual<typeof import('../lib/api')>('../lib/api');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          text: 'வணக்கம்',
          language_code: 'tam',
          model_id: 'scribe_v2',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const inputBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
    const sttResult = await realApi.transcribeVoice('jwt-abc', inputBlob, {
      filename: 'clip.webm',
      language_code: 'tam',
    });

    expect(sttResult.text).toBe('வணக்கம்');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [sttUrl, sttInit] = fetchSpy.mock.calls[0];
    expect(String(sttUrl)).toMatch(/\/api\/voice\/transcribe$/);
    expect(sttInit?.method).toBe('POST');
    expect((sttInit?.headers as Record<string, string>)?.Authorization).toBe('Bearer jwt-abc');
    expect(sttInit?.body).toBeInstanceOf(FormData);
    const sentForm = sttInit?.body as FormData;
    expect(sentForm.get('language_code')).toBe('tam');
    expect(sentForm.get('file')).toBeTruthy();

    // Synthesize success
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33]);
    fetchSpy.mockResolvedValueOnce(
      new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    );
    const controller = new AbortController();
    const ttsBlob = await realApi.synthesizeVoice(
      'jwt-abc',
      { text: 'Hello from Z' },
      controller.signal
    );
    expect(ttsBlob.size).toBe(3);

    const [ttsUrl, ttsInit] = fetchSpy.mock.calls[1];
    expect(String(ttsUrl)).toMatch(/\/api\/voice\/synthesize$/);
    expect(ttsInit?.method).toBe('POST');
    expect(ttsInit?.signal).toBe(controller.signal);
    expect(ttsInit?.body).toBe(JSON.stringify({ text: 'Hello from Z' }));

    // Quota failure parsed into ApiError
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 'voice_quota_exhausted',
            message: 'ElevenLabs quota exhausted.',
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      realApi.synthesizeVoice('jwt-abc', { text: 'Hello again' })
    ).rejects.toMatchObject({
      status: 429,
      code: 'voice_quota_exhausted',
      message: 'ElevenLabs quota exhausted.',
    });
  });
});
