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
  VoiceCatalogResponse,
  VoiceOption,
  VoicePreviewPayload,
  VoiceTranscribeResponse,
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
const mockSynthesizeVoiceStream = vi.fn();
const mockPreviewVoice = vi.fn();
const mockFetchVoiceCatalog = vi.fn();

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
    synthesizeVoiceStream: (...args: unknown[]) => mockSynthesizeVoiceStream(...args),
    previewVoice: (...args: unknown[]) => mockPreviewVoice(...args),
    fetchVoiceCatalog: (...args: unknown[]) => mockFetchVoiceCatalog(...args),
  };
});

import App from '../App';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { SettingsModal } from '../components/SettingsModal';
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

const CURATED_VOICE_OPTIONS: VoiceOption[] = [
  {
    id: 'Xb7hH8MSUJpSbSDYk0k2',
    name: 'Alice',
    accent: 'British',
    gender: 'female',
    category: 'premade',
    description: 'Clear educator voice for Tamil and English.',
    recommended_for: 'Tamil, Tanglish, English',
  },
  {
    id: 'SAz9YHcvj6GT2YYXdXww',
    name: 'River',
    accent: 'American',
    gender: 'non-binary',
    category: 'premade',
    description: 'Neutral conversational voice.',
    recommended_for: 'Tanglish, Tamil, English',
  },
  {
    id: 'JBFqnCBsd6RMkjVDRZzb',
    name: 'George',
    accent: 'British',
    gender: 'male',
    category: 'premade',
    description: 'Warm storyteller voice.',
    recommended_for: 'English',
  },
];

const NON_MONOCHROME_CLASS_RE =
  /(?:^|\s)(?:bg|text|border|ring|from|to|via|fill|stroke|accent|shadow|outline|decoration)-(?:blue|purple|indigo|violet|cyan|sky|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|mocha|stone|slate|zinc|gray|neutral)(?:-|\b)|\bmocha\b/i;

function assertObsidianMonochromeDom(root: HTMLElement) {
  const nodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>('[class]'))];
  for (const el of nodes) {
    const cls = el.getAttribute('class') || '';
    expect(cls).not.toMatch(NON_MONOCHROME_CLASS_RE);
  }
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
  onVoiceTranscribed,
}: {
  initialValue?: string;
  features?: FeatureFlags;
  onSend: (sentValue: string) => void;
  onTranscribeVoice: (
    audioBlob: Blob,
    filename: string,
    signal: AbortSignal
  ) => Promise<VoiceTranscribeResponse | string>;
  onVoiceTranscribed?: (result: VoiceTranscribeResponse | null) => void;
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
      onVoiceTranscribed={onVoiceTranscribed}
    />
  );
}

