import type {
  ChatStreamRequest,
  Conversation,
  ConversationDetail,
  ImageAspectRatio,
  ImageEditResponse,
  ImageHistoryResponse,
  ImageRecord,
  PublicConfig,
  StreamCallbacks,
  UpdateSettingsPayload,
  UserSettings,
  VoiceCatalogResponse,
  VoiceLanguagePreference,
  VoicePreviewPayload,
  VoiceSynthesizePayload,
  VoiceTranscribeResponse,
} from '../types/api';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || 'http://localhost:8000').replace(
  /\/+$/,
  ''
);

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const data = await res.json();
    if (data?.error?.message) {
      return new ApiError(res.status, data.error.code || `http_${res.status}`, data.error.message);
    }
    if (typeof data?.detail === 'string') {
      return new ApiError(res.status, `http_${res.status}`, data.detail);
    }
    if (Array.isArray(data?.detail) && data.detail.length > 0) {
      const firstMsg = data.detail
        .map((item: unknown) =>
          item && typeof item === 'object' && 'msg' in item ? String((item as { msg?: unknown }).msg || '') : ''
        )
        .filter(Boolean)
        .join('; ');
      if (firstMsg) {
        return new ApiError(res.status, `http_${res.status}`, firstMsg);
      }
    }
  } catch {
    // ignore json parse errors
  }
  return new ApiError(res.status, `http_${res.status}`, `Request failed with status ${res.status}`);
}

const IS_REMOTE_HTTPS_BACKEND = API_BASE.startsWith('https://');
const TRANSIENT_WAKE_STATUSES = new Set([502, 503, 504]);

export function formatNetworkError(err: unknown, fallback = 'Request failed.'): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    const lower = trimmed.toLowerCase();
    if (
      err instanceof TypeError ||
      lower === 'network error' ||
      lower === 'failed to fetch' ||
      lower === 'load failed' ||
      lower.includes('networkerror') ||
      lower.includes('err_incomplete_chunked_encoding') ||
      lower.includes('err_http2_protocol_error')
    ) {
      return 'Connection interrupted before the server finished responding. Please check your connection or retry.';
    }
    if (trimmed) {
      return trimmed;
    }
  }
  return fallback;
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const { token, headers: extraHeaders, ...rest } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const method = (rest.method || 'GET').toUpperCase();
  const maxAttempts = IS_REMOTE_HTTPS_BACKEND && method === 'GET' ? 3 : 1;

  let res!: Response;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      res = await fetch(`${API_BASE}${path}`, { ...rest, headers });
      if (attempt < maxAttempts && TRANSIENT_WAKE_STATUSES.has(res.status)) {
        await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
        continue;
      }
      break;
    } catch (err) {
      if (attempt >= maxAttempts || rest.signal?.aborted) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200 * attempt));
    }
  }

  if (!res.ok) {
    throw await parseError(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export async function fetchPublicConfig(): Promise<PublicConfig> {
  return requestJson<PublicConfig>('/api/config');
}

export async function fetchSettings(token: string): Promise<UserSettings> {
  return requestJson<UserSettings>('/api/settings', { token });
}

export async function updateSettings(
  token: string,
  payload: UpdateSettingsPayload
): Promise<UserSettings> {
  return requestJson<UserSettings>('/api/settings', {
    method: 'PATCH',
    token,
    body: JSON.stringify(payload),
  });
}

export async function listConversations(token: string, query?: string): Promise<Conversation[]> {
  const qs = query && query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  return requestJson<Conversation[]>(`/api/conversations${qs}`, { token });
}

export async function createConversation(token: string, title = 'New Chat'): Promise<Conversation> {
  return requestJson<Conversation>('/api/conversations', {
    method: 'POST',
    token,
    body: JSON.stringify({ title }),
  });
}

export async function getConversationDetail(
  token: string,
  conversationId: string
): Promise<ConversationDetail> {
  return requestJson<ConversationDetail>(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    token,
  });
}

export async function renameConversation(
  token: string,
  conversationId: string,
  title: string
): Promise<Conversation> {
  return requestJson<Conversation>(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ title }),
  });
}

