import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';
import type {
  ChatMessage,
  ChatResponse,
  Conversation,
  ConversationDetail,
  FeatureFlags,
  PublicConfig,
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

import App from '../App';
import { ApiError, sendChat, streamChat } from '../lib/api';

const BASE_FLAGS: FeatureFlags = {
  memory: false,
  documents: false,
  feedback: false,
  web_search: true,
  voice: false,
  export: false,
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
  features: BASE_FLAGS,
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
  features: BASE_FLAGS,
};

const NON_MONOCHROME_CLASS_RE =
  /(?:^|\s)(?:[a-z0-9-]+:)*(?:bg|text|border|ring|from|to|via|fill|stroke|accent|shadow|outline|decoration)-(?:blue|purple|indigo|violet|cyan|sky|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|mocha|stone|slate|zinc|gray|neutral)(?:-|\b)|\bmocha\b/i;

function assertObsidianMonochromeDom(root: HTMLElement) {
  const nodes = [root, ...Array.from(root.querySelectorAll<HTMLElement>('[class]'))];
  for (const el of nodes) {
    const cls = el.getAttribute('class') || '';
    expect(cls).not.toMatch(NON_MONOCHROME_CLASS_RE);
  }
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1',
    user_id: 'user-1',
    title: 'Streaming Chat',
    created_at: '2026-12-21T10:00:00Z',
    updated_at: '2026-12-21T10:00:00Z',
    ...overrides,
  };
}

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'assistant',
    content: '',
    status: 'completed',
    model: 'gemini-3.5-flash-lite',
    metadata: {},
    created_at: '2026-12-21T10:00:01Z',
    updated_at: '2026-12-21T10:00:01Z',
    ...overrides,
  };
}

function formatSseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

interface ControlledSseStream {
  stream: ReadableStream<Uint8Array>;
  enqueueText: (text: string) => void;
  enqueueBytes: (bytes: Uint8Array) => void;
  close: () => void;
  error: (err: unknown) => void;
  isCancelled: () => boolean;
}

function createControlledSseStream(): ControlledSseStream {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
      closed = true;
    },
  });

  return {
    stream,
    enqueueText(text: string) {
      if (!closed) {
        controller.enqueue(encoder.encode(text));
      }
    },
    enqueueBytes(bytes: Uint8Array) {
      if (!closed) {
        controller.enqueue(bytes);
      }
    },
    close() {
      if (!closed) {
        closed = true;
        controller.close();
      }
    },
    error(err: unknown) {
      if (!closed) {
        closed = true;
        controller.error(err);
      }
    },
    isCancelled() {
      return cancelled;
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(stream: ReadableStream<Uint8Array>, status = 200): Response {
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

interface RecordedStreamRequest {
  url: string;
  init: RequestInit | undefined;
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}

interface RecordedStopRequest {
  url: string;
  init: RequestInit | undefined;
  body: { conversation_id: string; message_id: string };
}

interface FetchRouterContext {
  conversations: Conversation[];
  detailsById: Record<string, ConversationDetail>;
  streamRequests: RecordedStreamRequest[];
  stopRequests: RecordedStopRequest[];
  enqueueStreamHandler: (
    handler: (req: RecordedStreamRequest) => Response | Promise<Response>
  ) => void;
  enqueueStopHandler: (
    handler: (req: RecordedStopRequest) => Response | Promise<Response>
  ) => void;
}

function setupFetchRouter(options?: {
  initialConversations?: Conversation[];
  detailsById?: Record<string, ConversationDetail>;
}): FetchRouterContext {
  const conversations = [...(options?.initialConversations ?? [])];
  const detailsById: Record<string, ConversationDetail> = { ...(options?.detailsById ?? {}) };
  const streamRequests: RecordedStreamRequest[] = [];
  const stopRequests: RecordedStopRequest[] = [];
  const streamHandlers: Array<(req: RecordedStreamRequest) => Response | Promise<Response>> = [];
  const stopHandlers: Array<(req: RecordedStopRequest) => Response | Promise<Response>> = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const path = new URL(url, 'http://localhost').pathname;

    if (method === 'GET' && path === '/api/config') {
      return jsonResponse(MOCK_PUBLIC_CONFIG);
    }
    if (method === 'GET' && path === '/api/settings') {
      return jsonResponse(MOCK_SETTINGS);
    }
    if (method === 'GET' && path === '/api/conversations') {
      return jsonResponse(conversations);
    }
    if (method === 'GET' && path.startsWith('/api/conversations/')) {
      const convId = decodeURIComponent(path.slice('/api/conversations/'.length));
      const detail = detailsById[convId];
      if (!detail) {
        return jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }
      return jsonResponse(detail);
    }
    if (method === 'POST' && path === '/api/chat/stream') {
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      const recorded: RecordedStreamRequest = {
        url,
        init,
        body: parsedBody,
        signal: init?.signal,
      };
      streamRequests.push(recorded);
      const next = streamHandlers.shift();
      if (!next) {
        throw new Error('Unexpected POST /api/chat/stream without registered handler');
      }
      return await next(recorded);
    }
    if (method === 'POST' && path === '/api/chat/stop') {
      const parsedBody = init?.body
        ? (JSON.parse(String(init.body)) as { conversation_id: string; message_id: string })
        : { conversation_id: '', message_id: '' };
      const recorded: RecordedStopRequest = { url, init, body: parsedBody };
      stopRequests.push(recorded);
      const next = stopHandlers.shift();
      if (next) {
        return await next(recorded);
      }
      return jsonResponse({
        message_id: parsedBody.message_id,
        status: 'stopped',
        content: '',
      });
    }

    throw new Error(`Unhandled fetch call in test: ${method} ${path}`);
  });

  return {
    conversations,
    detailsById,
    streamRequests,
    stopRequests,
    enqueueStreamHandler(handler) {
      streamHandlers.push(handler);
    },
    enqueueStopHandler(handler) {
      stopHandlers.push(handler);
    },
  };
}

let authStateHandler: ((event: string, nextSession: Session | null) => void) | null = null;
const openStreamsToClose: ControlledSseStream[] = [];

function createTrackedStream(): ControlledSseStream {
  const s = createControlledSseStream();
  openStreamsToClose.push(s);
  return s;
}

async function renderAuthenticatedApp() {
  const result = render(<App />);
  const input = (await screen.findByLabelText('Message input')) as HTMLTextAreaElement;
  await waitFor(() => {
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
  });
  return { ...result, input };
}

function sendPrompt(input: HTMLTextAreaElement, text: string) {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: /send message/i }));
}