const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalMediaRecorder = globalThis.MediaRecorder;
const originalAudio = globalThis.Audio;
const originalMediaSource = globalThis.MediaSource;
const originalAudioContext = window.AudioContext;
const originalWebkitAudioContext = (
  window as unknown as { webkitAudioContext?: typeof AudioContext }
).webkitAudioContext;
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
  if (originalMediaSource === undefined) {
    delete (globalThis as { MediaSource?: typeof MediaSource }).MediaSource;
  } else {
    globalThis.MediaSource = originalMediaSource;
  }
  if (originalAudioContext === undefined) {
    delete (window as { AudioContext?: typeof AudioContext }).AudioContext;
  } else {
    window.AudioContext = originalAudioContext;
  }
  if (originalWebkitAudioContext === undefined) {
    delete (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  } else {
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext =
      originalWebkitAudioContext;
  }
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

  it('displays Detected language pill while keeping transcript editable, and clears pill/metadata cleanly', async () => {
    const onSend = vi.fn();
    const onVoiceTranscribed = vi.fn();
    const onTranscribeVoice = vi
      .fn()
      .mockResolvedValueOnce({
        text: 'Vanakkam, API rate limits explain pannu',
        language_code: 'tam',
        language_probability: 0.91,
        detected_style: 'tanglish',
        speech_detected: true,
      })
      .mockResolvedValueOnce({
        text: 'தமிழில் விளக்குங்கள்',
        language_code: 'tam',
        detected_style: 'tamil',
        speech_detected: true,
      })
      .mockResolvedValueOnce({
        text: 'Use async generators',
        language_code: 'en',
        speech_detected: true,
      });

    const { container } = render(
      <StatefulComposerHarness
        onSend={onSend}
        onTranscribeVoice={onTranscribeVoice}
        onVoiceTranscribed={onVoiceTranscribed}
      />
    );

    assertObsidianMonochromeDom(container);
    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;

    // 1. Tanglish detected pill + editable before sending
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    const tanglishPill = await screen.findByRole('status', {
      name: /detected voice language: tanglish/i,
    });
    expect(tanglishPill).toHaveTextContent('Detected: Tanglish');
    expect(input.value).toBe('Vanakkam, API rate limits explain pannu');
    expect(onSend).not.toHaveBeenCalled();
    expect(onVoiceTranscribed).toHaveBeenCalledWith(
      expect.objectContaining({ detected_style: 'tanglish', language_code: 'tam' })
    );
    assertObsidianMonochromeDom(container);

    // Edit text and keep pill visible
    fireEvent.change(input, {
      target: { value: 'Vanakkam, API rate limits simple ah explain pannu' },
    });
    expect(screen.getByText('Detected: Tanglish')).toBeInTheDocument();

    // Clear pill explicitly -> text stays editable, metadata resets to null
    fireEvent.click(screen.getByRole('button', { name: /clear detected voice language/i }));
    expect(screen.queryByText(/detected:/i)).toBeNull();
    expect(input.value).toBe('Vanakkam, API rate limits simple ah explain pannu');
    expect(onVoiceTranscribed).toHaveBeenLastCalledWith(null);

    // 2. Tamil detected pill
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    expect(
      await screen.findByRole('status', { name: /detected voice language: tamil/i })
    ).toHaveTextContent('Detected: Tamil');

    // 3. English fallback from language_code='en'
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.queryByText(/detected:/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    expect(
      await screen.findByRole('status', { name: /detected voice language: english/i })
    ).toHaveTextContent('Detected: English');
  });

  it('guards against speech_detected === false, empty transcripts, and AudioContext digital silence', async () => {
    const onSend = vi.fn();
    const onVoiceTranscribed = vi.fn();
    const onTranscribeVoice = vi
      .fn()
      .mockResolvedValueOnce({
        text: '   ',
        speech_detected: true,
      })
      .mockResolvedValueOnce({
        text: '(background noise)',
        speech_detected: false,
      });

    render(
      <StatefulComposerHarness
        initialValue="Keep my draft"
        onSend={onSend}
        onTranscribeVoice={onTranscribeVoice}
        onVoiceTranscribed={onVoiceTranscribed}
      />
    );

    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;

    // 1. Whitespace-only transcript rejected cleanly
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /no clear speech was detected in the recording/i
    );
    expect(input.value).toBe('Keep my draft');
    expect(screen.queryByText(/detected:/i)).toBeNull();
    expect(onVoiceTranscribed).not.toHaveBeenCalled();

    // 2. speech_detected === false rejected even with non-empty noisy text
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /no clear speech was detected in the recording/i
    );
    expect(input.value).toBe('Keep my draft');
    expect(onVoiceTranscribed).not.toHaveBeenCalled();

    // 3. AudioContext digital silence (all 128 samples -> RMS 0 across >=5 samples) blocks upload
    let sampleFillByte = 128;
    const mockClose = vi.fn().mockResolvedValue(undefined);
    class MockAudioContext {
      createMediaStreamSource = () => ({ connect: vi.fn() });
      createAnalyser = () => ({
        fftSize: 256,
        frequencyBinCount: 64,
        getByteTimeDomainData: (arr: Uint8Array) => {
          arr.fill(sampleFillByte);
        },
      });
      close = mockClose;
    }
    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(420);
    });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/microphone appeared silent/i);
    expect(onTranscribeVoice).toHaveBeenCalledTimes(2);
    expect(mockClose).toHaveBeenCalled();

    // 4. Non-silent audio samples pass meter check and invoke transcribeVoice
    sampleFillByte = 190;
    onTranscribeVoice.mockResolvedValueOnce({
      text: 'audible speech',
      language_code: 'eng',
      detected_style: 'english',
      speech_detected: true,
    });
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(420);
    });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));
    vi.useRealTimers();

    await waitFor(() => {
      expect(input.value).toBe('Keep my draft audible speech');
    });
    expect(onTranscribeVoice).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Detected: English')).toBeInTheDocument();
  });
});

