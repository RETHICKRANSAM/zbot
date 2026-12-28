import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DocumentsModal } from '../components/DocumentsModal';
import { MemoriesModal } from '../components/MemoriesModal';
import {
  createMemory,
  deleteAccountData,
  deleteDocument,
  deleteMemory,
  editChatMessageStream,
  exportAccountData,
  listConversations,
  listDocuments,
  listFeedback,
  listMemories,
  searchDocuments,
  submitFeedback,
  updateMemory,
  uploadDocument,
} from '../lib/api';
import {
  buildExportFilename,
  downloadConversationMarkdown,
  formatConversationMarkdown,
} from '../lib/exportMarkdown';
import {
  VOICE_LANGUAGE_BCP47,
  createSpeechRecognizer,
  getSpeechRecognitionLang,
  isSpeechRecognitionSupported,
  mapSpeechRecognitionError,
} from '../lib/speechRecognition';
import {
  SUPPORTED_VOICE_LANGUAGES,
  type ChatMessage,
  type Conversation,
  type DocumentItem,
  type MemoryItem,
} from '../types/api';

const SAMPLE_CONVERSATION: Conversation = {
  id: 'conv-1',
  user_id: 'user-1',
  title: 'RAG & Memory Design Notes',
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:15:00.000Z',
};

const SAMPLE_MESSAGES: ChatMessage[] = [
  {
    id: 'msg-1',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'user',
    content: 'Summarize the architecture PDF.',
    status: 'completed',
    model: null,
    metadata: {},
    created_at: '2026-12-01T10:01:00.000Z',
    updated_at: '2026-12-01T10:01:00.000Z',
  },
  {
    id: 'msg-2',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'assistant',
    content: 'Here is the summary grounded in your document and web search.',
    status: 'completed',
    model: 'gemini-2.5-flash',
    metadata: {
      web_search: {
        status: 'grounded',
        sources: [
          { title: 'FastAPI Docs', uri: 'https://fastapi.tiangolo.com/', domain: 'fastapi.tiangolo.com' },
          { title: 'Unsafe [Link]', uri: 'javascript:alert(1)', domain: 'bad.local' },
        ],
      },
      document_citations: [
        {
          document_id: 'doc-1',
          document_name: 'architecture.pdf',
          page: 3,
          label: 'architecture.pdf, p. 3',
          similarity: 0.874,
        },
      ],
    },
    created_at: '2026-12-01T10:01:10.000Z',
    updated_at: '2026-12-01T10:01:10.000Z',
  },
];

const SAMPLE_MEMORIES: MemoryItem[] = [
  {
    id: 'mem-1',
    user_id: 'user-1',
    content: 'Prefers concise TypeScript examples.',
    category: 'preference',
    created_at: '2026-12-01T09:00:00.000Z',
    updated_at: '2026-12-01T09:30:00.000Z',
  },
];

const SAMPLE_DOCUMENTS: DocumentItem[] = [
  {
    id: 'doc-1',
    user_id: 'user-1',
    name: 'architecture.pdf',
    mime_type: 'application/pdf',
    size_bytes: 204800,
    storage_path: 'user-1/architecture.pdf',
    status: 'ready',
    page_count: 12,
    chunk_count: 28,
    created_at: '2026-12-01T08:00:00.000Z',
    updated_at: '2026-12-01T08:05:00.000Z',
  },
  {
    id: 'doc-2',
    user_id: 'user-1',
    name: 'broken.txt',
    mime_type: 'text/plain',
    size_bytes: 512,
    storage_path: 'user-1/broken.txt',
    status: 'error',
    error_message: 'Embedding quota exceeded.',
    created_at: '2026-12-01T08:10:00.000Z',
    updated_at: '2026-12-01T08:10:00.000Z',
  },
];

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(data), {
    status,
    headers: status === 204 ? {} : { 'Content-Type': 'application/json' },
  });
}