export async function deleteConversation(token: string, conversationId: string): Promise<void> {
  return requestJson<void>(`/api/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    token,
  });
}

export async function stopChatStream(
  token: string,
  conversationId: string,
  messageId: string
): Promise<{ message_id: string; status: string; content: string }> {
  return requestJson('/api/chat/stop', {
    method: 'POST',
    token,
    body: JSON.stringify({ conversation_id: conversationId, message_id: messageId }),
  });
}

export async function streamChat(
  token: string,
  payload: ChatStreamRequest,
  callbacks: StreamCallbacks,
  signal: AbortSignal
): Promise<void> {
  let res!: Response;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      res = await fetch(`${API_BASE}/api/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal,
      });
      if (attempt < 2 && TRANSIENT_WAKE_STATUSES.has(res.status) && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 900));
        continue;
      }
      break;
    } catch (err) {
      if (attempt >= 2 || signal.aborted || !(err instanceof TypeError)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  if (!res.body) {
    throw new ApiError(500, 'stream_unavailable', 'Streaming response body was unavailable.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let sawAnyEvent = false;
  let sawTerminalEvent = false;

  const dispatchEvent = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    sawAnyEvent = true;
    const rawData = dataLines.join('\n');
    const parsed = JSON.parse(rawData);

    if (eventName === 'meta') callbacks.onMeta(parsed);
    else if (eventName === 'retry') callbacks.onRetry(parsed);
    else if (eventName === 'search_status') callbacks.onSearchStatus?.(parsed);
    else if (eventName === 'image_status') callbacks.onImageStatus?.(parsed);
    else if (eventName === 'delta') callbacks.onDelta(parsed);
    else if (eventName === 'done') {
      sawTerminalEvent = true;
      callbacks.onDone(parsed);
    } else if (eventName === 'error') {
      sawTerminalEvent = true;
      callbacks.onError(parsed);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      if (buffer.trim()) {
        dispatchEvent(buffer);
      }
      if (sawAnyEvent && !sawTerminalEvent && !signal.aborted) {
        throw new ApiError(
          502,
          'stream_interrupted',
          'Response stream was interrupted before completion. Click Retry to continue.'
        );
      }
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || '';
    for (const part of parts) {
      dispatchEvent(part);
    }
  }
}

export async function generateImage(
  token: string,
  payload: {
    prompt: string;
    aspect_ratio: ImageAspectRatio;
    conversation_id?: string | null;
    model?: string;
    save_to_chat?: boolean;
    create_user_message?: boolean;
    replace_message_id?: string | null;
  }
): Promise<ImageRecord> {
  return requestJson<ImageRecord>('/api/images/generate', {
    method: 'POST',
    token,
    body: JSON.stringify(payload),
  });
}

export async function editImage(
  token: string,
  payload: {
    prompt: string;
    aspect_ratio: ImageAspectRatio;
    conversation_id?: string | null;
    source_image_id?: string | null;
    model?: string;
    file?: File | null;
  }
): Promise<ImageEditResponse> {
  const form = new FormData();
  form.append('prompt', payload.prompt);
  form.append('aspect_ratio', payload.aspect_ratio);
  if (payload.conversation_id) form.append('conversation_id', payload.conversation_id);
  if (payload.source_image_id) form.append('source_image_id', payload.source_image_id);
  if (payload.model) form.append('model', payload.model);
  if (payload.file) form.append('file', payload.file);

  const res = await fetch(`${API_BASE}/api/images/edit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  return (await res.json()) as ImageEditResponse;
}

export async function listImageHistory(
  token: string,
  options?: { conversation_id?: string | null; limit?: number }
): Promise<ImageRecord[]> {
  const params = new URLSearchParams();
  if (options?.conversation_id) params.set('conversation_id', options.conversation_id);
  if (options?.limit) params.set('limit', String(options.limit));
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await requestJson<ImageHistoryResponse>(`/api/images/history${qs}`, { token });
  return data.images || [];
}

export async function getImageById(token: string, imageId: string): Promise<ImageRecord> {
  return requestJson<ImageRecord>(`/api/images/${encodeURIComponent(imageId)}`, { token });
}

export async function downloadProtectedImage(token: string, image: ImageRecord): Promise<void> {
  const res = await fetch(`${API_BASE}/api/images/${encodeURIComponent(image.id)}/download`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  const blob = await res.blob();
  const ext = image.mime_type === 'image/jpeg' ? 'jpg' : image.mime_type === 'image/webp' ? 'webp' : 'png';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `z-image-${image.id.slice(0, 8)}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function fetchVoiceCatalog(
  token: string,
  signal?: AbortSignal
): Promise<VoiceCatalogResponse> {
  return requestJson<VoiceCatalogResponse>('/api/voice/voices', { token, signal });
}

export async function transcribeVoice(
  token: string,
  audioBlob: Blob,
  options?: {
    filename?: string;
    language_code?: string;
    model_id?: string;
    auto_detect?: boolean;
    voice_language?: VoiceLanguagePreference;
    signal?: AbortSignal;
  }
): Promise<VoiceTranscribeResponse> {
  const form = new FormData();
  const filename = options?.filename || 'voice-recording.webm';
  form.append('file', audioBlob, filename);
  if (options?.language_code) {
    form.append('language_code', options.language_code);
  }
  if (options?.model_id) {
    form.append('model_id', options.model_id);
  }
  if (typeof options?.auto_detect === 'boolean') {
    form.append('auto_detect', String(options.auto_detect));
  }
  if (options?.voice_language) {
    form.append('voice_language', options.voice_language);
  }

  const res = await fetch(`${API_BASE}/api/voice/transcribe`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
    signal: options?.signal,
  });

  if (!res.ok) {
    throw await parseError(res);
  }

  return (await res.json()) as VoiceTranscribeResponse;
}

export async function synthesizeVoiceStream(
  token: string,
  payload: VoiceSynthesizePayload,
  signal?: AbortSignal
): Promise<Response> {
  const res = await fetch(`${API_BASE}/api/voice/synthesize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw await parseError(res);
  }

  return res;
}

export async function synthesizeVoice(
  token: string,
  payload: VoiceSynthesizePayload,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await synthesizeVoiceStream(token, payload, signal);
  return await res.blob();
}

export async function previewVoice(
  token: string,
  payload: VoicePreviewPayload,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await fetch(`${API_BASE}/api/voice/preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw await parseError(res);
  }

  return await res.blob();
}
