import { env } from '@/config/env';
import {
  ApiError,
  type ApiErrorPayload,
  type AuthUser,
  type ChatStopResponse,
  type ChatStreamPayload,
  type Conversation,
  type ConversationDetail,
  type HealthResponse,
  type ImageEditPayload,
  type ImageEditResponse,
  type ImageGeneratePayload,
  type ImageHistoryResponse,
  type ImageRecord,
  type NativeUploadFile,
  type PublicConfig,
  type StreamCallbacks,
  type UpdateSettingsPayload,
  type UserSettings,
  type VoiceSynthesizePayload,
  type VoiceTranscribeResponse,
} from '@/types/api';

export { ApiError };

function createAbortError(message = 'Request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function buildApiErrorFromBody(
  status: number,
  rawText: string,
  retryAfterHeader?: string | null
): ApiError {
  if (rawText) {
    try {
      const data = JSON.parse(rawText) as ApiErrorPayload;
      if (data?.error?.message) {
        const details = { ...(data.error.details ?? {}) };
        if (
          status === 429 &&
          details.retry_after_seconds === undefined &&
          retryAfterHeader
        ) {
          const parsedRetry = Number(retryAfterHeader);
          if (Number.isFinite(parsedRetry)) {
            details.retry_after_seconds = parsedRetry;
          }
        }
        return new ApiError(
          status,
          data.error.code || `http_${status}`,
          data.error.message,
          Object.keys(details).length > 0 ? details : undefined
        );
      }
      if (typeof data?.detail === 'string' && data.detail.trim()) {
        return new ApiError(status, `http_${status}`, data.detail);
      }
    } catch {
      // Ignore invalid JSON error payloads and fall back to status message.
    }
  }

  return new ApiError(
    status,
    `http_${status}`,
    `Request failed with status ${status}`
  );
}