describe('Frontend Streaming Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authStateHandler = null;
    openStreamsToClose.length = 0;

    mockGetSession.mockResolvedValue({ data: { session: MOCK_SESSION }, error: null });
    mockOnAuthStateChange.mockImplementation(
      (cb: (event: string, nextSession: Session | null) => void) => {
        authStateHandler = cb;
        return {
          data: { subscription: { unsubscribe: vi.fn() } },
        };
      }
    );
    mockSignOut.mockImplementation(async () => {
      authStateHandler?.('SIGNED_OUT', null);
      return { error: null };
    });
    mockRefreshSession.mockResolvedValue({ data: { session: null }, error: null });
  });

  afterEach(() => {
    for (const s of openStreamsToClose) {
      s.close();
    }
    openStreamsToClose.length = 0;
    cleanup();
    vi.restoreAllMocks();
  });

  describe('1. Real-time SSE chunked streaming & UTF-8 framing', () => {
    it('shows "Generating response..." strictly until first non-empty token, decodes split multi-byte Tamil UTF-8 & SSE frames, renders inside .prose-container[data-streaming="true"] before done, and keeps monochrome DOM', async () => {
      const router = setupFetchRouter();
      const controlled = createTrackedStream();
      const conv = makeConversation({ id: 'conv-tamil-1', title: 'Tamil Stream' });
      const userMsg = makeMessage({
        id: 'u-tamil-1',
        conversation_id: conv.id,
        role: 'user',
        content: 'தமிழ் மொழியில் விளக்குங்கள்',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-tamil-1',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });
      const fullAssistantText = 'வணக்கம்! தமிழ் **கவிதை**\n\n- அழகு';

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(controlled.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      assertObsidianMonochromeDom(container);

      sendPrompt(input, 'தமிழ் மொழியில் விளக்குங்கள்');

      // Phase A: Before any SSE chunks arrive -> "Generating response..." visible, no .prose-container yet
      expect(await screen.findByText('Generating response...')).toBeInTheDocument();
      expect(container.querySelector('.prose-container')).toBeNull();
      expect(screen.getByRole('button', { name: /stop generating/i })).toBeInTheDocument();
      assertObsidianMonochromeDom(container);

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });
      const reqHeaders = router.streamRequests[0].init?.headers as Record<string, string>;
      expect(reqHeaders.Accept).toBe('text/event-stream');
      expect(reqHeaders.Authorization).toBe('Bearer test-jwt-token');
      expect(router.streamRequests[0].init?.cache).toBe('no-store');

      // Phase B: Keep-alive comment + meta + empty delta -> "Generating response..." MUST remain visible
      await act(async () => {
        controlled.enqueueText(': keep-alive\n\n');
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled.enqueueText(formatSseFrame('delta', { message_id: assistantShell.id, text: '' }));
        await Promise.resolve();
      });

      expect(screen.getByText('Generating response...')).toBeInTheDocument();
      expect(container.querySelector('.prose-container')).toBeNull();

      // Phase C: Split chunk #1 inside a 3-byte Tamil UTF-8 character ('வ' = 0xE0 0xAE 0xB5) and before \n\n
      const encoder = new TextEncoder();
      const chunk1Bytes = encoder.encode(
        formatSseFrame('delta', { message_id: assistantShell.id, text: 'வணக்கம்! ' })
      );
      const splitIndex1 = chunk1Bytes.indexOf(0xe0) + 1; // splits right inside 3-byte Tamil char
      expect(splitIndex1).toBeGreaterThan(0);

      await act(async () => {
        controlled.enqueueBytes(chunk1Bytes.slice(0, splitIndex1));
        await Promise.resolve();
      });

      // Still incomplete UTF-8 + incomplete SSE frame -> loading indicator must still show
      expect(screen.getByText('Generating response...')).toBeInTheDocument();
      expect(container.querySelector('.prose-container')).toBeNull();

      await act(async () => {
        controlled.enqueueBytes(chunk1Bytes.slice(splitIndex1));
        await Promise.resolve();
      });

      // First non-empty token arrived -> "Generating response..." disappears and .prose-container[data-streaming="true"] renders BEFORE done
      await waitFor(() => {
        expect(screen.queryByText('Generating response...')).toBeNull();
      });
      const proseDuringStream = container.querySelector('.prose-container') as HTMLElement | null;
      expect(proseDuringStream).not.toBeNull();
      expect(proseDuringStream).toHaveAttribute('data-streaming', 'true');
      expect(proseDuringStream?.textContent).toContain('வணக்கம்!');
      expect(proseDuringStream?.textContent).not.toContain('\uFFFD');
      expect(screen.getByRole('button', { name: /stop generating/i })).toBeInTheDocument();
      assertObsidianMonochromeDom(container);

      // Phase D: Split chunk #2 across incomplete SSE header ("event: del" / "ta\n...") AND across a multi-byte Tamil char ('த')
      const chunk2Text = formatSseFrame('delta', {
        message_id: assistantShell.id,
        text: 'தமிழ் **கவிதை**\n\n- அழகு',
      });
      const chunk2Bytes = encoder.encode(chunk2Text);
      const sseHeaderSplit = 10; // splits "event: delta" mid-word
      const secondTamilSplit = chunk2Bytes.indexOf(0xe0, sseHeaderSplit) + 2; // 2nd byte of 3-byte Tamil char
      expect(secondTamilSplit).toBeGreaterThan(sseHeaderSplit);

      await act(async () => {
        controlled.enqueueBytes(chunk2Bytes.slice(0, sseHeaderSplit));
        await Promise.resolve();
      });
      expect(proseDuringStream).toHaveAttribute('data-streaming', 'true');

      await act(async () => {
        controlled.enqueueBytes(chunk2Bytes.slice(sseHeaderSplit, secondTamilSplit));
        await Promise.resolve();
      });
      await act(async () => {
        controlled.enqueueBytes(chunk2Bytes.slice(secondTamilSplit));
      });

      // Incremental token #2 flushes via rAF/timeout BEFORE done arrives
      await waitFor(() => {
        expect(proseDuringStream?.textContent).toContain('தமிழ்');
        expect(proseDuringStream?.textContent).toContain('கவிதை');
        expect(proseDuringStream?.textContent).toContain('அழகு');
      });
      expect(proseDuringStream).toHaveAttribute('data-streaming', 'true');
      expect(proseDuringStream?.querySelector('strong')?.textContent).toBe('கவிதை');
      expect(proseDuringStream?.querySelector('li')?.textContent).toContain('அழகு');
      expect(proseDuringStream?.textContent).not.toContain('\uFFFD');
      assertObsidianMonochromeDom(container);

      // Phase E: Send done & close stream -> data-streaming clears, actions appear, no duplicates
      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('done', {
            message: makeMessage({
              id: assistantShell.id,
              conversation_id: conv.id,
              role: 'assistant',
              content: fullAssistantText,
              status: 'completed',
            }),
            status: 'completed',
          })
        );
        controlled.close();
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')).not.toHaveAttribute('data-streaming');
      });
      expect(screen.queryByText('Generating response...')).toBeNull();
      expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /copy response/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /regenerate response/i })).toBeInTheDocument();
      expect(container.querySelectorAll('.group\\/user')).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/assistant')).toHaveLength(1);
      assertObsidianMonochromeDom(container);
    });

    it('streamChat decodes byte-by-byte split Tamil + 4-byte emoji UTF-8, CRLF frames, and trailing EOF frame without trailing blank line', async () => {
      const encoder = new TextEncoder();
      const payload = [
        ': keep-alive\r\n\r\n',
        'event: meta\r\ndata: {"conversation":{"id":"c1","user_id":"u1","title":"T","created_at":"2026-12-21T00:00:00Z","updated_at":"2026-12-21T00:00:00Z"},"user_message":null,"assistant_message":{"id":"a1","conversation_id":"c1","user_id":"u1","role":"assistant","content":"","status":"streaming","model":"gemini-3.5-flash-lite","metadata":{},"created_at":"2026-12-21T00:00:00Z","updated_at":"2026-12-21T00:00:00Z"}}\r\n\r\n',
        'event: delta\r\ndata: {"message_id":"a1","text":"தமிழ் 🚀"}\r\n\r\n',
        // Trailing done event without trailing \n\n to exercise decoder.decode() EOF flush
        'event: done\ndata: {"message":{"id":"a1","conversation_id":"c1","user_id":"u1","role":"assistant","content":"தமிழ் 🚀","status":"completed","model":"gemini-3.5-flash-lite","metadata":{},"created_at":"2026-12-21T00:00:00Z","updated_at":"2026-12-21T00:00:00Z"},"status":"completed"}',
      ].join('');
      const bytes = encoder.encode(payload);

      const byteStream = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < bytes.length; i += 2) {
            c.enqueue(bytes.slice(i, i + 2));
          }
          c.close();
        },
      });

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(sseResponse(byteStream));

      const deltas: string[] = [];
      const onMeta = vi.fn();
      const onDone = vi.fn();
      const onError = vi.fn();
      const controller = new AbortController();

      await streamChat(
        'jwt-123',
        { content: 'தமிழ்' },
        {
          onMeta,
          onRetry: vi.fn(),
          onDelta: (p) => deltas.push(p.text),
          onDone,
          onError,
        },
        controller.signal
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(onMeta).toHaveBeenCalledTimes(1);
      expect(deltas).toEqual(['தமிழ் 🚀']);
      expect(onDone).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'completed',
          message: expect.objectContaining({ content: 'தமிழ் 🚀' }),
        })
      );
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe('2. Stop Generation & active stream abort on navigation', () => {
    it('cancels AbortController and calls POST /api/chat/stop on Stop click, preserving partial content with zero duplicate bubbles', async () => {
      const router = setupFetchRouter();
      const controlled = createTrackedStream();
      const conv = makeConversation({ id: 'conv-stop-1', title: 'Generators' });
      const userMsg = makeMessage({
        id: 'u-stop-1',
        conversation_id: conv.id,
        role: 'user',
        content: 'Explain Python generators',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-stop-1',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(controlled.stream);
      });
      router.enqueueStopHandler(({ body }) =>
        jsonResponse({
          message_id: body.message_id,
          status: 'stopped',
          content: 'Generators yield values lazily.\n\nExample:',
        })
      );

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Explain Python generators');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });
      const streamSignal = router.streamRequests[0].signal;
      expect(streamSignal).toBeDefined();
      expect(streamSignal?.aborted).toBe(false);

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'Generators yield values lazily.\n\nExample:',
          })
        );
      });

      await waitFor(() => {
        const prose = container.querySelector('.prose-container');
        expect(prose).toHaveAttribute('data-streaming', 'true');
        expect(prose?.textContent).toContain('Generators yield values lazily.');
      });

      fireEvent.click(screen.getByRole('button', { name: /stop generating/i }));

      expect(streamSignal?.aborted).toBe(true);
      await waitFor(() => {
        expect(router.stopRequests).toHaveLength(1);
      });
      expect(router.stopRequests[0].body).toEqual({
        conversation_id: 'conv-stop-1',
        message_id: 'a-stop-1',
      });
      expect((router.stopRequests[0].init?.headers as Record<string, string>)?.Authorization).toBe(
        'Bearer test-jwt-token'
      );

      expect(await screen.findByText('Generation stopped')).toBeInTheDocument();
      const proseAfterStop = container.querySelector('.prose-container');
      expect(proseAfterStop).not.toBeNull();
      expect(proseAfterStop).not.toHaveAttribute('data-streaming');
      expect(proseAfterStop?.textContent).toContain('Generators yield values lazily.');
      expect(proseAfterStop?.textContent).toContain('Example:');
      expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /regenerate response/i })).toBeEnabled();
      expect(container.querySelectorAll('.group\\/user')).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/assistant')).toHaveLength(1);
      assertObsidianMonochromeDom(container);
    });

    it('switching conversations aborts active stream cleanly and loads target conversation without leaking chunks', async () => {
      const conv2 = makeConversation({
        id: 'conv-saved-2',
        title: 'Saved Rust Chat',
        updated_at: '2026-12-21T09:00:00Z',
      });
      const conv2Detail: ConversationDetail = {
        conversation: conv2,
        messages: [
          makeMessage({
            id: 'u-saved-2',
            conversation_id: conv2.id,
            role: 'user',
            content: 'What is Rust borrowing?',
            model: null,
          }),
          makeMessage({
            id: 'a-saved-2',
            conversation_id: conv2.id,
            role: 'assistant',
            content: 'Borrowing lets references access data without taking ownership.',
            status: 'completed',
          }),
        ],
      };

      const router = setupFetchRouter({
        initialConversations: [conv2],
        detailsById: { [conv2.id]: conv2Detail },
      });

      const controlled = createTrackedStream();
      const conv1 = makeConversation({ id: 'conv-live-1', title: 'Live Abort Chat' });
      const userMsg1 = makeMessage({
        id: 'u-live-1',
        conversation_id: conv1.id,
        role: 'user',
        content: 'Start live stream',
        model: null,
      });
      const assistantShell1 = makeMessage({
        id: 'a-live-1',
        conversation_id: conv1.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv1, conv2);
        return sseResponse(controlled.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Start live stream');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });
      const activeSignal = router.streamRequests[0].signal;

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv1,
            user_message: userMsg1,
            assistant_message: assistantShell1,
          })
        );
        controlled.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell1.id,
            text: 'Streaming chunk in conv 1',
          })
        );
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')?.textContent).toContain(
          'Streaming chunk in conv 1'
        );
      });

      // Click second conversation in Sidebar while stream is actively open
      const sidebar = container.querySelector('aside') as HTMLElement;
      fireEvent.click(within(sidebar).getByRole('button', { name: 'Saved Rust Chat' }));

      expect(activeSignal?.aborted).toBe(true);
      await waitFor(() => {
        expect(router.stopRequests).toHaveLength(1);
      });
      expect(router.stopRequests[0].body).toEqual({
        conversation_id: 'conv-live-1',
        message_id: 'a-live-1',
      });

      expect(
        await screen.findByText('Borrowing lets references access data without taking ownership.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/Streaming chunk in conv 1/)).toBeNull();
      expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
      assertObsidianMonochromeDom(container);
    });

    it('clicking New Chat aborts active stream cleanly and resets to welcome screen', async () => {
      const router = setupFetchRouter();
      const controlled = createTrackedStream();
      const conv = makeConversation({ id: 'conv-new-abort-1', title: 'Abort Active Essay' });
      const userMsg = makeMessage({
        id: 'u-new-abort-1',
        conversation_id: conv.id,
        role: 'user',
        content: 'Draft an essay',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-new-abort-1',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(controlled.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Draft an essay');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });
      const activeSignal = router.streamRequests[0].signal;

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'Essay paragraph one...',
          })
        );
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')?.textContent).toContain(
          'Essay paragraph one...'
        );
      });

      const sidebar = container.querySelector('aside') as HTMLElement;
      fireEvent.click(within(sidebar).getByRole('button', { name: /^New Chat$/ }));

      expect(activeSignal?.aborted).toBe(true);
      await waitFor(() => {
        expect(router.stopRequests).toHaveLength(1);
      });
      expect(router.stopRequests[0].body).toEqual({
        conversation_id: 'conv-new-abort-1',
        message_id: 'a-new-abort-1',
      });

      expect(await screen.findByText('What can I help you with?')).toBeInTheDocument();
      expect(screen.queryByText(/Essay paragraph one/)).toBeNull();
      expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
      assertObsidianMonochromeDom(container);
    });
  });

  describe('3. Malformed JSON, silent 0-event streams & pre-meta Retry', () => {
    it('preserves partial text on malformed JSON SSE frame, displays Retry UI with monochrome styling, and supports post-meta Retry', async () => {
      const router = setupFetchRouter();
      const controlled1 = createTrackedStream();
      const controlled2 = createTrackedStream();
      const conv = makeConversation({ id: 'conv-malformed-1', title: 'Malformed Stream' });
      const userMsg = makeMessage({
        id: 'u-malformed-1',
        conversation_id: conv.id,
        role: 'user',
        content: 'Summarize async/await',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-malformed-1',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(controlled1.stream);
      });
      router.enqueueStreamHandler(() => sseResponse(controlled2.stream));

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Summarize async/await');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });

      await act(async () => {
        controlled1.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled1.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'Async functions return promises.',
          })
        );
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')?.textContent).toContain(
          'Async functions return promises.'
        );
      });

      // Emit malformed JSON data frame
      await act(async () => {
        controlled1.enqueueText('event: delta\ndata: {"message_id":"a-malformed-1","text":BROKEN\n\n');
      });

      const retryBtn = await screen.findByRole('button', { name: /^retry$/i });
      expect(retryBtn).toBeEnabled();
      expect(
        screen.getAllByText(
          'Response stream received malformed data from the server. Click Retry to continue.'
        ).length
      ).toBeGreaterThanOrEqual(1);
      // Partial streamed content is preserved
      expect(container.querySelector('.prose-container')?.textContent).toContain(
        'Async functions return promises.'
      );
      expect(container.querySelector('.prose-container')).not.toHaveAttribute('data-streaming');
      assertObsidianMonochromeDom(container);

      // Post-meta Retry regenerates target assistant message without duplicating user bubble
      fireEvent.click(retryBtn);

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(2);
      });
      expect(router.streamRequests[1].body).toEqual(
        expect.objectContaining({
          conversation_id: conv.id,
          regenerate: true,
          target_message_id: 'a-malformed-1',
        })
      );

      await act(async () => {
        controlled2.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: null,
            assistant_message: { ...assistantShell, content: '', status: 'streaming' },
          })
        );
        controlled2.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'Async/await simplifies promise chains.',
          })
        );
        controlled2.enqueueText(
          formatSseFrame('done', {
            message: makeMessage({
              id: assistantShell.id,
              conversation_id: conv.id,
              role: 'assistant',
              content: 'Async/await simplifies promise chains.',
              status: 'completed',
            }),
            status: 'completed',
          })
        );
        controlled2.close();
      });

      expect(
        await screen.findByText('Async/await simplifies promise chains.')
      ).toBeInTheDocument();
      expect(container.querySelectorAll('.group\\/user')).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/assistant')).toHaveLength(1);
      assertObsidianMonochromeDom(container);
    });

    it('exits loading cleanly on silent 0-event SSE stream and shows Retry UI', async () => {
      const router = setupFetchRouter();
      const silentStream = createTrackedStream();

      router.enqueueStreamHandler(() => {
        silentStream.enqueueText(': keep-alive\n\n');
        silentStream.close();
        return sseResponse(silentStream.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Test silent 0-event response');

      expect(
        await screen.findByRole('button', { name: /^retry$/i })
      ).toBeInTheDocument();
      expect(screen.queryByText('Generating response...')).toBeNull();
      expect(
        screen.getAllByText(
          'Response stream ended unexpectedly before completion. Click Retry to continue.'
        ).length
      ).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument();
      assertObsidianMonochromeDom(container);
    });

    it('preserves streamed text when SSE error event arrives with empty partial_content', async () => {
      const router = setupFetchRouter();
      const controlled = createTrackedStream();
      const conv = makeConversation({ id: 'conv-sse-err-1', title: 'SSE Error' });
      const userMsg = makeMessage({
        id: 'u-sse-err-1',
        conversation_id: conv.id,
        role: 'user',
        content: 'Explain indexes',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-sse-err-1',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(controlled.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Explain indexes');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'B-tree indexes speed up range queries.',
          })
        );
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')?.textContent).toContain(
          'B-tree indexes speed up range queries.'
        );
      });

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('error', {
            code: 'upstream_error',
            message: 'Gemini connection dropped mid-turn.',
            message_id: assistantShell.id,
            partial_content: '',
          })
        );
        controlled.close();
      });

      expect(await screen.findByRole('button', { name: /^retry$/i })).toBeInTheDocument();
      expect(screen.getByText('Gemini connection dropped mid-turn.')).toBeInTheDocument();
      expect(container.querySelector('.prose-container')?.textContent).toContain(
        'B-tree indexes speed up range queries.'
      );
      expect(container.querySelector('.prose-container')).not.toHaveAttribute('data-streaming');
      assertObsidianMonochromeDom(container);
    });

    it('pre-meta Retry re-sends user prompt cleanly reusing client_message_id without duplicate bubbles', async () => {
      const router = setupFetchRouter();
      const retrySuccessStream = createTrackedStream();
      const conv = makeConversation({ id: 'conv-premeta-1', title: 'Rust Ownership' });
      const userPrompt = 'Explain Rust ownership cleanly';

      // Attempt 1 fails pre-meta with HTTP 500
      router.enqueueStreamHandler(() =>
        jsonResponse({ error: { code: 'provider_error', message: 'Upstream model busy' } }, 500)
      );
      // Attempt 2 succeeds cleanly
      router.enqueueStreamHandler(() => {
        router.conversations.splice(0, router.conversations.length, conv);
        return sseResponse(retrySuccessStream.stream);
      });

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, userPrompt);

      const retryBtn = await screen.findByRole('button', { name: /^retry$/i });
      expect(screen.getAllByText('Upstream model busy').length).toBeGreaterThanOrEqual(1);
      expect(container.querySelectorAll('.group\\/user')).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/assistant')).toHaveLength(1);

      const attempt1Body = router.streamRequests[0].body;
      expect(attempt1Body.content).toBe(userPrompt);
      expect(attempt1Body.regenerate).toBeUndefined();
      expect(attempt1Body.target_message_id).toBeUndefined();
      expect(typeof attempt1Body.client_message_id).toBe('string');
      expect(String(attempt1Body.client_message_id).length).toBeGreaterThan(0);

      // Click Retry on the failed pre-meta assistant message
      fireEvent.click(retryBtn);

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(2);
      });
      const attempt2Body = router.streamRequests[1].body;
      expect(attempt2Body.content).toBe(userPrompt);
      expect(attempt2Body.regenerate).toBeUndefined();
      expect(attempt2Body.target_message_id).toBeUndefined();
      expect(attempt2Body.client_message_id).toBe(attempt1Body.client_message_id);

      await act(async () => {
        const realUserMsg = makeMessage({
          id: 'u-premeta-real',
          conversation_id: conv.id,
          role: 'user',
          content: userPrompt,
          model: null,
          metadata: { client_message_id: attempt1Body.client_message_id },
        });
        const realAssistantShell = makeMessage({
          id: 'a-premeta-real',
          conversation_id: conv.id,
          role: 'assistant',
          content: '',
          status: 'streaming',
        });
        retrySuccessStream.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: realUserMsg,
            assistant_message: realAssistantShell,
          })
        );
        retrySuccessStream.enqueueText(
          formatSseFrame('delta', {
            message_id: realAssistantShell.id,
            text: 'Ownership enforces a single mutable reference.',
          })
        );
        retrySuccessStream.enqueueText(
          formatSseFrame('done', {
            message: {
              ...realAssistantShell,
              content: 'Ownership enforces a single mutable reference.',
              status: 'completed',
            },
            status: 'completed',
          })
        );
        retrySuccessStream.close();
      });

      expect(
        await screen.findByText('Ownership enforces a single mutable reference.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^retry$/i })).toBeNull();
      expect(screen.getAllByText(userPrompt)).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/user')).toHaveLength(1);
      expect(container.querySelectorAll('.group\\/assistant')).toHaveLength(1);
      assertObsidianMonochromeDom(container);
    });
  });

  describe('4. 401 session expiration during streaming & sendChat helper', () => {
    it('triggers session expiration and redirects to AuthScreen when POST /api/chat/stream returns 401', async () => {
      const router = setupFetchRouter();
      router.enqueueStreamHandler(() =>
        jsonResponse({ error: { code: 'unauthorized', message: 'Token expired' } }, 401)
      );

      const { input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Trigger 401 on stream');

      expect(
        await screen.findByText('Your session has expired. Please sign in again.')
      ).toBeInTheDocument();
      expect(mockRefreshSession).toHaveBeenCalledTimes(1);
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });

    it('aborts active stream and signs out cleanly when POST /api/chat/stop returns 401 mid-stream', async () => {
      const router = setupFetchRouter();
      const controlled = createTrackedStream();
      const conv = makeConversation({ id: 'conv-401-stop', title: 'Stop 401' });
      const userMsg = makeMessage({
        id: 'u-401-stop',
        conversation_id: conv.id,
        role: 'user',
        content: 'Long response',
        model: null,
      });
      const assistantShell = makeMessage({
        id: 'a-401-stop',
        conversation_id: conv.id,
        role: 'assistant',
        content: '',
        status: 'streaming',
      });

      router.enqueueStreamHandler(() => sseResponse(controlled.stream));
      router.enqueueStopHandler(() =>
        jsonResponse({ error: { code: 'unauthorized', message: 'Session expired' } }, 401)
      );

      const { container, input } = await renderAuthenticatedApp();
      sendPrompt(input, 'Long response');

      await waitFor(() => {
        expect(router.streamRequests).toHaveLength(1);
      });
      const streamSignal = router.streamRequests[0].signal;

      await act(async () => {
        controlled.enqueueText(
          formatSseFrame('meta', {
            conversation: conv,
            user_message: userMsg,
            assistant_message: assistantShell,
          })
        );
        controlled.enqueueText(
          formatSseFrame('delta', {
            message_id: assistantShell.id,
            text: 'Streaming before 401 stop',
          })
        );
      });

      await waitFor(() => {
        expect(container.querySelector('.prose-container')?.textContent).toContain(
          'Streaming before 401 stop'
        );
      });

      fireEvent.click(screen.getByRole('button', { name: /stop generating/i }));

      expect(streamSignal?.aborted).toBe(true);
      expect(
        await screen.findByText('Your session has expired. Please sign in again.')
      ).toBeInTheDocument();
      expect(mockRefreshSession).toHaveBeenCalledTimes(1);
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });

    it('sendChat sends POST /api/chat with auth, no-store cache, signal, and parses ChatResponse or ApiError', async () => {
      const chatPayload: ChatResponse = {
        conversation: makeConversation({ id: 'conv-sync-1', title: 'Sync Chat' }),
        user_message: makeMessage({
          id: 'u-sync-1',
          conversation_id: 'conv-sync-1',
          role: 'user',
          content: 'Hello sync',
          model: null,
        }),
        assistant_message: makeMessage({
          id: 'a-sync-1',
          conversation_id: 'conv-sync-1',
          role: 'assistant',
          content: 'Hello from /api/chat!',
          status: 'completed',
        }),
      };

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(chatPayload, 200))
        .mockResolvedValueOnce(
          jsonResponse(
            {
              error: {
                code: 'duplicate_request',
                message: 'A request with this client_message_id is already in progress.',
              },
            },
            409
          )
        );

      const controller = new AbortController();
      const response = await sendChat(
        'jwt-sync-token',
        {
          conversation_id: null,
          content: 'Hello sync',
          client_message_id: 'cid-sync-1',
          web_search: true,
        },
        controller.signal
      );

      expect(response).toEqual(chatPayload);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toMatch(/\/api\/chat$/);
      expect(init?.method).toBe('POST');
      expect(init?.cache).toBe('no-store');
      expect(init?.signal).toBe(controller.signal);
      expect(init?.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-sync-token',
      });
      expect(JSON.parse(String(init?.body))).toEqual({
        conversation_id: null,
        content: 'Hello sync',
        client_message_id: 'cid-sync-1',
        web_search: true,
      });

      await expect(
        sendChat('jwt-sync-token', { content: 'Hello sync', client_message_id: 'cid-sync-1' })
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 409 &&
          err.code === 'duplicate_request'
      );
    });
  });
});