describe('exportMarkdown', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats conversation title, timestamps, role headers, content, web citations, and document citations', () => {
    const exportedAt = new Date('2026-12-28T10:00:00.000Z');
    const md = formatConversationMarkdown(SAMPLE_CONVERSATION, SAMPLE_MESSAGES, exportedAt);

    expect(md).toContain('# RAG & Memory Design Notes');
    expect(md).toContain('**Created:** 2026-12-01T10:00:00.000Z');
    expect(md).toContain('**Updated:** 2026-12-01T10:15:00.000Z');
    expect(md).toContain('**Exported:** 2026-12-28T10:00:00.000Z');
    expect(md).toContain('## You');
    expect(md).toContain('## Assistant');
    expect(md).toContain('gemini-2.5-flash');
    expect(md).toContain('Summarize the architecture PDF.');
    expect(md).toContain('**Web Sources:**');
    expect(md).toContain('[FastAPI Docs](https://fastapi.tiangolo.com/) (fastapi.tiangolo.com)');
    expect(md).not.toContain('javascript:alert(1)');
    expect(md).toContain('**Document Citations:**');
    expect(md).toContain('architecture.pdf, p. 3 (page 3, 87% match)');
  });

  it('sanitizes export filenames and falls back safely', () => {
    expect(buildExportFilename('RAG & Memory: Q/A!')).toBe('rag-memory-q-a.md');
    expect(buildExportFilename('   !!!   ')).toBe('conversation.md');
  });

  it('triggers safe Blob download and revokes object URL', () => {
    const createObjectURL = vi.fn(() => 'blob:mock-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const md = downloadConversationMarkdown(SAMPLE_CONVERSATION, SAMPLE_MESSAGES);
    expect(md).toContain('# RAG & Memory Design Notes');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blobArg = (createObjectURL.mock.calls as unknown[][])[0][0] as Blob;
    expect(blobArg).toBeInstanceOf(Blob);
    expect(blobArg.type).toContain('text/markdown');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });
});

describe('speechRecognition', () => {
  const originalSpeech = (window as unknown as Record<string, unknown>).SpeechRecognition;
  const originalWebkit = (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

  afterEach(() => {
    (window as unknown as Record<string, unknown>).SpeechRecognition = originalSpeech;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = originalWebkit;
    vi.restoreAllMocks();
  });

  it('maps all 15 supported voice languages to BCP-47 tags', () => {
    expect(SUPPORTED_VOICE_LANGUAGES).toHaveLength(15);
    for (const lang of SUPPORTED_VOICE_LANGUAGES) {
      expect(VOICE_LANGUAGE_BCP47[lang]).toMatch(/^[a-z]{2}-[A-Z]{2}$/);
    }
    expect(getSpeechRecognitionLang('tamil')).toBe('ta-IN');
    expect(getSpeechRecognitionLang('hindi')).toBe('hi-IN');
    expect(getSpeechRecognitionLang('urdu')).toBe('ur-IN');
  });

  it('handles unsupported browser fallback gracefully', () => {
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    expect(isSpeechRecognitionSupported()).toBe(false);

    const onError = vi.fn();
    const controller = createSpeechRecognizer({ language: 'tamil', onError });
    expect(controller.start()).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/not supported/i), 'not-supported');
    controller.stop();
    controller.cleanup();
  });

  it('maps permission-denied, no-speech, and network errors to clear messages', () => {
    expect(mapSpeechRecognitionError('not-allowed')).toMatch(/permission was denied/i);
    expect(mapSpeechRecognitionError('service-not-allowed')).toMatch(/permission was denied/i);
    expect(mapSpeechRecognitionError('no-speech')).toMatch(/no speech/i);
    expect(mapSpeechRecognitionError('network')).toMatch(/network error/i);
    expect(mapSpeechRecognitionError('audio-capture')).toMatch(/microphone/i);
  });

  it('emits interim/final transcripts and cleans up using webkitSpeechRecognition', () => {
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    interface MockInstance {
      lang: string;
      onstart: (() => void) | null;
      onend: (() => void) | null;
      onerror: ((ev: { error: string }) => void) | null;
      onresult:
        | ((ev: {
            resultIndex: number;
            results: Array<{
              isFinal: boolean;
              length: number;
              0: { transcript: string; confidence: number };
            }>;
          }) => void)
        | null;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
    }
    const holder: { instance: MockInstance | null } = { instance: null };

    class MockSpeechRecognition implements MockInstance {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      onresult: MockInstance['onresult'] = null;
      start = vi.fn(() => {
        this.onstart?.();
      });
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();

      constructor() {
        holder.instance = this;
      }
    }

    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSpeechRecognition;
    expect(isSpeechRecognitionSupported()).toBe(true);

    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onError = vi.fn();

    const controller = createSpeechRecognizer({
      language: 'malayalam',
      interimResults: true,
      onInterim,
      onFinal,
      onStart,
      onEnd,
      onError,
    });

    expect(controller.start()).toBe(true);
    expect(holder.instance).not.toBeNull();
    expect(holder.instance?.lang).toBe('ml-IN');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(controller.isListening()).toBe(true);

    holder.instance?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, length: 1, 0: { transcript: 'namask', confidence: 0.5 } }],
    });
    expect(onInterim).toHaveBeenCalledWith('namask');

    holder.instance?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, length: 1, 0: { transcript: 'namaskaram', confidence: 0.96 } }],
    });
    expect(onFinal).toHaveBeenCalledWith('namaskaram');

    holder.instance?.onerror?.({ error: 'no-speech' });
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/no speech/i), 'no-speech');

    controller.stop();
    expect(onEnd).toHaveBeenCalledTimes(1);
    controller.cleanup();
    expect(controller.isListening()).toBe(false);
  });
});