describe('Voice Settings UI (SettingsModal)', () => {
  const voiceConfig: PublicConfig = {
    ...MOCK_PUBLIC_CONFIG,
    default_voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
    default_voice_language: 'auto',
    default_voice_speed: 1.0,
    voice_languages: ['auto', 'english', 'tamil', 'tanglish'],
    voice_options: CURATED_VOICE_OPTIONS,
  };

  const voiceSettings: UserSettings = {
    ...MOCK_SETTINGS,
    voice_enabled: true,
    voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
    voice_language: 'auto',
    voice_speed: 1.0,
    voice_auto_detect: true,
  };

  it('renders all 6 monochrome Voice & Speech controls when enabled and saves updates + resets defaults', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onThemeChange = vi.fn();

    const { container } = render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={onSave}
        onThemeChange={onThemeChange}
        onPreviewVoice={vi.fn()}
        onStopPreviewVoice={vi.fn()}
      />
    );

    assertObsidianMonochromeDom(container);
    expect(screen.getByRole('heading', { name: /voice & speech/i })).toBeInTheDocument();

    const voiceEnabledToggle = screen.getByLabelText(/enable voice responses/i) as HTMLInputElement;
    const voiceSelect = screen.getByLabelText(/voice selection/i) as HTMLSelectElement;
    const languageSelect = screen.getByLabelText(/language preference/i) as HTMLSelectElement;
    const autoDetectToggle = screen.getByLabelText(
      /automatic language detection/i
    ) as HTMLInputElement;
    const speedSlider = screen.getByLabelText(/speaking speed/i) as HTMLInputElement;

    expect(voiceEnabledToggle.checked).toBe(true);
    expect(voiceSelect.value).toBe('Xb7hH8MSUJpSbSDYk0k2');
    expect(Array.from(voiceSelect.options).map((o) => o.textContent)).toEqual([
      'Alice (British)',
      'River (American)',
      'George (British)',
    ]);
    expect(languageSelect.value).toBe('auto');
    expect(Array.from(languageSelect.options).map((o) => o.value)).toEqual([
      'auto',
      'english',
      'tamil',
      'tanglish',
      'hindi',
      'telugu',
      'malayalam',
      'kannada',
      'bengali',
      'marathi',
      'gujarati',
      'punjabi',
      'odia',
      'assamese',
      'urdu',
    ]);
    expect(autoDetectToggle.checked).toBe(true);
    expect(speedSlider).toHaveAttribute('min', '0.7');
    expect(speedSlider).toHaveAttribute('max', '1.2');
    expect(speedSlider).toHaveAttribute('step', '0.05');
    expect(screen.getByText('1.00x')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /play voice preview/i })).toBeEnabled();

    // Update all voice controls
    fireEvent.click(voiceEnabledToggle);
    fireEvent.change(voiceSelect, { target: { value: 'JBFqnCBsd6RMkjVDRZzb' } });
    fireEvent.change(languageSelect, { target: { value: 'tanglish' } });
    fireEvent.click(autoDetectToggle);
    fireEvent.change(speedSlider, { target: { value: '1.15' } });
    expect(screen.getByText('1.15x')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          voice_enabled: false,
          voice_id: 'JBFqnCBsd6RMkjVDRZzb',
          voice_language: 'tanglish',
          voice_speed: 1.15,
          voice_auto_detect: false,
        })
      );
    });
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();

    // Reset model defaults restores voice defaults from publicConfig
    fireEvent.click(screen.getByRole('button', { name: /reset model defaults/i }));
    expect(voiceEnabledToggle.checked).toBe(true);
    expect(voiceSelect.value).toBe('Xb7hH8MSUJpSbSDYk0k2');
    expect(languageSelect.value).toBe('auto');
    expect(autoDetectToggle.checked).toBe(true);
    expect(screen.getByText('1.00x')).toBeInTheDocument();
  });

  it('handles Play Preview, Stop Preview, preview errors, and abort cleanup on disable/close/unmount', async () => {
    const onPreviewVoice = vi.fn().mockRejectedValueOnce(new Error('Preview synthesis failed.'));
    const onStopPreviewVoice = vi.fn();

    const { rerender, unmount } = render(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={vi.fn()}
        onThemeChange={vi.fn()}
        onPreviewVoice={onPreviewVoice}
        onStopPreviewVoice={onStopPreviewVoice}
      />
    );

    // 1. Uncontrolled preview error state
    fireEvent.change(screen.getByLabelText(/voice selection/i), {
      target: { value: 'SAz9YHcvj6GT2YYXdXww' },
    });
    fireEvent.change(screen.getByLabelText(/language preference/i), {
      target: { value: 'tamil' },
    });
    fireEvent.change(screen.getByLabelText(/speaking speed/i), {
      target: { value: '0.85' },
    });
    fireEvent.click(screen.getByRole('button', { name: /play voice preview/i }));

    expect(onPreviewVoice).toHaveBeenCalledWith({
      voice_id: 'SAz9YHcvj6GT2YYXdXww',
      voice_language: 'tamil',
      speed: 0.85,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview synthesis failed.');

    // 2. Controlled loading state
    rerender(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={vi.fn()}
        onThemeChange={vi.fn()}
        voicePreviewStatus="loading"
        voicePreviewError={null}
        onPreviewVoice={onPreviewVoice}
        onStopPreviewVoice={onStopPreviewVoice}
      />
    );
    const loadingPreviewBtn = screen.getByRole('button', { name: /play voice preview/i });
    expect(loadingPreviewBtn).toBeDisabled();
    expect(loadingPreviewBtn).toHaveTextContent('Loading preview...');

    // 3. Controlled playing state -> Stop Preview & unchecking voice_enabled stops preview
    rerender(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={vi.fn()}
        onThemeChange={vi.fn()}
        voicePreviewStatus="playing"
        voicePreviewError={null}
        onPreviewVoice={onPreviewVoice}
        onStopPreviewVoice={onStopPreviewVoice}
      />
    );
    const stopPreviewBtn = screen.getByRole('button', { name: /stop voice preview/i });
    expect(stopPreviewBtn).toHaveTextContent('Stop Preview');
    fireEvent.click(stopPreviewBtn);
    expect(onStopPreviewVoice).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText(/enable voice responses/i));
    expect(onStopPreviewVoice).toHaveBeenCalledTimes(2);

    // 4. Controlled error alert + cleanup on modal close and unmount
    rerender(
      <SettingsModal
        isOpen={true}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={vi.fn()}
        onThemeChange={vi.fn()}
        voicePreviewStatus="error"
        voicePreviewError="ElevenLabs key missing preview permission."
        onPreviewVoice={onPreviewVoice}
        onStopPreviewVoice={onStopPreviewVoice}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'ElevenLabs key missing preview permission.'
    );

    rerender(
      <SettingsModal
        isOpen={false}
        onClose={() => {}}
        publicConfig={voiceConfig}
        settings={voiceSettings}
        loading={false}
        error={null}
        onRetryLoad={() => {}}
        onSave={vi.fn()}
        onThemeChange={vi.fn()}
        voicePreviewStatus="idle"
        voicePreviewError={null}
        onPreviewVoice={onPreviewVoice}
        onStopPreviewVoice={onStopPreviewVoice}
      />
    );
    expect(onStopPreviewVoice).toHaveBeenCalledTimes(3);

    unmount();
    expect(onStopPreviewVoice).toHaveBeenCalledTimes(4);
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

  let authStateHandler: ((event: string, nextSession: Session | null) => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchPublicConfig.mockReset();
    mockFetchSettings.mockReset();
    mockUpdateSettings.mockReset();
    mockListConversations.mockReset();
    mockGetConversationDetail.mockReset();
    mockStreamChat.mockReset();
    mockTranscribeVoice.mockReset();
    mockSynthesizeVoice.mockReset();
    mockSynthesizeVoiceStream.mockReset();
    mockPreviewVoice.mockReset();
    mockFetchVoiceCatalog.mockReset();
    installVoiceBrowserMocks();

    authStateHandler = null;
    mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION }, error: null });
    mockOnAuthStateChange.mockImplementation(
      (cb: (event: string, nextSession: Session | null) => void) => {
        authStateHandler = cb;
        return {
          data: { subscription: { unsubscribe: vi.fn() } },
        };
      }
    );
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
    mockFetchVoiceCatalog.mockResolvedValue({
      default_voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
      voices: CURATED_VOICE_OPTIONS,
    } satisfies VoiceCatalogResponse);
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

    // In-session replay cache hit on second playback of same message (new Audio without duplicate API call)
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoice).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(2);
    const audio2 = MockAudio.instances[1];
    expect(audio2.src).toBe('blob:mock-audio-2');
    expect(audio2.play).toHaveBeenCalledTimes(1);

    act(() => {
      audio2.onended?.();
    });

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-2');
    expect(screen.getAllByRole('button', { name: /play voice response/i })).toHaveLength(2);
  });

  it('stops previous audio when playing a second message so two messages never play simultaneously', async () => {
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
  });

  it('aborts in-flight uncached TTS request on Cancel or switching messages and ignores stale late responses', async () => {
    await renderLoadedConversationApp();

    // 1. Click Cancel while message 1 is still loading -> aborts signal cleanly
    let cancelSignal!: AbortSignal;
    let resolveCancelled!: (blob: Blob) => void;
    mockSynthesizeVoice.mockImplementationOnce(
      (_token: string, _payload: unknown, signal: AbortSignal) => {
        cancelSignal = signal;
        return new Promise<Blob>((resolve) => {
          resolveCancelled = resolve;
        });
      }
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByText('Loading audio...');
    fireEvent.click(screen.getByRole('button', { name: /cancel voice playback/i }));
    expect(cancelSignal.aborted).toBe(true);

    await act(async () => {
      resolveCancelled(new Blob(['cancelled-audio'], { type: 'audio/mpeg' }));
    });
    expect(MockAudio.instances).toHaveLength(0);

    // 2. Switch immediately to uncached message 2 while uncached message 1 is in-flight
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

    fireEvent.click(screen.getByRole('button', { name: /play voice response/i }));
    expect(abortedSignal.aborted).toBe(true);

    // Even if stale promise resolves late, it must NOT create an extra Audio instance
    await act(async () => {
      resolveStale(new Blob(['stale-audio'], { type: 'audio/mpeg' }));
    });

    await waitFor(() => {
      expect(MockAudio.instances).toHaveLength(1);
    });
    expect(MockAudio.instances[0].play).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: /pause voice playback/i })).toHaveLength(1);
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

  it('offers browser speech synthesis fallback inside the TTS error alert and plays cleanly on click', async () => {
    const origSpeechSynth = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    const origUtterance = Object.getOwnPropertyDescriptor(window, 'SpeechSynthesisUtterance');

    const spokenUtterances: Array<{ text: string; rate: number; lang: string; onstart?: () => void; onend?: () => void }> = [];
    const speakMock = vi.fn((u: { text: string; rate: number; lang: string; onstart?: () => void; onend?: () => void }) => {
      spokenUtterances.push(u);
      u.onstart?.();
    });
    const cancelMock = vi.fn();
    const pauseMock = vi.fn();
    const resumeMock = vi.fn();

    class MockUtterance {
      text: string;
      rate = 1;
      lang = '';
      onstart?: () => void;
      onend?: () => void;
      onpause?: () => void;
      onresume?: () => void;
      onerror?: (ev?: unknown) => void;
      constructor(text: string) {
        this.text = text;
      }
    }

    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speaking: false,
        paused: false,
        speak: speakMock,
        cancel: cancelMock,
        pause: pauseMock,
        resume: resumeMock,
      },
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockUtterance,
    });

    try {
      await renderLoadedConversationApp();

      mockSynthesizeVoice.mockRejectedValueOnce(
        new ApiError(429, 'voice_quota_exhausted', 'ElevenLabs voice quota exceeded.')
      );

      fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('ElevenLabs voice quota exceeded.');

      const fallbackBtn = screen.getByRole('button', { name: /use browser voice/i });
      fireEvent.click(fallbackBtn);

      expect(speakMock).toHaveBeenCalledTimes(1);
      expect(spokenUtterances[0].text.length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole('button', { name: /pause voice playback/i }));
      expect(pauseMock).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: /resume voice playback/i }));
      expect(resumeMock).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
      expect(cancelMock).toHaveBeenCalled();
    } finally {
      if (origSpeechSynth) {
        Object.defineProperty(window, 'speechSynthesis', origSpeechSynth);
      } else {
        delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
      }
      if (origUtterance) {
        Object.defineProperty(window, 'SpeechSynthesisUtterance', origUtterance);
      } else {
        delete (window as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
      }
    }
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
    expect(screen.queryByRole('button', { name: /disable web search|enable web search/i })).toBeNull();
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

  it('forwards voice_language & voice_auto_detect to transcribeVoice and sends one-shot voice_mode + STT metadata on streamChat', async () => {
    mockFetchSettings.mockResolvedValueOnce({
      ...MOCK_SETTINGS,
      voice_enabled: true,
      voice_language: 'tanglish',
      voice_auto_detect: false,
    });
    mockTranscribeVoice.mockResolvedValueOnce({
      text: 'React hooks easy ah explain pannu',
      language_code: 'tam',
      language_probability: 0.92,
      detected_style: 'tanglish',
      speech_detected: true,
    });
    mockStreamChat
      .mockImplementationOnce(
        async (_token: string, _payload: unknown, callbacks: StreamCallbacks) => {
          const userMsg = makeMessage({
            id: 'u-voice-1',
            role: 'user',
            content: 'React hooks easy ah explain pannu pls',
            model: null,
          });
          const assistantMsg = makeMessage({
            id: 'a-voice-1',
            role: 'assistant',
            content: 'Sure! React hooks allow state cleanly.',
          });
          callbacks.onMeta({
            conversation: MOCK_CONVERSATION,
            user_message: userMsg,
            assistant_message: assistantMsg,
          });
          callbacks.onDelta({ message_id: assistantMsg.id, text: assistantMsg.content });
          callbacks.onDone({ message: assistantMsg, status: 'completed' });
        }
      )
      .mockImplementationOnce(
        async (_token: string, _payload: unknown, callbacks: StreamCallbacks) => {
          const userMsg = makeMessage({
            id: 'u-typed-2',
            role: 'user',
            content: 'Now compare with Vue',
            model: null,
          });
          const assistantMsg = makeMessage({
            id: 'a-typed-2',
            role: 'assistant',
            content: 'Vue uses Composition API.',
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

    // Dictate via microphone
    fireEvent.click(screen.getByRole('button', { name: /start voice recording/i }));
    await screen.findByRole('button', { name: /stop recording/i });
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }));

    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(input.value).toBe('React hooks easy ah explain pannu');
    });
    expect(mockTranscribeVoice).toHaveBeenCalledWith(
      'test-jwt-token',
      expect.any(Blob),
      expect.objectContaining({
        filename: 'voice-recording.webm',
        voice_language: 'tanglish',
        auto_detect: false,
        signal: expect.any(AbortSignal),
      })
    );
    expect(
      screen.getByRole('status', { name: /detected voice language: tanglish/i })
    ).toHaveTextContent('Detected: Tanglish');
    expect(mockStreamChat).not.toHaveBeenCalled();

    // Edit text and send -> includes one-shot voice_mode + STT metadata
    fireEvent.change(input, { target: { value: 'React hooks easy ah explain pannu pls' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(mockStreamChat).toHaveBeenCalledTimes(1);
    });
    expect(mockStreamChat.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        conversation_id: 'conv-voice-1',
        content: 'React hooks easy ah explain pannu pls',
        voice_mode: true,
        voice_language: 'tanglish',
        stt_language_code: 'tam',
        stt_language_probability: 0.92,
      })
    );
    expect(await screen.findByText('Sure! React hooks allow state cleanly.')).toBeInTheDocument();
    expect(screen.queryByText(/detected:/i)).toBeNull();

    // Subsequent typed message must NOT carry voice_mode or stt_* metadata
    fireEvent.change(input, { target: { value: 'Now compare with Vue' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(mockStreamChat).toHaveBeenCalledTimes(2);
    });
    const secondPayload = mockStreamChat.mock.calls[1][1] as Record<string, unknown>;
    expect(secondPayload.voice_mode).toBeUndefined();
    expect(secondPayload.stt_language_code).toBeUndefined();
    expect(secondPayload.stt_language_probability).toBeUndefined();
  });

  it('honors voice_enabled: false on load and hides Listen controls while stopping active playback when disabled in Settings', async () => {
    // 1. voice_enabled: false on initial load hides Listen buttons
    mockFetchSettings.mockResolvedValueOnce({
      ...MOCK_SETTINGS,
      voice_enabled: false,
    });
    const firstRender = await renderLoadedConversationApp();
    expect(screen.queryByRole('button', { name: /play voice response/i })).toBeNull();
    firstRender.unmount();

    // 2. Active playback stops and Listen buttons hide immediately when disabled in Settings
    mockFetchSettings.mockResolvedValueOnce({
      ...MOCK_SETTINGS,
      voice_enabled: true,
      voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
      voice_language: 'auto',
      voice_speed: 1.0,
      voice_auto_detect: true,
    });
    mockSynthesizeVoice.mockResolvedValueOnce(new Blob(['active-mp3'], { type: 'audio/mpeg' }));

    await renderLoadedConversationApp();
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    const activeAudio = MockAudio.instances[0];
    expect(activeAudio.paused).toBe(false);

    fireEvent.click(screen.getByTitle('Model and system settings'));
    const dialog = await screen.findByRole('dialog');
    expect(mockFetchVoiceCatalog).toHaveBeenCalledWith('test-jwt-token', expect.any(AbortSignal));

    const updatedOff: UserSettings = {
      ...MOCK_SETTINGS,
      voice_enabled: false,
      voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
      voice_language: 'auto',
      voice_speed: 1.0,
      voice_auto_detect: true,
    };
    mockUpdateSettings.mockResolvedValueOnce(updatedOff);

    fireEvent.click(within(dialog).getByLabelText(/enable voice responses/i));
    fireEvent.click(within(dialog).getByRole('button', { name: /save settings/i }));

    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith(
        'test-jwt-token',
        expect.objectContaining({ voice_enabled: false })
      );
    });
    expect(activeAudio.pause).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-1');
    expect(screen.queryByRole('button', { name: /play voice response/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /pause voice playback/i })).toBeNull();
  });

  it('forwards voice_id, speed, voice_language, and ISO language_code to TTS, and invalidates replay cache on settings change or sign-out', async () => {
    const initialVoiceSettings: UserSettings = {
      ...MOCK_SETTINGS,
      voice_enabled: true,
      voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
      voice_language: 'tamil',
      voice_speed: 0.85,
      voice_auto_detect: true,
    };
    mockFetchSettings.mockResolvedValueOnce(initialVoiceSettings);
    mockSynthesizeVoice.mockResolvedValue(new Blob(['tts-audio'], { type: 'audio/mpeg' }));

    await renderLoadedConversationApp();

    // 1. Tamil passes ISO language_code='ta' + voice_id + speed + voice_language
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoice).toHaveBeenNthCalledWith(
      1,
      'test-jwt-token',
      {
        text: historicalMessages[1].content,
        voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
        speed: 0.85,
        voice_language: 'tamil',
        language_code: 'ta',
      },
      expect.any(AbortSignal)
    );

    // Stop and replay -> hits cache (still 1 call)
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoice).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(2);

    // 2. Update voice_id / voice_speed / voice_language -> invalidates cache key!
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    fireEvent.click(screen.getByTitle('Model and system settings'));
    const dialog = await screen.findByRole('dialog');

    const tanglishSettings: UserSettings = {
      ...initialVoiceSettings,
      voice_id: 'JBFqnCBsd6RMkjVDRZzb',
      voice_language: 'tanglish',
      voice_speed: 1.15,
    };
    mockUpdateSettings.mockResolvedValueOnce(tanglishSettings);

    fireEvent.change(within(dialog).getByLabelText(/voice selection/i), {
      target: { value: 'JBFqnCBsd6RMkjVDRZzb' },
    });
    fireEvent.change(within(dialog).getByLabelText(/language preference/i), {
      target: { value: 'tanglish' },
    });
    fireEvent.change(within(dialog).getByLabelText(/speaking speed/i), {
      target: { value: '1.15' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /save settings/i }));
    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /close settings/i }));

    // Replaying a-hist-1 now misses cache and omits ISO language_code for 'tanglish'
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoice).toHaveBeenCalledTimes(2);
    expect(mockSynthesizeVoice).toHaveBeenNthCalledWith(
      2,
      'test-jwt-token',
      {
        text: historicalMessages[1].content,
        voice_id: 'JBFqnCBsd6RMkjVDRZzb',
        speed: 1.15,
        voice_language: 'tanglish',
      },
      expect.any(AbortSignal)
    );
    const secondPayloadSent = mockSynthesizeVoice.mock.calls[1][1] as Record<string, unknown>;
    expect(secondPayloadSent.language_code).toBeUndefined();

    // 3. Sign-out clears replay cache completely
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });

    // Simulate auth session sign-out -> sign-in back with same settings
    mockFetchSettings.mockResolvedValueOnce(tanglishSettings);
    await act(async () => {
      authStateHandler?.('SIGNED_OUT', null);
    });
    await act(async () => {
      authStateHandler?.('SIGNED_IN', MOCK_SESSION);
    });

    const convButton = await screen.findByRole('button', { name: 'Multilingual Voice Chat' });
    fireEvent.click(convButton);
    await screen.findByText(/React hooks let function components/i);

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoice).toHaveBeenCalledTimes(3);
  });

  it('streams progressive MP3 chunks via MediaSource, caches full audio, supports immediate Stop, and falls back to Blob if MSE fails', async () => {
    class MockSourceBuffer extends EventTarget {
      updating = false;
      appendedBuffers: ArrayBuffer[] = [];
      abort = vi.fn(() => {
        this.updating = false;
      });
      appendBuffer = vi.fn((buffer: ArrayBuffer) => {
        this.appendedBuffers.push(buffer);
        this.updating = true;
        queueMicrotask(() => {
          if (this.updating) {
            this.updating = false;
            this.dispatchEvent(new Event('updateend'));
          }
        });
      });
    }

    let addSourceBufferThrows = false;
    const createdMediaSources: MockMediaSource[] = [];
    class MockMediaSource extends EventTarget {
      static isTypeSupported = vi.fn((mime: string) => mime === 'audio/mpeg');
      readyState: 'closed' | 'open' | 'ended' = 'closed';
      sourceBuffers: MockSourceBuffer[] = [];
      endOfStream = vi.fn(() => {
        this.readyState = 'ended';
      });
      addSourceBuffer = vi.fn((mime: string) => {
        if (addSourceBufferThrows) {
          throw new DOMException(`Unsupported mime: ${mime}`, 'NotSupportedError');
        }
        const sb = new MockSourceBuffer();
        this.sourceBuffers.push(sb);
        return sb as unknown as SourceBuffer;
      });

      constructor() {
        super();
        createdMediaSources.push(this);
        queueMicrotask(() => {
          if (this.readyState === 'closed') {
            this.readyState = 'open';
            this.dispatchEvent(new Event('sourceopen'));
          }
        });
      }
    }

    globalThis.MediaSource = MockMediaSource as unknown as typeof MediaSource;

    await renderLoadedConversationApp();

    // 1. Progressive 2-chunk MSE stream: playback begins on chunk 1 before chunk 2 arrives
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream1 = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(new Uint8Array([0x49, 0x44, 0x33, 0x01]));
      },
    });
    mockSynthesizeVoiceStream.mockResolvedValueOnce(
      new Response(stream1, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);

    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoiceStream).toHaveBeenCalledTimes(1);
    expect(mockSynthesizeVoice).not.toHaveBeenCalled();
    expect(createdMediaSources).toHaveLength(1);
    expect(createdMediaSources[0].addSourceBuffer).toHaveBeenCalledWith('audio/mpeg');
    expect(MockAudio.instances).toHaveLength(1);
    expect(MockAudio.instances[0].play).toHaveBeenCalledTimes(1);
    expect(createdMediaSources[0].endOfStream).not.toHaveBeenCalled();

    // Finish chunk 2 -> appends, calls endOfStream, and caches complete Blob
    await act(async () => {
      streamController.enqueue(new Uint8Array([0xff, 0xfb, 0x90, 0x00]));
      streamController.close();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(createdMediaSources[0].endOfStream).toHaveBeenCalledTimes(1);
    });
    expect(createdMediaSources[0].sourceBuffers[0].appendedBuffers).toHaveLength(2);

    // Stop and replay a-hist-1 -> hits replay cache without calling synthesizeVoiceStream again
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(mockSynthesizeVoiceStream).toHaveBeenCalledTimes(1);
    expect(MockAudio.instances).toHaveLength(2);

    // 2. Immediate Stop mid-stream cancels reader, aborts signal, and ends MediaSource
    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    let midStreamSignal!: AbortSignal;
    let firstReadDone = false;
    const midStreamResponse = {
      body: {
        getReader: () => ({
          read: vi.fn(async () => {
            if (!firstReadDone) {
              firstReadDone = true;
              return { done: false, value: new Uint8Array([0x49, 0x44, 0x33]) };
            }
            return new Promise<{ done: boolean; value?: Uint8Array }>(() => {});
          }),
          cancel: cancelSpy,
        }),
      },
    } as unknown as Response;

    mockSynthesizeVoiceStream.mockImplementationOnce(
      async (_token: string, _payload: unknown, signal: AbortSignal) => {
        midStreamSignal = signal;
        return midStreamResponse;
      }
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[1]);
    await screen.findByRole('button', { name: /pause voice playback/i });

    fireEvent.click(screen.getByRole('button', { name: /stop voice playback/i }));
    expect(midStreamSignal.aborted).toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(createdMediaSources[1].endOfStream).toHaveBeenCalled();

    // 3. Automatic Blob fallback when MediaSource.addSourceBuffer throws before playback starts
    addSourceBufferThrows = true;
    const fallbackStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0x01, 0x02]));
        controller.enqueue(new Uint8Array([0x03, 0x04]));
        controller.close();
      },
    });
    mockSynthesizeVoiceStream.mockResolvedValueOnce(
      new Response(fallbackStream, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[1]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    expect(screen.queryByRole('alert')).toBeNull();
    const lastAudio = MockAudio.instances[MockAudio.instances.length - 1];
    expect(lastAudio.play).toHaveBeenCalledTimes(1);
  });

  it('orchestrates SettingsModal Voice Preview inside App, stops chat audio, surfaces errors, and aborts on close', async () => {
    mockSynthesizeVoice.mockResolvedValueOnce(new Blob(['chat-mp3'], { type: 'audio/mpeg' }));

    await renderLoadedConversationApp();

    // Start chat playback first
    fireEvent.click(screen.getAllByRole('button', { name: /play voice response/i })[0]);
    await screen.findByRole('button', { name: /pause voice playback/i });
    const chatAudio = MockAudio.instances[0];

    // Open Settings -> fetches catalog and lets user play preview
    fireEvent.click(screen.getByTitle('Model and system settings'));
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => {
      expect(mockFetchVoiceCatalog).toHaveBeenCalledTimes(1);
    });

    mockPreviewVoice.mockResolvedValueOnce(new Blob(['preview-mp3'], { type: 'audio/mpeg' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /play voice preview/i }));

    // Starting preview stops active chat playback immediately
    expect(chatAudio.pause).toHaveBeenCalled();
    expect(mockPreviewVoice).toHaveBeenCalledWith(
      'test-jwt-token',
      expect.objectContaining({
        voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
        voice_language: 'auto',
        speed: 1,
      }),
      expect.any(AbortSignal)
    );
    await within(dialog).findByRole('button', { name: /stop voice preview/i });
    expect(MockAudio.instances).toHaveLength(2);
    const previewAudio = MockAudio.instances[1];
    expect(previewAudio.play).toHaveBeenCalledTimes(1);

    // Stop preview cleanly
    fireEvent.click(within(dialog).getByRole('button', { name: /stop voice preview/i }));
    expect(previewAudio.pause).toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: /play voice preview/i })).toBeInTheDocument();

    // Preview error shows alert inside modal, then closing aborts in-flight preview
    mockPreviewVoice.mockRejectedValueOnce(
      new ApiError(502, 'voice_provider_error', 'Voice preview temporarily unavailable.')
    );
    fireEvent.click(within(dialog).getByRole('button', { name: /play voice preview/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Voice preview temporarily unavailable.'
    );

    let closeAbortSignal!: AbortSignal;
    mockPreviewVoice.mockImplementationOnce(
      (_token: string, _payload: VoicePreviewPayload, signal: AbortSignal) => {
        closeAbortSignal = signal;
        return new Promise<Blob>(() => {});
      }
    );
    fireEvent.click(within(dialog).getByRole('button', { name: /play voice preview/i }));
    await waitFor(() => {
      expect(closeAbortSignal).toBeDefined();
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /close settings/i }));
    expect(closeAbortSignal.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Voice API client helpers (lib/api.ts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends multipart audio (with auto_detect/voice_language) for transcribeVoice, TTS JSON, previewVoice, voice catalog, and streamChat metadata', async () => {
    const realApi = await vi.importActual<typeof import('../lib/api')>('../lib/api');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          text: 'வணக்கம்',
          language_code: 'tam',
          detected_style: 'tamil',
          speech_detected: true,
          model_id: 'scribe_v2',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const inputBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
    const sttResult = await realApi.transcribeVoice('jwt-abc', inputBlob, {
      filename: 'clip.webm',
      language_code: 'tam',
      auto_detect: false,
      voice_language: 'tamil',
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
    expect(sentForm.get('auto_detect')).toBe('false');
    expect(sentForm.get('voice_language')).toBe('tamil');
    expect(sentForm.get('file')).toBeTruthy();

    // Synthesize success with voice_id, speed, voice_language, language_code
    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33]);
    fetchSpy.mockResolvedValueOnce(
      new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    );
    const controller = new AbortController();
    const ttsBlob = await realApi.synthesizeVoice(
      'jwt-abc',
      {
        text: 'Hello from Z',
        voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
        speed: 0.9,
        voice_language: 'english',
        language_code: 'en',
      },
      controller.signal
    );
    expect(ttsBlob.size).toBe(3);

    const [ttsUrl, ttsInit] = fetchSpy.mock.calls[1];
    expect(String(ttsUrl)).toMatch(/\/api\/voice\/synthesize$/);
    expect(ttsInit?.method).toBe('POST');
    expect(ttsInit?.signal).toBe(controller.signal);
    expect(ttsInit?.body).toBe(
      JSON.stringify({
        text: 'Hello from Z',
        voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
        speed: 0.9,
        voice_language: 'english',
        language_code: 'en',
      })
    );

    // fetchVoiceCatalog + previewVoice
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          default_voice_id: 'Xb7hH8MSUJpSbSDYk0k2',
          voices: CURATED_VOICE_OPTIONS,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const catalog = await realApi.fetchVoiceCatalog('jwt-abc');
    expect(catalog.default_voice_id).toBe('Xb7hH8MSUJpSbSDYk0k2');
    expect(catalog.voices).toHaveLength(3);
    expect(String(fetchSpy.mock.calls[2][0])).toMatch(/\/api\/voice\/voices$/);

    fetchSpy.mockResolvedValueOnce(
      new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    );
    const previewBlob = await realApi.previewVoice('jwt-abc', {
      voice_id: 'SAz9YHcvj6GT2YYXdXww',
      voice_language: 'tanglish',
      speed: 1.05,
    });
    expect(previewBlob.size).toBe(3);
    const [previewUrl, previewInit] = fetchSpy.mock.calls[3];
    expect(String(previewUrl)).toMatch(/\/api\/voice\/preview$/);
    expect(previewInit?.body).toBe(
      JSON.stringify({
        voice_id: 'SAz9YHcvj6GT2YYXdXww',
        voice_language: 'tanglish',
        speed: 1.05,
      })
    );

    // synthesizeVoiceStream returns raw Response for progressive MSE reading
    const streamRes = new Response(mp3Bytes, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
    fetchSpy.mockResolvedValueOnce(streamRes);
    const rawStreamRes = await realApi.synthesizeVoiceStream(
      'jwt-abc',
      { text: 'Stream test', speed: 1.1 },
      controller.signal
    );
    expect(rawStreamRes).toBe(streamRes);
    expect(String(fetchSpy.mock.calls[4][0])).toMatch(/\/api\/voice\/synthesize$/);

    // streamChat forwards voice_mode, voice_language, stt_language_code, stt_language_probability
    const sseBody = new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(sseBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    );
    await realApi.streamChat(
      'jwt-abc',
      {
        conversation_id: 'conv-1',
        content: 'Vanakkam',
        voice_mode: true,
        voice_language: 'tanglish',
        stt_language_code: 'tam',
        stt_language_probability: 0.94,
      },
      {
        onMeta: vi.fn(),
        onRetry: vi.fn(),
        onDelta: vi.fn(),
        onDone: vi.fn(),
        onError: vi.fn(),
      },
      controller.signal
    );
    const [chatUrl, chatInit] = fetchSpy.mock.calls[5];
    expect(String(chatUrl)).toMatch(/\/api\/chat\/stream$/);
    expect(JSON.parse(String(chatInit?.body))).toEqual({
      conversation_id: 'conv-1',
      content: 'Vanakkam',
      voice_mode: true,
      voice_language: 'tanglish',
      stt_language_code: 'tam',
      stt_language_probability: 0.94,
    });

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