async function parseFetchError(res: Response): Promise<ApiError> {
  const rawText = await res.text().catch(() => '');
  return buildApiErrorFromBody(res.status, rawText, res.headers.get('Retry-After'));
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const { token, headers: extraHeaders, body, ...rest } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(extraHeaders as Record<string, string> | undefined),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${env.apiBaseUrl}${path}`, {
    ...rest,
    body,
    headers,
  });

  if (!res.ok) {
    throw await parseFetchError(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health', { signal });
}

export async function fetchPublicConfig(signal?: AbortSignal): Promise<PublicConfig> {
  return requestJson<PublicConfig>('/api/config', { signal });
}

export async function fetchAuthMe(token: string, signal?: AbortSignal): Promise<AuthUser> {
  return requestJson<AuthUser>('/api/auth/me', { token, signal });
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

export async function listConversations(
  token: string,
  options?: string | { query?: string; limit?: number; offset?: number }
): Promise<Conversation[]> {
  const normalized = typeof options === 'string' ? { query: options } : options ?? {};
  const params = new URLSearchParams();
  if (normalized.query && normalized.query.trim()) {
    params.set('q', normalized.query.trim());
  }
  if (typeof normalized.limit === 'number') {
    params.set('limit', String(normalized.limit));
  }
  if (typeof normalized.offset === 'number') {
    params.set('offset', String(normalized.offset));
  }
  const qs = params.toString() ? `?${params.toString()}` : '';
  return requestJson<Conversation[]>(`/api/conversations${qs}`, { token });
}

export async function createConversation(
  token: string,
  title = 'New Chat'
): Promise<Conversation> {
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
  return requestJson<ConversationDetail>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { token }
  );
}

export async function renameConversation(
  token: string,
  conversationId: string,
  title: string
): Promise<Conversation> {
  return requestJson<Conversation>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'PATCH',
      token,
      body: JSON.stringify({ title }),
    }
  );
}

export async function deleteConversation(
  token: string,
  conversationId: string
): Promise<void> {
  return requestJson<void>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'DELETE',
      token,
    }
  );
}

export async function stopChatStream(
  token: string,
  conversationId: string,
  messageId: string
): Promise<ChatStopResponse> {
  return requestJson<ChatStopResponse>('/api/chat/stop', {
    method: 'POST',
    token,
    body: JSON.stringify({ conversation_id: conversationId, message_id: messageId }),
  });
}

function dispatchSseBlock(block: string, callbacks: StreamCallbacks): void {
  const trimmed = block.trim();
  if (!trimmed) {
    return;
  }

  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of trimmed.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }

  if (dataLines.length === 0) {
    return;
  }

  const rawData = dataLines.join('\n');
  const parsed = JSON.parse(rawData);

  if (eventName === 'meta') callbacks.onMeta(parsed);
  else if (eventName === 'retry') callbacks.onRetry(parsed);
  else if (eventName === 'search_status') callbacks.onSearchStatus?.(parsed);
  else if (eventName === 'image_status') callbacks.onImageStatus?.(parsed);
  else if (eventName === 'delta') callbacks.onDelta(parsed);
  else if (eventName === 'done') callbacks.onDone(parsed);
  else if (eventName === 'error') callbacks.onError(parsed);
}

/**
 * Streams chat events over Server-Sent Events using XMLHttpRequest incremental progress
 * so Hermes / Android React Native does not rely on fetch `response.body.getReader()`.
 */
export function streamChat(
  token: string,
  payload: ChatStreamPayload,
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError('Chat stream aborted before start.'));
  }

  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    let lastProcessedLength = 0;
    let buffer = '';

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbortSignal);
      }
      xhr.onprogress = null;
      xhr.onload = null;
      xhr.onerror = null;
      xhr.onabort = null;
    };

    const settleResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbortSignal = () => {
      try {
        xhr.abort();
      } finally {
        settleReject(createAbortError('Chat stream aborted.'));
      }
    };

    const consumeIncrementalText = (flushTrailing: boolean) => {
      const responseText = xhr.responseText ?? '';
      if (responseText.length > lastProcessedLength) {
        buffer += responseText.slice(lastProcessedLength);
        lastProcessedLength = responseText.length;

        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          dispatchSseBlock(part, callbacks);
        }
      }

      if (flushTrailing && buffer.trim()) {
        const trailing = buffer;
        buffer = '';
        dispatchSseBlock(trailing, callbacks);
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open('POST', `${env.apiBaseUrl}/api/chat/stream`, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Accept', 'text/event-stream');
    xhr.setRequestHeader('Cache-Control', 'no-cache');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.onprogress = () => {
      if (settled || xhr.status >= 400 || xhr.status === 0) {
        return;
      }
      try {
        consumeIncrementalText(false);
      } catch (err) {
        try {
          xhr.abort();
        } catch {
          // ignore abort failure after parse error
        }
        settleReject(err instanceof Error ? err : new Error('Failed to parse SSE stream.'));
      }
    };

    xhr.onload = () => {
      if (settled) return;
      if (xhr.status >= 400) {
        const retryAfter = xhr.getResponseHeader('Retry-After');
        settleReject(
          buildApiErrorFromBody(xhr.status, xhr.responseText ?? '', retryAfter)
        );
        return;
      }

      try {
        consumeIncrementalText(true);
        settleResolve();
      } catch (err) {
        settleReject(err instanceof Error ? err : new Error('Failed to finalize SSE stream.'));
      }
    };

    xhr.onerror = () => {
      settleReject(
        new ApiError(0, 'network_error', 'Network error while streaming chat response.')
      );
    };

    xhr.onabort = () => {
      settleReject(createAbortError('Chat stream aborted.'));
    };

    xhr.send(JSON.stringify(payload));
  });
}

export async function generateImage(
  token: string,
  payload: ImageGeneratePayload
): Promise<ImageRecord> {
  return requestJson<ImageRecord>('/api/images/generate', {
    method: 'POST',
    token,
    body: JSON.stringify(payload),
  });
}

export async function editImage(
  token: string,
  payload: ImageEditPayload
): Promise<ImageEditResponse> {
  const form = new FormData();
  form.append('prompt', payload.prompt);
  form.append('aspect_ratio', payload.aspect_ratio ?? '1:1');
  if (payload.conversation_id) form.append('conversation_id', payload.conversation_id);
  if (payload.source_image_id) form.append('source_image_id', payload.source_image_id);
  if (payload.model) form.append('model', payload.model);
  if (payload.file) {
    form.append('file', {
      uri: payload.file.uri,
      name: payload.file.name,
      type: payload.file.type,
    } as unknown as Blob);
  }

  const res = await fetch(`${env.apiBaseUrl}/api/images/edit`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });

  if (!res.ok) {
    throw await parseFetchError(res);
  }

  return (await res.json()) as ImageEditResponse;
}

export async function listImageHistory(
  token: string,
  options?: { conversation_id?: string | null; limit?: number }
): Promise<ImageRecord[]> {
  const params = new URLSearchParams();
  if (options?.conversation_id) params.set('conversation_id', options.conversation_id);
  if (typeof options?.limit === 'number') params.set('limit', String(options.limit));
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await requestJson<ImageHistoryResponse>(`/api/images/history${qs}`, { token });
  return data.images || [];
}

export async function getImageById(
  token: string,
  imageId: string
): Promise<ImageRecord> {
  return requestJson<ImageRecord>(`/api/images/${encodeURIComponent(imageId)}`, { token });
}

export function getImageDownloadRequest(
  token: string,
  imageId: string
): { url: string; headers: Record<string, string> } {
  return {
    url: `${env.apiBaseUrl}/api/images/${encodeURIComponent(imageId)}/download`,
    headers: {
      Authorization: `Bearer ${token}`,
    },
  };
}

export async function transcribeVoice(
  token: string,
  file: NativeUploadFile,
  options?: {
    language_code?: string;
    model_id?: string;
    signal?: AbortSignal;
  }
): Promise<VoiceTranscribeResponse> {
  const form = new FormData();
  form.append('file', {
    uri: file.uri,
    name: file.name,
    type: file.type,
  } as unknown as Blob);

  if (options?.language_code) {
    form.append('language_code', options.language_code);
  }
  if (options?.model_id) {
    form.append('model_id', options.model_id);
  }

  const res = await fetch(`${env.apiBaseUrl}/api/voice/transcribe`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: form,
    signal: options?.signal,
  });

  if (!res.ok) {
    throw await parseFetchError(res);
  }

  return (await res.json()) as VoiceTranscribeResponse;
}

export function getVoiceSynthesizeUrl(): string {
  return `${env.apiBaseUrl}/api/voice/synthesize`;
}

export function getVoiceSynthesizeRequest(
  token: string,
  payload: VoiceSynthesizePayload
): {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
} {
  return {
    url: getVoiceSynthesizeUrl(),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  };
}

export async function synthesizeVoiceAudio(
  token: string,
  payload: VoiceSynthesizePayload,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const req = getVoiceSynthesizeRequest(token, payload);
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    signal,
  });

  if (!res.ok) {
    throw await parseFetchError(res);
  }

  return await res.arrayBuffer();
}