describe('MemoriesModal', () => {
  it('renders loading, error with retry, and empty states', () => {
    const onRetryLoad = vi.fn();
    const baseProps = {
      isOpen: true,
      onClose: vi.fn(),
      memories: [] as MemoryItem[],
      memoryEnabled: true,
      onAddMemory: vi.fn().mockResolvedValue(undefined),
      onUpdateMemory: vi.fn().mockResolvedValue(undefined),
      onDeleteMemory: vi.fn().mockResolvedValue(undefined),
    };

    const { rerender } = render(<MemoriesModal {...baseProps} loading={true} error={null} />);
    expect(screen.getByText(/loading memories/i)).toBeInTheDocument();

    rerender(
      <MemoriesModal {...baseProps} loading={false} error="Could not load memories." onRetryLoad={onRetryLoad} />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load memories.');
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetryLoad).toHaveBeenCalledTimes(1);

    rerender(<MemoriesModal {...baseProps} loading={false} error={null} />);
    expect(screen.getByText(/no saved memories yet/i)).toBeInTheDocument();
  });

  it('supports toggle, explicit add, inline edit, inline confirm delete, and Escape close', async () => {
    const onClose = vi.fn();
    const onToggleEnabled = vi.fn().mockResolvedValue(undefined);
    const onAddMemory = vi.fn().mockResolvedValue(undefined);
    const onUpdateMemory = vi.fn().mockResolvedValue(undefined);
    const onDeleteMemory = vi.fn().mockResolvedValue(undefined);

    render(
      <MemoriesModal
        isOpen={true}
        onClose={onClose}
        memories={SAMPLE_MEMORIES}
        loading={false}
        error={null}
        memoryEnabled={true}
        onToggleEnabled={onToggleEnabled}
        onAddMemory={onAddMemory}
        onUpdateMemory={onUpdateMemory}
        onDeleteMemory={onDeleteMemory}
      />
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/enable long-term memory/i));
    await waitFor(() => expect(onToggleEnabled).toHaveBeenCalledWith(false));

    fireEvent.change(screen.getByLabelText(/add a memory/i), {
      target: { value: 'Works with FastAPI and React.' },
    });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'project' } });
    fireEvent.click(screen.getByRole('button', { name: /add memory/i }));
    await waitFor(() =>
      expect(onAddMemory).toHaveBeenCalledWith('Works with FastAPI and React.', 'project')
    );

    fireEvent.click(screen.getByRole('button', { name: /edit memory/i }));
    fireEvent.change(screen.getByLabelText(/edit memory content/i), {
      target: { value: 'Prefers strict TypeScript examples.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(onUpdateMemory).toHaveBeenCalledWith(
        'mem-1',
        'Prefers strict TypeScript examples.',
        'preference'
      )
    );

    fireEvent.click(screen.getByRole('button', { name: /delete memory/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(onDeleteMemory).toHaveBeenCalledWith('mem-1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('DocumentsModal', () => {
  it('renders loading, error with retry, and empty states', () => {
    const onRetryLoad = vi.fn();
    const baseProps = {
      isOpen: true,
      onClose: vi.fn(),
      documents: [] as DocumentItem[],
      onUploadDocument: vi.fn().mockResolvedValue(undefined),
      onDeleteDocument: vi.fn().mockResolvedValue(undefined),
    };

    const { rerender } = render(<DocumentsModal {...baseProps} loading={true} error={null} />);
    expect(screen.getByText(/loading documents/i)).toBeInTheDocument();

    rerender(
      <DocumentsModal {...baseProps} loading={false} error="Failed to fetch documents." onRetryLoad={onRetryLoad} />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch documents.');
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetryLoad).toHaveBeenCalledTimes(1);

    rerender(<DocumentsModal {...baseProps} loading={false} error={null} />);
    expect(screen.getByText(/no documents uploaded/i)).toBeInTheDocument();
  });

  it('validates file type and size, uploads valid files, displays chunk count/status, and confirms delete', async () => {
    const onClose = vi.fn();
    const onUploadDocument = vi.fn().mockResolvedValue(undefined);
    const onDeleteDocument = vi.fn().mockResolvedValue(undefined);

    render(
      <DocumentsModal
        isOpen={true}
        onClose={onClose}
        documents={SAMPLE_DOCUMENTS}
        loading={false}
        error={null}
        maxFileSizeMb={1}
        onUploadDocument={onUploadDocument}
        onDeleteDocument={onDeleteDocument}
      />
    );

    expect(screen.getByText('architecture.pdf')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('28 chunks')).toBeInTheDocument();
    expect(screen.getByText('12 pages')).toBeInTheDocument();
    expect(screen.getByText('Embedding quota exceeded.')).toBeInTheDocument();

    const fileInput = screen.getByLabelText(/upload document file/i) as HTMLInputElement;

    const badFile = new File(['hello'], 'script.exe', { type: 'application/octet-stream' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/unsupported file type/i);
    expect(onUploadDocument).not.toHaveBeenCalled();

    const oversizedFile = new File([new Uint8Array(1024 * 1024 + 5)], 'big.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, { target: { files: [oversizedFile] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/maximum allowed size of 1 mb/i);
    expect(onUploadDocument).not.toHaveBeenCalled();

    const validFile = new File(['# Notes'], 'notes.md', { type: 'text/markdown' });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    await waitFor(() => expect(onUploadDocument).toHaveBeenCalledWith(validFile));

    fireEvent.click(screen.getByRole('button', { name: /delete document: architecture\.pdf/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(onDeleteDocument).toHaveBeenCalledWith('doc-1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('api.ts new helpers', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('listConversations supports backward-compatible calls and pagination options', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse([SAMPLE_CONVERSATION]));
    await listConversations('tok-1', 'rag');
    expect(fetchMock.mock.calls[0][0]).toContain('/api/conversations?q=rag');

    fetchMock.mockResolvedValueOnce(createJsonResponse([SAMPLE_CONVERSATION]));
    await listConversations('tok-1', undefined, undefined, { limit: 20, offset: 40 });
    expect(fetchMock.mock.calls[1][0]).toContain('/api/conversations?limit=20&offset=40');
  });

  it('memory helpers call /api/memories endpoints with auth header', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse(SAMPLE_MEMORIES));
    const list = await listMemories('tok-1', { category: 'preference', limit: 10, offset: 0 });
    expect(list).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/memories?category=preference&limit=10&offset=0');

    fetchMock.mockResolvedValueOnce(createJsonResponse(SAMPLE_MEMORIES[0], 201));
    await createMemory('tok-1', { content: 'New fact', category: 'fact' });
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');

    fetchMock.mockResolvedValueOnce(createJsonResponse(SAMPLE_MEMORIES[0]));
    await updateMemory('tok-1', 'mem-1', { content: 'Updated fact' });
    expect(fetchMock.mock.calls[2][0]).toContain('/api/memories/mem-1');
    expect(fetchMock.mock.calls[2][1]?.method).toBe('PATCH');

    fetchMock.mockResolvedValueOnce(createJsonResponse(null, 204));
    await deleteMemory('tok-1', 'mem-1');
    expect(fetchMock.mock.calls[3][1]?.method).toBe('DELETE');
  });

  it('document helpers call /api/documents endpoints cleanly', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse(SAMPLE_DOCUMENTS));
    const docs = await listDocuments('tok-1', { limit: 25, offset: 0 });
    expect(docs).toHaveLength(2);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/documents?limit=25&offset=0');

    const file = new File(['hello'], 'guide.txt', { type: 'text/plain' });
    fetchMock.mockResolvedValueOnce(createJsonResponse(SAMPLE_DOCUMENTS[0], 201));
    await uploadDocument('tok-1', file);
    expect(fetchMock.mock.calls[1][0]).toContain('/api/documents');
    expect(fetchMock.mock.calls[1][1]?.body).toBeInstanceOf(FormData);

    fetchMock.mockResolvedValueOnce(createJsonResponse({ matches: [], citations: [] }));
    await searchDocuments('tok-1', { query: 'architecture', top_k: 5 });
    expect(fetchMock.mock.calls[2][0]).toContain('/api/documents/search');

    fetchMock.mockResolvedValueOnce(createJsonResponse(null, 204));
    await deleteDocument('tok-1', 'doc-1');
    expect(fetchMock.mock.calls[3][0]).toContain('/api/documents/doc-1');
    expect(fetchMock.mock.calls[3][1]?.method).toBe('DELETE');
  });

  it('feedback and account helpers call expected endpoints', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse({ id: 'fb-1', message_id: 'msg-2', user_id: 'user-1', rating: 1 })
    );
    await submitFeedback('tok-1', { message_id: 'msg-2', rating: 1, comment: 'Helpful' });
    expect(fetchMock.mock.calls[0][0]).toContain('/api/feedback');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');

    fetchMock.mockResolvedValueOnce(createJsonResponse([]));
    await listFeedback('tok-1', { message_id: 'msg-2', limit: 20 });
    expect(fetchMock.mock.calls[1][0]).toContain('/api/feedback?message_id=msg-2&limit=20');

    fetchMock.mockResolvedValueOnce(
      new Response('# Export', { status: 200, headers: { 'Content-Type': 'text/markdown' } })
    );
    const blob = await exportAccountData('tok-1', 'markdown');
    expect(Object.prototype.toString.call(blob)).toBe('[object Blob]');
    expect(blob.size).toBe(8);
    expect(blob.type).toContain('text/markdown');
    expect(fetchMock.mock.calls[2][0]).toContain('/api/account/export?format=markdown');

    fetchMock.mockResolvedValueOnce(
      createJsonResponse({
        status: 'data_deleted',
        user_id: 'user-1',
        deleted_counts: { messages: 2 },
        auth_user_deleted: false,
        message: 'Deleted.',
      })
    );
    const delRes = await deleteAccountData('tok-1');
    expect(delRes.status).toBe('data_deleted');
    expect(fetchMock.mock.calls[3][1]?.method).toBe('DELETE');
  });

  it('editChatMessageStream parses SSE events from POST /api/chat/edit', async () => {
    const sseBody = [
      `event: meta\ndata: ${JSON.stringify({
        conversation: SAMPLE_CONVERSATION,
        user_message: SAMPLE_MESSAGES[0],
        assistant_message: SAMPLE_MESSAGES[1],
      })}\n\n`,
      `event: document_citations\ndata: ${JSON.stringify({
        message_id: 'msg-2',
        citations: [
          {
            document_id: 'doc-1',
            document_name: 'architecture.pdf',
            page: 3,
            label: 'architecture.pdf, p. 3',
            similarity: 0.87,
          },
        ],
      })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ message_id: 'msg-2', text: 'Updated ' })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ message: SAMPLE_MESSAGES[1], status: 'completed' })}\n\n`,
    ].join('');

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sseBody));
        controller.close();
      },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    );

    const onMeta = vi.fn();
    const onDocumentCitations = vi.fn();
    const onDelta = vi.fn();
    const onDone = vi.fn();

    await editChatMessageStream(
      'tok-1',
      { conversation_id: 'conv-1', message_id: 'msg-1', content: 'Edited prompt' },
      {
        onMeta,
        onRetry: vi.fn(),
        onDocumentCitations,
        onDelta,
        onDone,
        onError: vi.fn(),
      },
      new AbortController().signal
    );

    expect(fetchMock.mock.calls[0][0]).toContain('/api/chat/edit');
    expect(onMeta).toHaveBeenCalledTimes(1);
    expect(onDocumentCitations).toHaveBeenCalledWith(
      expect.objectContaining({
        message_id: 'msg-2',
        citations: expect.arrayContaining([
          expect.objectContaining({ document_id: 'doc-1', page: 3 }),
        ]),
      })
    );
    expect(onDelta).toHaveBeenCalledWith({ message_id: 'msg-2', text: 'Updated ' });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
