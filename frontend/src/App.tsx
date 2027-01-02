import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  AlertCircle,
  Image as ImageIcon,
  Loader2,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  SquarePen,
  X,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/BrandMark';
import { Composer } from './components/Composer';
import { SnowfallEffect, isWinterSeason } from './components/effects/SnowfallEffect';
import { ChampagneRippleEffect } from './components/effects/ChampagneRippleEffect';
import { CustomCursor } from './components/effects/CustomCursor';
import { MessageList } from './components/MessageList';
import { Sidebar } from './components/Sidebar';

const ImageStudio = lazy(() =>
  import('./components/ImageStudio').then((m) => ({ default: m.ImageStudio }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const MemoriesModal = lazy(() =>
  import('./components/MemoriesModal').then((m) => ({ default: m.MemoriesModal }))
);
const DocumentsModal = lazy(() =>
  import('./components/DocumentsModal').then((m) => ({ default: m.DocumentsModal }))
);
import { hasSavedThemePreference, useTheme } from './hooks/useTheme';
import {
  ApiError,
  createMemory,
  deleteAccountData,
  deleteConversation,
  deleteDocument,
  deleteMemory,
  downloadProtectedImage,
  editChatMessageStream,
  exportAccountData,
  fetchPublicConfig,
  fetchSettings,
  fetchVoiceCatalog,
  formatNetworkError,
  generateImage,
  getConversationDetail,
  listConversations,
  listDocuments,
  listFeedback,
  listMemories,
  previewVoice,
  renameConversation,
  stopChatStream,
  streamChat,
  submitFeedback,
  synthesizeVoice,
  synthesizeVoiceStream,
  transcribeVoice,
  updateMemory,
  updateSettings,
  uploadDocument,
} from './lib/api';
import { downloadConversationMarkdown } from './lib/exportMarkdown';
import { detectImageGenerationIntent } from './lib/imageIntent';
import { supabase } from './lib/supabase';
import type {
  AccountExportFormat,
  ChatMessage,
  Conversation,
  DocumentItem,
  FeatureFlags,
  FeedbackRating,
  ImageRecord,
  MemoryItem,
  PublicConfig,
  ThemeMode,
  UpdateSettingsPayload,
  UserSettings,
  VoiceLanguagePreference,
  VoiceOption,
  VoicePlaybackState,
  VoicePreviewPayload,
  VoicePreviewStatus,
  VoiceSynthesizePayload,
  VoiceTranscribeResponse,
} from './types/api';

const MAX_VOICE_CACHE_ENTRIES = 25;
const CONVERSATIONS_PAGE_SIZE = 50;
const WINTER_SNOWFALL_STORAGE_KEY = 'zchatbot-winter-snowfall';
const CUSTOM_CURSOR_STORAGE_KEY = 'zchatbot-custom-cursor';

function readCustomCursorPreference(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const stored = window.localStorage.getItem(CUSTOM_CURSOR_STORAGE_KEY);
    if (stored === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function readWinterSnowfallPreference(): boolean {
  const seasonalDefault = isWinterSeason();
  if (typeof window === 'undefined') return seasonalDefault;
  try {
    const stored = window.localStorage.getItem(WINTER_SNOWFALL_STORAGE_KEY);
    if (stored === 'true') return true;
    if (stored === 'false') return false;
    return seasonalDefault;
  } catch {
    return seasonalDefault;
  }
}

function resolveTtsLanguageCode(pref?: VoiceLanguagePreference | null): string | undefined {
  if (pref === 'english') return 'en';
  if (pref === 'tamil') return 'ta';
  return undefined;
}

function prepareSpeechTextBrowser(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#>~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildVoiceCacheKey(
  messageId: string,
  content: string,
  voiceId?: string | null,
  speed?: number | null,
  voiceLanguage?: VoiceLanguagePreference | null,
  stability?: number | null,
  similarityBoost?: number | null,
  style?: number | null
): string {
  return JSON.stringify([
    messageId,
    content,
    voiceId || '',
    typeof speed === 'number' ? speed : '',
    voiceLanguage || '',
    typeof stability === 'number' ? stability : '',
    typeof similarityBoost === 'number' ? similarityBoost : '',
    typeof style === 'number' ? style : '',
  ]);
}

function canStreamMseMp3(): boolean {
  return (
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    MediaSource.isTypeSupported('audio/mpeg')
  );
}

function waitForMediaSourceOpen(mediaSource: MediaSource, signal: AbortSignal): Promise<void> {
  if (mediaSource.readyState === 'open') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const cleanup = () => {
      mediaSource.removeEventListener('sourceopen', onOpen);
      signal.removeEventListener('abort', onAbort);
    };
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    mediaSource.addEventListener('sourceopen', onOpen);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function waitForSourceBufferIdle(sourceBuffer: SourceBuffer, signal: AbortSignal): Promise<void> {
  if (!sourceBuffer.updating) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const cleanup = () => {
      sourceBuffer.removeEventListener('updateend', onDone);
      sourceBuffer.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Audio buffer update failed.'));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    sourceBuffer.addEventListener('updateend', onDone);
    sourceBuffer.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function appendToSourceBuffer(
  sourceBuffer: SourceBuffer,
  chunk: Uint8Array,
  signal: AbortSignal
): Promise<void> {
  await waitForSourceBufferIdle(sourceBuffer, signal);
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const buffer = chunk.slice().buffer;
  sourceBuffer.appendBuffer(buffer);
  await waitForSourceBufferIdle(sourceBuffer, signal);
}

const DEFAULT_FEATURES: FeatureFlags = {
  memory: false,
  documents: false,
  feedback: false,
  web_search: false,
  voice: false,
  export: false,
};

function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cid-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeLoadedMessages(
  loaded: ChatMessage[],
  activeMessageId?: string | null
): ChatMessage[] {
  return loaded.map((m) => {
    if (m.status !== 'streaming' || (activeMessageId && m.id === activeMessageId)) {
      return m;
    }
    const existingErr =
      typeof m.metadata?.error_message === 'string' && m.metadata.error_message
        ? m.metadata.error_message
        : undefined;
    const nextMetadata: ChatMessage['metadata'] = { ...(m.metadata || {}) };
    if (nextMetadata.image_generation?.status === 'generating') {
      delete nextMetadata.image_generation;
    }
    if (nextMetadata.web_search?.status === 'searching') {
      nextMetadata.web_search = {
        ...nextMetadata.web_search,
        status: 'unavailable',
        error: 'Web search was interrupted.',
      };
    }
    nextMetadata.error_message =
      existingErr || 'Response was interrupted before completion. Click Retry to continue.';
    return {
      ...m,
      status: 'error',
      metadata: nextMetadata,
    };
  });
}

export function App() {
  const { theme, setTheme, isDark } = useTheme();

  // Auth state
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // Config & settings state
  const [publicConfig, setPublicConfig] = useState<PublicConfig | null>(null);
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Layout state
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [winterSnowfallEnabled, setWinterSnowfallEnabled] = useState<boolean>(
    readWinterSnowfallPreference
  );
  const [customCursorEnabled, setCustomCursorEnabled] = useState<boolean>(
    readCustomCursorPreference
  );
  const [workspaceMode, setWorkspaceMode] = useState<'chat' | 'images'>('chat');
  const [editSeedImage, setEditSeedImage] = useState<ImageRecord | null>(null);
  const [editSeedFile, setEditSeedFile] = useState<File | null>(null);
  const clearEditSeedImage = useCallback(() => setEditSeedImage(null), []);
  const clearEditSeedFile = useCallback(() => setEditSeedFile(null), []);
  const handleToggleWinterSnowfall = useCallback((enabled: boolean) => {
    setWinterSnowfallEnabled(enabled);
    try {
      window.localStorage.setItem(WINTER_SNOWFALL_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore storage errors (e.g., private browsing / quota)
    }
  }, []);
  const handleToggleCustomCursor = useCallback((enabled: boolean) => {
    setCustomCursorEnabled(enabled);
    try {
      window.localStorage.setItem(CUSTOM_CURSOR_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore storage errors (e.g., private browsing / quota)
    }
  }, []);

  // Conversations list state
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [convsLoading, setConvsLoading] = useState(false);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState(false);
  const [hasMoreConvs, setHasMoreConvs] = useState(false);
  const [convsError, setConvsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Memories & Documents modal state
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [memoriesLoading, setMemoriesLoading] = useState(false);
  const [memoriesError, setMemoriesError] = useState<string | null>(null);

  const [documentsOpen, setDocumentsOpen] = useState(false);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [documentsError, setDocumentsError] = useState<string | null>(null);

  // Feedback state
  const [feedbackByMessageId, setFeedbackByMessageId] = useState<Record<string, FeedbackRating>>({});

  // Search input ref for Ctrl/Cmd+K shortcut
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Active chat state
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Composer & streaming state
  const [draft, setDraft] = useState('');
  const [pendingVoiceMeta, setPendingVoiceMeta] = useState<VoiceTranscribeResponse | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [webSearchEnabled, setWebSearchEnabled] = useState(true);
  const [voiceCatalog, setVoiceCatalog] = useState<VoiceOption[] | undefined>(undefined);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamRef = useRef<{ conversationId: string; messageId: string } | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const streamSeqRef = useRef(0);
  const tempIdCounterRef = useRef(0);
  const voiceRetryContextRef = useRef<Map<string, VoiceTranscribeResponse>>(new Map());
  const retryTargetIdMapRef = useRef<Map<string, string>>(new Map());
  const convsRequestSeqRef = useRef(0);
  const convsAbortRef = useRef<AbortController | null>(null);
  const convDetailRequestSeqRef = useRef(0);
  const convDetailAbortRef = useRef<AbortController | null>(null);
  const handlingExpiredRef = useRef(false);
  const lastRefreshAttemptRef = useRef(0);
  const conversationsCountRef = useRef(0);
  const userSettingsRef = useRef<UserSettings | null>(null);
  const publicConfigRef = useRef<PublicConfig | null>(null);
  const handlePlayVoiceRef = useRef<((message: ChatMessage) => Promise<void>) | null>(null);
  const handleStopRef = useRef<(() => Promise<void>) | null>(null);
  activeConversationIdRef.current = activeConversationId;
  conversationsCountRef.current = conversations.length;
  userSettingsRef.current = userSettings;
  publicConfigRef.current = publicConfig;

  // Voice playback state (single active session)
  const [voicePlayback, setVoicePlayback] = useState<VoicePlaybackState>({
    messageId: null,
    status: 'idle',
    error: null,
  });
  const voicePlaybackRef = useRef(voicePlayback);
  voicePlaybackRef.current = voicePlayback;
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceObjectUrlRef = useRef<string | null>(null);
  const voiceAbortControllerRef = useRef<AbortController | null>(null);
  const voiceStreamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const voiceMediaSourceRef = useRef<MediaSource | null>(null);
  const voiceRequestSeqRef = useRef(0);
  const voiceAudioCacheRef = useRef<Map<string, Blob>>(new Map());
  const usingBrowserSpeechRef = useRef(false);

  // Settings voice preview playback state
  const [voicePreviewStatus, setVoicePreviewStatus] = useState<VoicePreviewStatus>('idle');
  const [voicePreviewError, setVoicePreviewError] = useState<string | null>(null);
  const voicePreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const voicePreviewUrlRef = useRef<string | null>(null);
  const voicePreviewAbortRef = useRef<AbortController | null>(null);
  const voicePreviewSeqRef = useRef(0);

  const stopPreviewVoice = useCallback((resetState = true) => {
    voicePreviewSeqRef.current += 1;
    voicePreviewAbortRef.current?.abort();
    voicePreviewAbortRef.current = null;

    const previewAudio = voicePreviewAudioRef.current;
    if (previewAudio) {
      previewAudio.onended = null;
      previewAudio.onerror = null;
      try {
        previewAudio.pause();
        previewAudio.removeAttribute('src');
        previewAudio.load();
      } catch {
        // ignore preview audio cleanup errors
      }
      voicePreviewAudioRef.current = null;
    }

    if (voicePreviewUrlRef.current) {
      URL.revokeObjectURL(voicePreviewUrlRef.current);
      voicePreviewUrlRef.current = null;
    }

    if (resetState) {
      setVoicePreviewStatus('idle');
      setVoicePreviewError(null);
    }
  }, []);

  const stopAndCleanupVoice = useCallback((resetState = true) => {
    voiceRequestSeqRef.current += 1;
    voiceAbortControllerRef.current?.abort();
    voiceAbortControllerRef.current = null;

    const reader = voiceStreamReaderRef.current;
    voiceStreamReaderRef.current = null;
    if (reader) {
      void reader.cancel().catch(() => {});
    }

    const mediaSource = voiceMediaSourceRef.current;
    voiceMediaSourceRef.current = null;
    if (mediaSource) {
      try {
        if (mediaSource.readyState === 'open') {
          for (const sb of Array.from(mediaSource.sourceBuffers)) {
            if (sb.updating) {
              sb.abort();
            }
          }
          mediaSource.endOfStream();
        }
      } catch {
        // ignore MediaSource cleanup errors
      }
    }

    const audio = voiceAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onpause = null;
      audio.onplay = null;
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // ignore media element cleanup errors
      }
      voiceAudioRef.current = null;
    }

    if (voiceObjectUrlRef.current) {
      URL.revokeObjectURL(voiceObjectUrlRef.current);
      voiceObjectUrlRef.current = null;
    }

    if (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      (usingBrowserSpeechRef.current || window.speechSynthesis.speaking || window.speechSynthesis.paused)
    ) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speechSynthesis cancel errors
      }
    }
    usingBrowserSpeechRef.current = false;

    if (resetState) {
      setVoicePlayback({ messageId: null, status: 'idle', error: null });
    }
  }, []);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      convsAbortRef.current?.abort();
      convDetailAbortRef.current?.abort();
      stopAndCleanupVoice(false);
      stopPreviewVoice(false);
    };
  }, [stopAndCleanupVoice, stopPreviewVoice]);

  const token = session?.access_token || null;

  const userMeta = (session?.user?.user_metadata || {}) as Record<string, unknown>;
  const oauthName =
    typeof userMeta.full_name === 'string' && userMeta.full_name.trim()
      ? userMeta.full_name.trim()
      : typeof userMeta.name === 'string' && userMeta.name.trim()
      ? userMeta.name.trim()
      : null;
  const rawOAuthAvatar =
    typeof userMeta.avatar_url === 'string'
      ? userMeta.avatar_url.trim()
      : typeof userMeta.picture === 'string'
      ? userMeta.picture.trim()
      : null;
  const oauthAvatar =
    rawOAuthAvatar && (rawOAuthAvatar.startsWith('https://') || rawOAuthAvatar.startsWith('http://'))
      ? rawOAuthAvatar
      : null;

  const handleExpiredSession = useCallback(async () => {
    if (handlingExpiredRef.current) return;
    handlingExpiredRef.current = true;
    try {
      const now = Date.now();
      if (supabase && now - lastRefreshAttemptRef.current > 10000) {
        lastRefreshAttemptRef.current = now;
        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data.session?.access_token) {
          setSession(data.session);
          return;
        }
      }
      streamSeqRef.current += 1;
      convDetailRequestSeqRef.current += 1;
      convsRequestSeqRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      activeStreamRef.current = null;
      convDetailAbortRef.current?.abort();
      convDetailAbortRef.current = null;
      convsAbortRef.current?.abort();
      convsAbortRef.current = null;
      voiceRetryContextRef.current.clear();
      retryTargetIdMapRef.current.clear();
      setIsStreaming(false);
      setRetryNotice(null);
      stopAndCleanupVoice(true);
      stopPreviewVoice(true);
      voiceAudioCacheRef.current.clear();
      setPendingVoiceMeta(null);
      setAuthNotice('Your session has expired. Please sign in again.');
      await supabase?.auth.signOut();
    } finally {
      handlingExpiredRef.current = false;
    }
  }, [stopAndCleanupVoice, stopPreviewVoice]);

  // 1. Initialize Supabase auth session
  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!mounted) return;
        if (error) {
          setAuthNotice('Your session could not be restored. Please sign in again.');
        }
        setSession(data.session ?? null);
        setAuthLoading(false);
      })
      .catch(() => {
        if (!mounted) return;
        setAuthLoading(false);
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (event === 'SIGNED_IN' && nextSession) {
        setAuthNotice(null);
        // Clean PKCE OAuth ?code= parameter from address bar after session exchange.
        if (window.location.search.includes('code=')) {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete('code');
          window.history.replaceState(null, '', `${cleanUrl.pathname}${cleanUrl.search}`);
        }
      }
      if (!nextSession) {
        streamSeqRef.current += 1;
        convDetailRequestSeqRef.current += 1;
        convsRequestSeqRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        activeStreamRef.current = null;
        convDetailAbortRef.current?.abort();
        convDetailAbortRef.current = null;
        convsAbortRef.current?.abort();
        convsAbortRef.current = null;
        voiceRetryContextRef.current.clear();
        retryTargetIdMapRef.current.clear();
        setIsStreaming(false);
        setRetryNotice(null);
        stopAndCleanupVoice(true);
        stopPreviewVoice(true);
        voiceAudioCacheRef.current.clear();
        setPendingVoiceMeta(null);
        setVoiceCatalog(undefined);
        setConversations([]);
        setHasMoreConvs(false);
        setLoadingMoreConvs(false);
        setActiveConversationId(null);
        setMessages([]);
        setUserSettings(null);
        setMemories([]);
        setMemoriesOpen(false);
        setMemoriesError(null);
        setDocuments([]);
        setDocumentsOpen(false);
        setDocumentsError(null);
        setFeedbackByMessageId({});
      }
    });

    return () => {
      mounted = false;
      subscription.subscription.unsubscribe();
    };
  }, [stopAndCleanupVoice, stopPreviewVoice]);

  // 2. Load public config once
  useEffect(() => {
    fetchPublicConfig()
      .then(setPublicConfig)
      .catch(() => {
        // Non-fatal: defaults remain functional; errors surface when interacting
      });
  }, []);

  // 3. Load user settings and sync Google profile details when authenticated
  const loadSettings = useCallback(async () => {
    if (!token) return;
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      const data = await fetchSettings(token);
      setUserSettings(data);
      setWebSearchEnabled(data.web_search_enabled ?? true);
      if (
        !hasSavedThemePreference() &&
        (data.theme === 'light' || data.theme === 'dark' || data.theme === 'system')
      ) {
        setTheme(data.theme);
      }

      const emailPrefix = session?.user?.email?.split('@')[0] || null;
      const syncPatch: UpdateSettingsPayload = {};
      if (oauthName && (!data.display_name || data.display_name === emailPrefix)) {
        syncPatch.display_name = oauthName;
      }
      if (oauthAvatar && !data.avatar_url) {
        syncPatch.avatar_url = oauthAvatar;
      }
      if (Object.keys(syncPatch).length > 0) {
        void updateSettings(token, syncPatch)
          .then((synced) => setUserSettings(synced))
          .catch(() => {
            // Keep fetched profile even if optional background sync patch fails
          });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
        return;
      }
      setSettingsError(formatNetworkError(err, 'Failed to load settings.'));
    } finally {
      setSettingsLoading(false);
    }
  }, [token, session?.user?.email, oauthName, oauthAvatar, setTheme, handleExpiredSession]);

  useEffect(() => {
    if (token) {
      void loadSettings();
    }
  }, [token, loadSettings]);

  useEffect(() => {
    if (
      !settingsOpen ||
      !token ||
      !publicConfig?.features.voice ||
      publicConfig.voice_options?.length ||
      voiceCatalog?.length
    ) {
      return;
    }
    const controller = new AbortController();
    fetchVoiceCatalog(token, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && Array.isArray(res.voices) && res.voices.length > 0) {
          setVoiceCatalog(res.voices);
        }
      })
      .catch(() => {
        // Fallback curated defaults remain available in SettingsModal
      });
    return () => controller.abort();
  }, [settingsOpen, token, publicConfig, voiceCatalog]);

  // 4. Load conversations (with debounced search and pagination)
  const loadConversations = useCallback(
    async (q?: string, options?: { append?: boolean }) => {
      if (!token) return;
      const append = Boolean(options?.append);
      const offset = append ? conversationsCountRef.current : 0;
      const requestSeq = ++convsRequestSeqRef.current;
      convsAbortRef.current?.abort();
      const controller = new AbortController();
      convsAbortRef.current = controller;
      if (append) {
        setLoadingMoreConvs(true);
      } else {
        setConvsLoading(true);
      }
      setConvsError(null);
      try {
        const list = await listConversations(token, q, controller.signal, {
          limit: CONVERSATIONS_PAGE_SIZE,
          offset,
        });
        if (controller.signal.aborted || convsRequestSeqRef.current !== requestSeq) {
          return;
        }
        setHasMoreConvs(list.length >= CONVERSATIONS_PAGE_SIZE);
        if (append) {
          setConversations((prev) => {
            const seen = new Set(prev.map((c) => c.id));
            const next = [...prev];
            for (const item of list) {
              if (!seen.has(item.id)) {
                seen.add(item.id);
                next.push(item);
              }
            }
            return next;
          });
        } else {
          setConversations(list);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          convsRequestSeqRef.current !== requestSeq ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
          return;
        }
        setConvsError(formatNetworkError(err, 'Failed to load chat history.'));
      } finally {
        if (convsAbortRef.current === controller) {
          convsAbortRef.current = null;
        }
        if (convsRequestSeqRef.current === requestSeq) {
          setConvsLoading(false);
          setLoadingMoreConvs(false);
        }
      }
    },
    [token, handleExpiredSession]
  );

  const loadMemories = useCallback(async () => {
    if (!token) return;
    setMemoriesLoading(true);
    setMemoriesError(null);
    try {
      const items = await listMemories(token, { limit: 100, offset: 0 });
      setMemories(items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
        return;
      }
      setMemoriesError(formatNetworkError(err, 'Failed to load memories.'));
    } finally {
      setMemoriesLoading(false);
    }
  }, [token, handleExpiredSession]);

  const loadDocuments = useCallback(async () => {
    if (!token) return;
    setDocumentsLoading(true);
    setDocumentsError(null);
    try {
      const items = await listDocuments(token, { limit: 100, offset: 0 });
      setDocuments(items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
        return;
      }
      setDocumentsError(formatNetworkError(err, 'Failed to load documents.'));
    } finally {
      setDocumentsLoading(false);
    }
  }, [token, handleExpiredSession]);

  useEffect(() => {
    if (memoriesOpen && token) {
      void loadMemories();
    }
  }, [memoriesOpen, token, loadMemories]);

  useEffect(() => {
    if (documentsOpen && token) {
      void loadDocuments();
    }
  }, [documentsOpen, token, loadDocuments]);

  useEffect(() => {
    if (!token) return;
    if (!searchQuery.trim()) {
      void loadConversations('');
      return;
    }
    const handle = setTimeout(() => {
      void loadConversations(searchQuery);
    }, 220);
    return () => clearTimeout(handle);
  }, [token, searchQuery, loadConversations]);

  const abortActiveStreamOnLeave = useCallback(() => {
    const active = activeStreamRef.current;
    const controller = abortControllerRef.current;
    if (!controller && !active) return;

    streamSeqRef.current += 1;
    abortControllerRef.current = null;
    activeStreamRef.current = null;
    controller?.abort();
    setIsStreaming(false);
    setRetryNotice(null);

    if (token && active) {
      void stopChatStream(token, active.conversationId, active.messageId).catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
      });
    }
  }, [token, handleExpiredSession]);

  // 5. Select / load conversation messages
  const selectConversation = useCallback(
    async (conversationId: string) => {
      if (!token) return;
      abortActiveStreamOnLeave();
      const requestSeq = ++convDetailRequestSeqRef.current;
      convDetailAbortRef.current?.abort();
      const controller = new AbortController();
      convDetailAbortRef.current = controller;

      stopAndCleanupVoice(true);
      setPendingVoiceMeta(null);
      setWorkspaceMode('chat');
      setActiveConversationId(conversationId);
      setMessages([]);
      setChatLoading(true);
      setChatError(null);
      setBannerError(null);
      try {
        const detail = await getConversationDetail(token, conversationId, controller.signal);
        if (
          controller.signal.aborted ||
          convDetailRequestSeqRef.current !== requestSeq ||
          activeConversationIdRef.current !== conversationId
        ) {
          return;
        }
        setMessages(normalizeLoadedMessages(detail.messages, activeStreamRef.current?.messageId));
        setFeedbackByMessageId({});
        const currentFeatures =
          userSettingsRef.current?.features || publicConfigRef.current?.features || DEFAULT_FEATURES;
        if (currentFeatures.feedback && detail.messages.length > 0) {
          void listFeedback(token, { limit: 100, signal: controller.signal })
            .then((items) => {
              if (
                controller.signal.aborted ||
                activeConversationIdRef.current !== conversationId
              ) {
                return;
              }
              const msgIds = new Set(detail.messages.map((m) => m.id));
              const nextMap: Record<string, FeedbackRating> = {};
              for (const item of items) {
                if (msgIds.has(item.message_id) && (item.rating === 1 || item.rating === -1)) {
                  nextMap[item.message_id] = item.rating;
                }
              }
              setFeedbackByMessageId(nextMap);
            })
            .catch(() => {
              // Non-fatal: feedback ratings simply start blank if endpoint unavailable
            });
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          convDetailRequestSeqRef.current !== requestSeq ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          setChatError(formatNetworkError(err, 'Could not load conversation.'));
          void handleExpiredSession();
          return;
        }
        setChatError(formatNetworkError(err, 'Could not load conversation.'));
      } finally {
        if (convDetailAbortRef.current === controller) {
          convDetailAbortRef.current = null;
        }
        if (convDetailRequestSeqRef.current === requestSeq) {
          setChatLoading(false);
        }
      }
    },
    [token, abortActiveStreamOnLeave, stopAndCleanupVoice, handleExpiredSession]
  );

  const handleNewChat = useCallback(() => {
    abortActiveStreamOnLeave();
    convDetailRequestSeqRef.current += 1;
    convDetailAbortRef.current?.abort();
    convDetailAbortRef.current = null;
    setChatLoading(false);
    voiceRetryContextRef.current.clear();
    retryTargetIdMapRef.current.clear();
    stopAndCleanupVoice(true);
    setPendingVoiceMeta(null);
    setActiveConversationId(null);
    setMessages([]);
    setFeedbackByMessageId({});
    setChatError(null);
    setBannerError(null);
    setRetryNotice(null);
  }, [abortActiveStreamOnLeave, stopAndCleanupVoice]);

  const handleRenameConversation = async (id: string, title: string) => {
    if (!token) return;
    const updated = await renameConversation(token, id, title);
    setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
  };

  const handleDeleteConversation = async (id: string) => {
    if (!token) return;
    if (activeStreamRef.current?.conversationId === id) {
      abortActiveStreamOnLeave();
    }
    await deleteConversation(token, id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationId === id) {
      handleNewChat();
    }
  };

  // 6. Theme & settings persistence
  const handleToggleTheme = async () => {
    const next: ThemeMode = isDark ? 'light' : 'dark';
    setTheme(next);
    if (token) {
      try {
        const updated = await updateSettings(token, { theme: next });
        setUserSettings(updated);
      } catch {
        // local theme still updates immediately
      }
    }
  };

  const handleSaveSettings = async (payload: UpdateSettingsPayload) => {
    if (!token) return;
    const updated = await updateSettings(token, payload);
    setUserSettings(updated);
    setWebSearchEnabled(updated.web_search_enabled ?? true);
    if (updated.voice_enabled === false || payload.voice_enabled === false) {
      stopAndCleanupVoice(true);
      stopPreviewVoice(true);
    }
  };

  const handleModelSelect = async (nextModel: string) => {
    setUserSettings((prev) => (prev ? { ...prev, model: nextModel } : prev));
    if (!token) return;
    try {
      const updated = await updateSettings(token, { model: nextModel });
      setUserSettings(updated);
    } catch {
      // Keep local override active if offline/rate-limited
    }
  };

  const handleToggleWebSearch = async () => {
    const next = !webSearchEnabled;
    setWebSearchEnabled(next);
    if (token) {
      try {
        const updated = await updateSettings(token, { web_search_enabled: next });
        setUserSettings(updated);
      } catch {
        // local toggle still takes effect for current request
      }
    }
  };

  const handleSignOut = async () => {
    streamSeqRef.current += 1;
    convDetailRequestSeqRef.current += 1;
    convsRequestSeqRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    activeStreamRef.current = null;
    convDetailAbortRef.current?.abort();
    convDetailAbortRef.current = null;
    convsAbortRef.current?.abort();
    convsAbortRef.current = null;
    voiceRetryContextRef.current.clear();
    retryTargetIdMapRef.current.clear();
    setIsStreaming(false);
    setRetryNotice(null);
    stopAndCleanupVoice(true);
    stopPreviewVoice(true);
    voiceAudioCacheRef.current.clear();
    setPendingVoiceMeta(null);
    setAuthNotice(null);
    await supabase?.auth.signOut();
  };

  const handleDraftChange = useCallback((next: string) => {
    setDraft(next);
    if (!next.trim()) {
      setPendingVoiceMeta(null);
    }
  }, []);

  const handleEditMessage = useCallback((content: string) => {
    setDraft(content);
    setPendingVoiceMeta(null);
  }, []);

  const handleTranscribeVoice = useCallback(
    async (
      audioBlob: Blob,
      filename: string,
      signal: AbortSignal
    ): Promise<VoiceTranscribeResponse> => {
      if (!token) {
        throw new Error('Please sign in to use voice input.');
      }
      try {
        return await transcribeVoice(token, audioBlob, {
          filename,
          signal,
          ...(userSettings?.voice_language
            ? { voice_language: userSettings.voice_language }
            : {}),
          ...(typeof userSettings?.voice_auto_detect === 'boolean'
            ? { auto_detect: userSettings.voice_auto_detect }
            : {}),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, userSettings?.voice_language, userSettings?.voice_auto_detect, handleExpiredSession]
  );

  const getCachedVoiceAudio = useCallback((key: string): Blob | null => {
    const cache = voiceAudioCacheRef.current;
    const cached = cache.get(key);
    if (!cached) return null;
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }, []);

  const setCachedVoiceAudio = useCallback((key: string, blob: Blob) => {
    if (blob.size <= 0) return;
    const cache = voiceAudioCacheRef.current;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= MAX_VOICE_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, blob);
  }, []);

  const playAudioBlob = useCallback(
    async (
      messageId: string,
      audioBlob: Blob,
      requestSeq: number,
      signal: AbortSignal
    ): Promise<void> => {
      if (signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
        return;
      }

      const objectUrl = URL.createObjectURL(audioBlob);
      if (signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
        URL.revokeObjectURL(objectUrl);
        return;
      }

      voiceObjectUrlRef.current = objectUrl;
      const audio = new Audio(objectUrl);
      voiceAudioRef.current = audio;

      audio.onended = () => {
        if (voiceRequestSeqRef.current === requestSeq) {
          stopAndCleanupVoice(true);
        }
      };

      audio.onerror = () => {
        if (voiceRequestSeqRef.current === requestSeq) {
          stopAndCleanupVoice(false);
          setVoicePlayback({
            messageId,
            status: 'error',
            error: 'Unable to play synthesized audio.',
          });
        }
      };

      try {
        await audio.play();
      } catch (playErr) {
        if (voiceRequestSeqRef.current !== requestSeq || signal.aborted) {
          return;
        }
        if (playErr instanceof DOMException && playErr.name === 'NotAllowedError') {
          setVoicePlayback({ messageId, status: 'paused', error: null });
          return;
        }
        throw playErr;
      }

      if (voiceRequestSeqRef.current === requestSeq && !signal.aborted) {
        setVoicePlayback({ messageId, status: 'playing', error: null });
      }
    },
    [stopAndCleanupVoice]
  );

  const handlePreviewVoice = useCallback(
    async (payload: VoicePreviewPayload) => {
      if (!token) return;
      stopAndCleanupVoice(true);
      stopPreviewVoice(false);

      const previewSeq = voicePreviewSeqRef.current;
      const controller = new AbortController();
      voicePreviewAbortRef.current = controller;
      setVoicePreviewStatus('loading');
      setVoicePreviewError(null);

      try {
        const audioBlob = await previewVoice(token, payload, controller.signal);
        if (controller.signal.aborted || voicePreviewSeqRef.current !== previewSeq) {
          return;
        }

        const objectUrl = URL.createObjectURL(audioBlob);
        if (controller.signal.aborted || voicePreviewSeqRef.current !== previewSeq) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        voicePreviewUrlRef.current = objectUrl;
        const audio = new Audio(objectUrl);
        voicePreviewAudioRef.current = audio;

        audio.onended = () => {
          if (voicePreviewSeqRef.current === previewSeq) {
            stopPreviewVoice(true);
          }
        };

        audio.onerror = () => {
          if (voicePreviewSeqRef.current === previewSeq) {
            stopPreviewVoice(false);
            setVoicePreviewStatus('error');
            setVoicePreviewError('Unable to play preview audio.');
          }
        };

        await audio.play();
        if (voicePreviewSeqRef.current === previewSeq && !controller.signal.aborted) {
          setVoicePreviewStatus('playing');
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          voicePreviewSeqRef.current !== previewSeq ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          stopPreviewVoice(true);
          void handleExpiredSession();
          return;
        }
        stopPreviewVoice(false);
        setVoicePreviewStatus('error');
        setVoicePreviewError(
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to preview voice.'
        );
      } finally {
        if (voicePreviewAbortRef.current === controller) {
          voicePreviewAbortRef.current = null;
        }
      }
    },
    [token, handleExpiredSession, stopAndCleanupVoice, stopPreviewVoice]
  );

  const handlePlayVoice = useCallback(
    async (message: ChatMessage) => {
      if (!token || !message.content.trim()) return;

      stopPreviewVoice(true);
      stopAndCleanupVoice(false);
      const requestSeq = voiceRequestSeqRef.current;
      const controller = new AbortController();
      voiceAbortControllerRef.current = controller;
      setVoicePlayback({ messageId: message.id, status: 'loading', error: null });

      const voiceId = userSettings?.voice_id;
      const voiceSpeed = userSettings?.voice_speed;
      const voiceLanguage = userSettings?.voice_language;
      const voiceStability = userSettings?.voice_stability;
      const voiceSimilarityBoost = userSettings?.voice_similarity_boost;
      const voiceStyle = userSettings?.voice_style;
      const languageCode = resolveTtsLanguageCode(voiceLanguage);

      const ttsPayload: VoiceSynthesizePayload = {
        text: message.content,
        ...(voiceId ? { voice_id: voiceId } : {}),
        ...(typeof voiceSpeed === 'number' ? { speed: voiceSpeed } : {}),
        ...(voiceLanguage ? { voice_language: voiceLanguage } : {}),
        ...(languageCode ? { language_code: languageCode } : {}),
        ...(typeof voiceStability === 'number' ? { stability: voiceStability } : {}),
        ...(typeof voiceSimilarityBoost === 'number'
          ? { similarity_boost: voiceSimilarityBoost }
          : {}),
        ...(typeof voiceStyle === 'number' ? { style: voiceStyle } : {}),
      };

      const cacheKey = buildVoiceCacheKey(
        message.id,
        message.content,
        voiceId,
        voiceSpeed,
        voiceLanguage,
        voiceStability,
        voiceSimilarityBoost,
        voiceStyle
      );

      try {
        const cachedBlob = getCachedVoiceAudio(cacheKey);
        if (cachedBlob) {
          await playAudioBlob(message.id, cachedBlob, requestSeq, controller.signal);
          return;
        }

        if (canStreamMseMp3()) {
          const response = await synthesizeVoiceStream(token, ttsPayload, controller.signal);
          if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
            return;
          }

          if (typeof response.body?.getReader !== 'function') {
            const fallbackBlob = await response.blob();
            if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
              return;
            }
            setCachedVoiceAudio(cacheKey, fallbackBlob);
            await playAudioBlob(message.id, fallbackBlob, requestSeq, controller.signal);
            return;
          }

          const reader = response.body.getReader();
          voiceStreamReaderRef.current = reader;
          const collectedChunks: BlobPart[] = [];
          let playbackStarted = false;

          try {
            const mediaSource = new MediaSource();
            voiceMediaSourceRef.current = mediaSource;
            const objectUrl = URL.createObjectURL(mediaSource);
            if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
              URL.revokeObjectURL(objectUrl);
              return;
            }
            voiceObjectUrlRef.current = objectUrl;
            const audio = new Audio(objectUrl);
            voiceAudioRef.current = audio;

            audio.onended = () => {
              if (voiceRequestSeqRef.current === requestSeq) {
                stopAndCleanupVoice(true);
              }
            };
            audio.onerror = () => {
              if (voiceRequestSeqRef.current === requestSeq) {
                stopAndCleanupVoice(false);
                setVoicePlayback({
                  messageId: message.id,
                  status: 'error',
                  error: 'Unable to play synthesized audio.',
                });
              }
            };

            await waitForMediaSourceOpen(mediaSource, controller.signal);
            if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
              return;
            }

            const sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');

            while (true) {
              const { done, value } = await reader.read();
              if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
                return;
              }
              if (done) break;
              if (!value || value.byteLength === 0) continue;

              collectedChunks.push(value.slice());
              await appendToSourceBuffer(sourceBuffer, value, controller.signal);

              if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
                return;
              }

              if (!playbackStarted) {
                playbackStarted = true;
                try {
                  await audio.play();
                  if (voiceRequestSeqRef.current === requestSeq && !controller.signal.aborted) {
                    setVoicePlayback({ messageId: message.id, status: 'playing', error: null });
                  }
                } catch (playErr) {
                  if (voiceRequestSeqRef.current !== requestSeq || controller.signal.aborted) {
                    return;
                  }
                  if (playErr instanceof DOMException && playErr.name === 'NotAllowedError') {
                    setVoicePlayback({ messageId: message.id, status: 'paused', error: null });
                  } else {
                    throw playErr;
                  }
                }
              }
            }

            if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
              return;
            }

            if (collectedChunks.length === 0) {
              throw new Error('Empty audio stream received.');
            }

            await waitForSourceBufferIdle(sourceBuffer, controller.signal);
            if (mediaSource.readyState === 'open') {
              mediaSource.endOfStream();
            }
            setCachedVoiceAudio(cacheKey, new Blob(collectedChunks, { type: 'audio/mpeg' }));
            return;
          } catch (mseErr) {
            if (
              playbackStarted ||
              controller.signal.aborted ||
              voiceRequestSeqRef.current !== requestSeq ||
              (mseErr instanceof DOMException && mseErr.name === 'AbortError')
            ) {
              throw mseErr;
            }

            // Fallback cleanly to buffered Blob playback before audio started
            const failingAudio = voiceAudioRef.current;
            voiceAudioRef.current = null;
            if (failingAudio) {
              failingAudio.onended = null;
              failingAudio.onerror = null;
              try {
                failingAudio.pause();
                failingAudio.removeAttribute('src');
                failingAudio.load();
              } catch {
                // ignore
              }
            }
            voiceMediaSourceRef.current = null;
            if (voiceObjectUrlRef.current) {
              URL.revokeObjectURL(voiceObjectUrlRef.current);
              voiceObjectUrlRef.current = null;
            }

            while (true) {
              const { done, value } = await reader.read();
              if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
                return;
              }
              if (done) break;
              if (value && value.byteLength > 0) {
                collectedChunks.push(value.slice());
              }
            }
            const fallbackBlob = new Blob(collectedChunks, { type: 'audio/mpeg' });
            setCachedVoiceAudio(cacheKey, fallbackBlob);
            await playAudioBlob(message.id, fallbackBlob, requestSeq, controller.signal);
            return;
          } finally {
            if (voiceStreamReaderRef.current === reader) {
              voiceStreamReaderRef.current = null;
            }
          }
        }

        const audioBlob = await synthesizeVoice(token, ttsPayload, controller.signal);
        if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
          return;
        }
        setCachedVoiceAudio(cacheKey, audioBlob);
        await playAudioBlob(message.id, audioBlob, requestSeq, controller.signal);
      } catch (err) {
        if (
          controller.signal.aborted ||
          voiceRequestSeqRef.current !== requestSeq ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          stopAndCleanupVoice(true);
          void handleExpiredSession();
          return;
        }
        stopAndCleanupVoice(false);
        const errorMessage = formatNetworkError(err, 'Failed to synthesize voice response.');
        setVoicePlayback({
          messageId: message.id,
          status: 'error',
          error: errorMessage,
        });
      } finally {
        if (voiceAbortControllerRef.current === controller) {
          voiceAbortControllerRef.current = null;
        }
      }
    },
    [
      token,
      userSettings?.voice_id,
      userSettings?.voice_speed,
      userSettings?.voice_language,
      userSettings?.voice_stability,
      userSettings?.voice_similarity_boost,
      userSettings?.voice_style,
      handleExpiredSession,
      stopPreviewVoice,
      stopAndCleanupVoice,
      getCachedVoiceAudio,
      setCachedVoiceAudio,
      playAudioBlob,
    ]
  );

  handlePlayVoiceRef.current = handlePlayVoice;

  const handlePauseVoice = useCallback(() => {
    if (usingBrowserSpeechRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.pause();
        setVoicePlayback((prev) =>
          prev.messageId ? { ...prev, status: 'paused', error: null } : prev
        );
      } catch {
        // ignore pause failure
      }
      return;
    }
    const audio = voiceAudioRef.current;
    if (!audio) return;
    audio.pause();
    setVoicePlayback((prev) =>
      prev.messageId ? { ...prev, status: 'paused', error: null } : prev
    );
  }, []);

  const handleResumeVoice = useCallback(async () => {
    if (usingBrowserSpeechRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
        setVoicePlayback((prev) =>
          prev.messageId ? { ...prev, status: 'playing', error: null } : prev
        );
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : 'Unable to resume voice playback.';
        setVoicePlayback((prev) =>
          prev.messageId ? { ...prev, status: 'error', error: errorMessage } : prev
        );
      }
      return;
    }
    const audio = voiceAudioRef.current;
    if (!audio) return;
    try {
      await audio.play();
      setVoicePlayback((prev) =>
        prev.messageId ? { ...prev, status: 'playing', error: null } : prev
      );
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : 'Unable to resume voice playback.';
      setVoicePlayback((prev) =>
        prev.messageId ? { ...prev, status: 'error', error: errorMessage } : prev
      );
    }
  }, []);

  const handleStopVoice = useCallback(() => {
    stopAndCleanupVoice(true);
  }, [stopAndCleanupVoice]);

  const handleFallbackBrowserVoice = useCallback(
    (message: ChatMessage) => {
      if (
        typeof window === 'undefined' ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        setVoicePlayback({
          messageId: message.id,
          status: 'error',
          error: 'Browser speech synthesis is not supported in this browser.',
        });
        return;
      }

      const spokenText = prepareSpeechTextBrowser(message.content);
      if (!spokenText) {
        setVoicePlayback({
          messageId: message.id,
          status: 'error',
          error: 'No speakable text available for browser voice playback.',
        });
        return;
      }

      stopPreviewVoice(true);
      stopAndCleanupVoice(false);
      const requestSeq = voiceRequestSeqRef.current;
      usingBrowserSpeechRef.current = true;
      setVoicePlayback({ messageId: message.id, status: 'playing', error: null });

      const utterance = new SpeechSynthesisUtterance(spokenText);
      const rawSpeed = userSettings?.voice_speed;
      if (typeof rawSpeed === 'number' && Number.isFinite(rawSpeed)) {
        utterance.rate = Math.min(1.2, Math.max(0.7, rawSpeed));
      }
      utterance.lang = userSettings?.voice_language === 'tamil' ? 'ta-IN' : 'en-IN';
      utterance.onstart = () => {
        if (voiceRequestSeqRef.current !== requestSeq) return;
        setVoicePlayback({ messageId: message.id, status: 'playing', error: null });
      };
      utterance.onpause = () => {
        if (voiceRequestSeqRef.current !== requestSeq) return;
        setVoicePlayback({ messageId: message.id, status: 'paused', error: null });
      };
      utterance.onresume = () => {
        if (voiceRequestSeqRef.current !== requestSeq) return;
        setVoicePlayback({ messageId: message.id, status: 'playing', error: null });
      };
      utterance.onend = () => {
        if (voiceRequestSeqRef.current !== requestSeq) return;
        usingBrowserSpeechRef.current = false;
        setVoicePlayback({ messageId: null, status: 'idle', error: null });
      };
      utterance.onerror = (ev) => {
        if (voiceRequestSeqRef.current !== requestSeq) return;
        usingBrowserSpeechRef.current = false;
        const errCode = (ev as { error?: string } | undefined)?.error;
        if (errCode === 'canceled' || errCode === 'interrupted') {
          setVoicePlayback({ messageId: null, status: 'idle', error: null });
          return;
        }
        setVoicePlayback({
          messageId: message.id,
          status: 'error',
          error: 'Browser voice playback failed on this device.',
        });
      };

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        usingBrowserSpeechRef.current = false;
        setVoicePlayback({
          messageId: message.id,
          status: 'error',
          error: 'Browser voice playback is unavailable.',
        });
      }
    },
    [stopPreviewVoice, stopAndCleanupVoice, userSettings?.voice_language, userSettings?.voice_speed]
  );

  const runStreamRef = useRef<
    ((options: { content?: string; regenerate?: boolean; targetMessageId?: string }) => Promise<void>) | null
  >(null);
  const handleDownloadChatImageRef = useRef<((image: ImageRecord) => Promise<void>) | null>(null);

  const handleSelectStarterPrompt = useCallback((prompt: string) => {
    void runStreamRef.current?.({ content: prompt });
  }, []);

  const handleRegenerateMessage = useCallback((assistantMsgId: string) => {
    void runStreamRef.current?.({ regenerate: true, targetMessageId: assistantMsgId });
  }, []);

  const handleEditChatImage = useCallback((image: ImageRecord) => {
    setEditSeedImage(image);
    setWorkspaceMode('images');
  }, []);

  const handleDownloadMessageImage = useCallback((image: ImageRecord) => {
    void handleDownloadChatImageRef.current?.(image);
  }, []);

  const handlePlayMessageVoice = useCallback((msg: ChatMessage) => {
    void handlePlayVoice(msg);
  }, [handlePlayVoice]);

  const handleResumeMessageVoice = useCallback(() => {
    void handleResumeVoice();
  }, [handleResumeVoice]);

  const handleAddMemory = useCallback(
    async (content: string, category?: string) => {
      if (!token) return;
      try {
        const created = await createMemory(token, { content, category });
        setMemories((prev) => [created, ...prev]);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleUpdateMemory = useCallback(
    async (id: string, content: string, category?: string) => {
      if (!token) return;
      try {
        const updated = await updateMemory(token, id, { content, category });
        setMemories((prev) => prev.map((item) => (item.id === id ? updated : item)));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleDeleteMemory = useCallback(
    async (id: string) => {
      if (!token) return;
      try {
        await deleteMemory(token, id);
        setMemories((prev) => prev.filter((item) => item.id !== id));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleToggleMemoryEnabled = useCallback(
    async (enabled: boolean) => {
      if (!token) return;
      try {
        const updated = await updateSettings(token, { memory_enabled: enabled });
        setUserSettings(updated);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleUploadDocument = useCallback(
    async (file: File) => {
      if (!token) return;
      try {
        const created = await uploadDocument(token, file);
        setDocuments((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleDeleteDocument = useCallback(
    async (id: string) => {
      if (!token) return;
      try {
        await deleteDocument(token, id);
        setDocuments((prev) => prev.filter((doc) => doc.id !== id));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleSubmitFeedback = useCallback(
    async (messageId: string, rating: FeedbackRating) => {
      if (!token) return;
      const previous = feedbackByMessageId[messageId];
      setFeedbackByMessageId((prev) => ({ ...prev, [messageId]: rating }));
      try {
        await submitFeedback(token, { message_id: messageId, rating });
      } catch (err) {
        setFeedbackByMessageId((prev) => {
          const next = { ...prev };
          if (previous !== undefined) {
            next[messageId] = previous;
          } else {
            delete next[messageId];
          }
          return next;
        });
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
          return;
        }
        setBannerError(formatNetworkError(err, 'Failed to save feedback.'));
      }
    },
    [token, feedbackByMessageId, handleExpiredSession]
  );

  const handleExportActiveConversation = useCallback(() => {
    const conv = conversations.find((c) => c.id === activeConversationId);
    if (!conv || messages.length === 0) return;
    downloadConversationMarkdown(conv, messages);
  }, [conversations, activeConversationId, messages]);

  const handleExportAccountData = useCallback(
    async (format: AccountExportFormat) => {
      if (!token) return;
      try {
        const blob = await exportAccountData(token, format);
        const ext = format === 'markdown' ? 'md' : 'json';
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `z-chatbot-account-export.${ext}`;
        anchor.rel = 'noopener noreferrer';
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        try {
          anchor.click();
        } finally {
          anchor.remove();
          URL.revokeObjectURL(url);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handleDeleteAccount = useCallback(async () => {
    if (!token) return;
    try {
      await deleteAccountData(token);
      setSettingsOpen(false);
      await handleSignOut();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
      }
      throw err;
    }
  }, [token, handleExpiredSession]);

  const maybeAutoSpeakNewMessage = useCallback((message: ChatMessage) => {
    const latestSettings = userSettingsRef.current;
    const latestFeatures = latestSettings?.features || publicConfigRef.current?.features || DEFAULT_FEATURES;
    if (
      latestFeatures.voice &&
      (latestSettings?.voice_enabled ?? true) &&
      latestSettings?.auto_speak === true &&
      message.status === 'completed' &&
      message.content.trim()
    ) {
      void handlePlayVoiceRef.current?.(message);
    }
  }, []);

  const handleSaveEditMessage = useCallback(
    async (messageId: string, newContent: string) => {
      if (!token || !activeConversationId || isStreaming || abortControllerRef.current) return;
      const trimmed = newContent.trim();
      if (!trimmed) return;

      const targetIndex = messages.findIndex((m) => m.id === messageId && m.role === 'user');
      if (targetIndex < 0) return;

      setBannerError(null);
      setRetryNotice(null);
      setChatError(null);
      stopAndCleanupVoice(true);

      const stamp = `${Date.now()}-${++tempIdCounterRef.current}`;
      const tempAssistantId = `temp-assistant-edit-${stamp}`;
      const nowIso = new Date().toISOString();
      let currentAssistantId = tempAssistantId;
      const currentConvIdSnapshot = activeConversationId;

      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === messageId);
        if (idx < 0) return prev;
        const editedMsg: ChatMessage = {
          ...prev[idx],
          content: trimmed,
          updated_at: nowIso,
        };
        return [
          ...prev.slice(0, idx),
          editedMsg,
          {
            id: tempAssistantId,
            conversation_id: currentConvIdSnapshot,
            user_id: session?.user.id || '',
            role: 'assistant',
            content: '',
            status: 'streaming',
            model: userSettingsRef.current?.model || null,
            metadata: {},
            created_at: nowIso,
            updated_at: nowIso,
          },
        ];
      });

      const myStreamSeq = ++streamSeqRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeStreamRef.current = null;
      setIsStreaming(true);

      let bufferedDelta = '';
      let sawTerminalCallback = false;

      const flushBufferedDelta = () => {
        if (!bufferedDelta || streamSeqRef.current !== myStreamSeq) return;
        const chunk = bufferedDelta;
        bufferedDelta = '';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId ? { ...m, content: m.content + chunk } : m
          )
        );
      };

      try {
        await editChatMessageStream(
          token,
          {
            conversation_id: currentConvIdSnapshot,
            message_id: messageId,
            content: trimmed,
            web_search:
              (userSettingsRef.current?.features || publicConfigRef.current?.features || DEFAULT_FEATURES)
                .web_search
                ? webSearchEnabled
                : undefined,
          },
          {
            onMeta: ({ conversation, user_message, assistant_message }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              currentAssistantId = assistant_message.id;
              activeStreamRef.current = {
                conversationId: conversation.id,
                messageId: assistant_message.id,
              };
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id === messageId && user_message) return user_message;
                  if (m.id === tempAssistantId) return assistant_message;
                  return m;
                })
              );
            },
            onRetry: ({ attempt, max_attempts, reason, model }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              if (reason === 'model_fallback' && model) {
                setRetryNotice(`Switching to fast model ${model}...`);
                return;
              }
              setRetryNotice(`Rate limited — retrying (${attempt}/${max_attempts})...`);
            },
            onSearchStatus: ({ status, message, queries, sources }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === currentAssistantId
                    ? {
                        ...m,
                        metadata: {
                          ...m.metadata,
                          web_search: {
                            status,
                            queries: queries ?? m.metadata?.web_search?.queries,
                            sources: sources ?? m.metadata?.web_search?.sources,
                            error:
                              status === 'unavailable' || status === 'quota_exhausted'
                                ? message
                                : undefined,
                          },
                        },
                      }
                    : m
                )
              );
            },
            onDocumentCitations: ({ citations }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === currentAssistantId
                    ? {
                        ...m,
                        metadata: {
                          ...m.metadata,
                          document_citations: citations,
                        },
                      }
                    : m
                )
              );
            },
            onDelta: ({ text }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              if (!text) return;
              setRetryNotice(null);
              bufferedDelta += text;
              flushBufferedDelta();
            },
            onDone: ({ message }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              sawTerminalCallback = true;
              flushBufferedDelta();
              setRetryNotice(null);
              setMessages((prev) =>
                prev.map((m) => (m.id === currentAssistantId ? message : m))
              );
              maybeAutoSpeakNewMessage(message);
              void loadConversations(searchQuery);
            },
            onError: ({ message, partial_content }) => {
              if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
              sawTerminalCallback = true;
              flushBufferedDelta();
              setRetryNotice(null);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === currentAssistantId
                    ? {
                        ...m,
                        content: partial_content || m.content,
                        status: 'error',
                        metadata: { ...m.metadata, error_message: message },
                      }
                    : m
                )
              );
            },
          },
          controller.signal
        );

        flushBufferedDelta();
        if (streamSeqRef.current !== myStreamSeq) return;
        if (controller.signal.aborted) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === currentAssistantId && m.status === 'streaming'
                ? { ...m, status: 'stopped' }
                : m
            )
          );
        } else if (!sawTerminalCallback) {
          const incompleteMsg =
            'Response stream ended unexpectedly before completion. Click Retry to continue.';
          setBannerError(incompleteMsg);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === currentAssistantId && m.status === 'streaming'
                ? {
                    ...m,
                    status: 'error',
                    metadata: { ...m.metadata, error_message: incompleteMsg },
                  }
                : m
            )
          );
        }
      } catch (err) {
        flushBufferedDelta();
        if (streamSeqRef.current !== myStreamSeq) return;
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === currentAssistantId && m.status === 'streaming'
                ? { ...m, status: 'stopped' }
                : m
            )
          );
        } else {
          const msgText = formatNetworkError(err, 'Failed to edit message.');
          setBannerError(msgText);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === currentAssistantId
                ? {
                    ...m,
                    status: 'error',
                    metadata: { ...m.metadata, error_message: msgText },
                  }
                : m
            )
          );
          if (err instanceof ApiError && err.status === 401) {
            void handleExpiredSession();
          }
        }
      } finally {
        if (abortControllerRef.current === controller) {
          setIsStreaming(false);
          setRetryNotice(null);
          abortControllerRef.current = null;
          activeStreamRef.current = null;
        }
      }
    },
    [
      token,
      activeConversationId,
      isStreaming,
      messages,
      session?.user.id,
      webSearchEnabled,
      searchQuery,
      loadConversations,
      handleExpiredSession,
      stopAndCleanupVoice,
      maybeAutoSpeakNewMessage,
    ]
  );

  // Global keyboard shortcuts: Ctrl/Cmd+K focus search, Alt+N new chat, Ctrl/Cmd+, settings, Esc stop stream
  useEffect(() => {
    if (!session) return;

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
          setMobileSidebarOpen(true);
        } else {
          setDesktopSidebarOpen(true);
        }
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
        });
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setWorkspaceMode('chat');
        handleNewChat();
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
        return;
      }

      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !settingsOpen &&
        !memoriesOpen &&
        !documentsOpen &&
        !mobileSidebarOpen &&
        isStreaming
      ) {
        e.preventDefault();
        void handleStopRef.current?.();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, settingsOpen, memoriesOpen, documentsOpen, mobileSidebarOpen, isStreaming, handleNewChat]);

  const handleDownloadChatImage = async (image: ImageRecord) => {
    if (!token) return;
    setBannerError(null);
    try {
      await downloadProtectedImage(token, image);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
        return;
      }
      setBannerError(formatNetworkError(err, 'Failed to download image.'));
    }
  };
  handleDownloadChatImageRef.current = handleDownloadChatImage;

  // 7. Streaming Send & Regenerate (F2, F3, F6) + Image Intent Routing
  const runStream = async (options: {
    content?: string;
    regenerate?: boolean;
    targetMessageId?: string;
  }) => {
    if (!token || isStreaming || abortControllerRef.current) return;
    setBannerError(null);
    setRetryNotice(null);
    setChatError(null);

    const nextSeq = ++tempIdCounterRef.current;
    const stamp = `${Date.now()}-${nextSeq}`;
    const tempUserId = `temp-user-${stamp}`;
    const tempAssistantId = `temp-assistant-${stamp}`;
    const nowIso = new Date().toISOString();

    let currentAssistantId = tempAssistantId;
    const currentConvIdSnapshot = activeConversationId;
    const imageFeatureEnabled = Boolean(publicConfig?.image_generation_enabled);

    let imagePromptToGenerate: string | null = null;
    let imageModelOverride: string | undefined;
    let replaceAssistantId: string | undefined;
    let precedingUnsavedUserId: string | undefined;
    let voiceMetaToSend: VoiceTranscribeResponse | null = null;

    let isPreMetaUserRetry = false;
    let sendContent = options.content;
    let sendRegenerate = Boolean(options.regenerate);
    let sendTargetMessageId = options.targetMessageId;
    let clientMessageId: string | undefined;

    if (options.regenerate) {
      if (
        options.targetMessageId &&
        voicePlaybackRef.current.messageId === options.targetMessageId
      ) {
        stopAndCleanupVoice(true);
      }
      const targetIdx = options.targetMessageId
        ? messages.findIndex((m) => m.id === options.targetMessageId)
        : messages.length - 1;
      const targetMsg = targetIdx >= 0 ? messages[targetIdx] : undefined;

      let precedingUserMsg: ChatMessage | undefined;
      const searchStart = targetIdx >= 0 ? targetIdx - 1 : messages.length - 1;
      for (let i = Math.min(searchStart, messages.length - 1); i >= 0; i -= 1) {
        if (messages[i]?.role === 'user' && messages[i]?.content?.trim()) {
          precedingUserMsg = messages[i];
          break;
        }
      }

      const targetClientMsgId =
        typeof targetMsg?.metadata?.client_message_id === 'string'
          ? targetMsg.metadata.client_message_id
          : typeof precedingUserMsg?.metadata?.client_message_id === 'string'
          ? precedingUserMsg.metadata.client_message_id
          : undefined;

      const hasImageMeta = Boolean(
        targetMsg?.metadata?.generated_image || targetMsg?.metadata?.image_generation
      );
      const userPromptText = precedingUserMsg?.content?.trim() || '';
      if (
        imageFeatureEnabled &&
        (hasImageMeta || (userPromptText && detectImageGenerationIntent(userPromptText)))
      ) {
        imagePromptToGenerate =
          targetMsg?.metadata?.generated_image?.prompt ||
          targetMsg?.metadata?.image_generation?.prompt ||
          userPromptText;
        imageModelOverride = targetMsg?.metadata?.generated_image?.model || undefined;
        if (precedingUserMsg?.id.startsWith('temp-user-')) {
          precedingUnsavedUserId = precedingUserMsg.id;
        } else if (targetMsg && !targetMsg.id.startsWith('temp-assistant-')) {
          replaceAssistantId = targetMsg.id;
        }
      } else if (precedingUserMsg?.id.startsWith('temp-user-')) {
        isPreMetaUserRetry = true;
        sendRegenerate = false;
        sendContent = precedingUserMsg.content;
        sendTargetMessageId = undefined;
        clientMessageId = targetClientMsgId || createClientMessageId();
        voiceMetaToSend = voiceRetryContextRef.current.get(clientMessageId) || null;
      } else if (targetMsg?.id.startsWith('temp-assistant-')) {
        const savedTargetId = retryTargetIdMapRef.current.get(targetMsg.id);
        sendTargetMessageId = savedTargetId;
        if (savedTargetId) {
          retryTargetIdMapRef.current.set(tempAssistantId, savedTargetId);
        }
        clientMessageId = targetClientMsgId || createClientMessageId();
      } else if (targetMsg && !targetMsg.id.startsWith('temp-assistant-')) {
        retryTargetIdMapRef.current.set(tempAssistantId, targetMsg.id);
        sendTargetMessageId = targetMsg.id;
      }

      setMessages((prev) => {
        const idx = options.targetMessageId
          ? prev.findIndex((m) => m.id === options.targetMessageId)
          : prev.length - 1;
        const sliced = idx >= 0 && prev[idx]?.role === 'assistant' ? prev.slice(0, idx) : prev;
        const baseMessages =
          isPreMetaUserRetry && precedingUserMsg
            ? sliced.map((m) =>
                m.id === precedingUserMsg.id
                  ? {
                      ...m,
                      id: tempUserId,
                      metadata: {
                        ...m.metadata,
                        ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
                      },
                      updated_at: nowIso,
                    }
                  : m
              )
            : sliced;
        return [
          ...baseMessages,
          {
            id: tempAssistantId,
            conversation_id: currentConvIdSnapshot || '',
            user_id: session?.user.id || '',
            role: 'assistant',
            content: '',
            status: 'streaming',
            model: imagePromptToGenerate
              ? imageModelOverride || publicConfig?.default_image_model || 'gemini-2.5-flash-image'
              : userSettings?.model || null,
            metadata: imagePromptToGenerate
              ? {
                  image_generation: {
                    status: 'generating',
                    prompt: imagePromptToGenerate,
                  },
                }
              : clientMessageId
              ? { client_message_id: clientMessageId }
              : {},
            created_at: nowIso,
            updated_at: nowIso,
          },
        ];
      });
    } else {
      const userContent = (options.content || '').trim();
      if (!userContent) return;
      sendContent = options.content;
      sendRegenerate = false;
      sendTargetMessageId = undefined;
      clientMessageId = createClientMessageId();
      voiceMetaToSend = pendingVoiceMeta;
      setPendingVoiceMeta(null);
      setDraft('');
      if (imageFeatureEnabled && detectImageGenerationIntent(userContent)) {
        imagePromptToGenerate = userContent;
      } else if (voiceMetaToSend) {
        voiceRetryContextRef.current.set(clientMessageId, voiceMetaToSend);
      }
      setMessages((prev) => [
        ...prev,
        {
          id: tempUserId,
          conversation_id: currentConvIdSnapshot || '',
          user_id: session?.user.id || '',
          role: 'user',
          content: userContent,
          status: 'completed',
          model: null,
          metadata: { client_message_id: clientMessageId },
          created_at: nowIso,
          updated_at: nowIso,
        },
        {
          id: tempAssistantId,
          conversation_id: currentConvIdSnapshot || '',
          user_id: session?.user.id || '',
          role: 'assistant',
          content: '',
          status: 'streaming',
          model: imagePromptToGenerate
            ? publicConfig?.default_image_model || 'gemini-2.5-flash-image'
            : userSettings?.model || null,
          metadata: imagePromptToGenerate
            ? {
                image_generation: {
                  status: 'generating',
                  prompt: imagePromptToGenerate,
                },
              }
            : { client_message_id: clientMessageId },
          created_at: nowIso,
          updated_at: nowIso,
        },
      ]);
    }

    const myStreamSeq = ++streamSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeStreamRef.current = null;
    setIsStreaming(true);

    if (imagePromptToGenerate) {
      try {
        const shouldCreateUserMsg = !options.regenerate || Boolean(precedingUnsavedUserId);
        const record = await generateImage(
          token,
          {
            prompt: imagePromptToGenerate,
            aspect_ratio: '1:1',
            conversation_id: currentConvIdSnapshot,
            model: imageModelOverride,
            save_to_chat: true,
            create_user_message: shouldCreateUserMsg,
            replace_message_id: shouldCreateUserMsg ? undefined : replaceAssistantId,
          },
          controller.signal
        );

        if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) {
          return;
        }

        const resolvedConv = record.conversation;
        if (resolvedConv) {
          setActiveConversationId(resolvedConv.id);
          setConversations((prev) => {
            const without = prev.filter((c) => c.id !== resolvedConv.id);
            return [resolvedConv, ...without];
          });
        }

        const assistantMsg: ChatMessage = record.assistant_message || {
          id: tempAssistantId,
          conversation_id: resolvedConv?.id || record.conversation_id || currentConvIdSnapshot || '',
          user_id: record.user_id,
          role: 'assistant',
          content: record.caption || '',
          status: 'completed',
          model: record.model,
          metadata: { generated_image: record },
          created_at: record.created_at,
          updated_at: record.updated_at,
        };

        setMessages((prev) =>
          prev.map((m) => {
            if (
              (m.id === tempUserId ||
                (precedingUnsavedUserId && m.id === precedingUnsavedUserId)) &&
              record.user_message
            ) {
              return record.user_message;
            }
            if (m.id === tempAssistantId) {
              return assistantMsg;
            }
            return m;
          })
        );
        void loadConversations(searchQuery);
      } catch (err) {
        if (streamSeqRef.current !== myStreamSeq) {
          return;
        }
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== tempAssistantId || m.status !== 'streaming') return m;
              const nextMetadata: ChatMessage['metadata'] = { ...(m.metadata || {}) };
              if (nextMetadata.image_generation?.status === 'generating') {
                delete nextMetadata.image_generation;
              }
              return { ...m, status: 'stopped', metadata: nextMetadata };
            })
          );
          return;
        }
        const msgText =
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Image generation failed.';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  status: 'error',
                  metadata: {
                    image_generation: {
                      status: 'error',
                      prompt: imagePromptToGenerate || '',
                      error: msgText,
                    },
                    error_message: msgText,
                  },
                }
              : m
          )
        );
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
          return;
        }
      } finally {
        if (abortControllerRef.current === controller) {
          setIsStreaming(false);
          abortControllerRef.current = null;
          activeStreamRef.current = null;
        }
      }
      return;
    }

    let bufferedDelta = '';
    let firstDeltaFlushed = false;
    let sawTerminalCallback = false;
    let deltaRafId: number | null = null;
    let deltaTimeoutId: ReturnType<typeof setTimeout> | null = null;

    const clearDeltaTimers = () => {
      if (deltaRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(deltaRafId);
        deltaRafId = null;
      }
      if (deltaTimeoutId !== null) {
        clearTimeout(deltaTimeoutId);
        deltaTimeoutId = null;
      }
    };

    const flushBufferedDelta = () => {
      clearDeltaTimers();
      if (!bufferedDelta || streamSeqRef.current !== myStreamSeq) return;
      const chunk = bufferedDelta;
      bufferedDelta = '';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === currentAssistantId ? { ...m, content: m.content + chunk } : m
        )
      );
    };

    try {
      await streamChat(
        token,
        {
          conversation_id: currentConvIdSnapshot,
          content: sendContent,
          regenerate: sendRegenerate ? true : undefined,
          target_message_id: sendTargetMessageId,
          ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
          web_search:
            (userSettings?.features || publicConfig?.features || DEFAULT_FEATURES).web_search
              ? webSearchEnabled
              : undefined,
          ...(voiceMetaToSend
            ? {
                voice_mode: true,
                ...(userSettings?.voice_language
                  ? { voice_language: userSettings.voice_language }
                  : {}),
                ...(voiceMetaToSend.language_code
                  ? { stt_language_code: voiceMetaToSend.language_code }
                  : {}),
                ...(typeof voiceMetaToSend.language_probability === 'number'
                  ? { stt_language_probability: voiceMetaToSend.language_probability }
                  : {}),
              }
            : {}),
        },
        {
          onMeta: ({ conversation, user_message, assistant_message }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            if (clientMessageId) {
              voiceRetryContextRef.current.delete(clientMessageId);
            }
            retryTargetIdMapRef.current.delete(tempAssistantId);
            currentAssistantId = assistant_message.id;
            activeStreamRef.current = {
              conversationId: conversation.id,
              messageId: assistant_message.id,
            };
            setActiveConversationId(conversation.id);
            setConversations((prev) => {
              const without = prev.filter((c) => c.id !== conversation.id);
              return [conversation, ...without];
            });
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id === tempUserId && user_message) return user_message;
                if (m.id === tempAssistantId) return assistant_message;
                return m;
              })
            );
          },
          onRetry: ({ attempt, max_attempts, reason, model }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            if (reason === 'model_fallback' && model) {
              setRetryNotice(`Switching to fast model ${model}...`);
              return;
            }
            setRetryNotice(`Rate limited — retrying (${attempt}/${max_attempts})...`);
          },
          onSearchStatus: ({ status, message, queries, sources }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId
                  ? {
                      ...m,
                      metadata: {
                        ...m.metadata,
                        web_search: {
                          status,
                          queries: queries ?? m.metadata?.web_search?.queries,
                          sources: sources ?? m.metadata?.web_search?.sources,
                          error:
                            status === 'unavailable' || status === 'quota_exhausted'
                              ? message
                              : undefined,
                        },
                      },
                    }
                  : m
              )
            );
          },
          onDocumentCitations: ({ citations }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId
                  ? {
                      ...m,
                      metadata: {
                        ...m.metadata,
                        document_citations: citations,
                      },
                    }
                  : m
              )
            );
          },
          onImageStatus: ({ status, image }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId
                  ? {
                      ...m,
                      metadata: {
                        ...m.metadata,
                        image_generation:
                          status === 'generating'
                            ? {
                                status: 'generating',
                                prompt: sendContent || '',
                              }
                            : undefined,
                        generated_image: image ?? m.metadata?.generated_image,
                      },
                    }
                  : m
              )
            );
          },
          onDelta: ({ text }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            if (!text) return;
            setRetryNotice(null);
            bufferedDelta += text;
            if (!firstDeltaFlushed || typeof requestAnimationFrame !== 'function') {
              firstDeltaFlushed = true;
              flushBufferedDelta();
              return;
            }
            if (typeof document !== 'undefined' && document.hidden) {
              if (deltaRafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(deltaRafId);
                deltaRafId = null;
              }
              if (deltaTimeoutId === null) {
                deltaTimeoutId = setTimeout(() => {
                  deltaTimeoutId = null;
                  flushBufferedDelta();
                }, 50);
              }
              return;
            }
            if (deltaRafId === null) {
              deltaRafId = requestAnimationFrame(() => {
                deltaRafId = null;
                flushBufferedDelta();
              });
            }
            if (deltaTimeoutId === null) {
              deltaTimeoutId = setTimeout(() => {
                deltaTimeoutId = null;
                flushBufferedDelta();
              }, 80);
            }
          },
          onDone: ({ message }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            sawTerminalCallback = true;
            if (clientMessageId) {
              voiceRetryContextRef.current.delete(clientMessageId);
            }
            retryTargetIdMapRef.current.delete(tempAssistantId);
            flushBufferedDelta();
            setRetryNotice(null);
            setMessages((prev) =>
              prev.map((m) => (m.id === currentAssistantId ? message : m))
            );
            maybeAutoSpeakNewMessage(message);
            void loadConversations(searchQuery);
          },
          onError: ({ message, partial_content }) => {
            if (controller.signal.aborted || streamSeqRef.current !== myStreamSeq) return;
            sawTerminalCallback = true;
            flushBufferedDelta();
            setRetryNotice(null);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId
                  ? {
                      ...m,
                      content: partial_content || m.content,
                      status: 'error',
                      metadata: { ...m.metadata, error_message: message },
                    }
                  : m
              )
            );
          },
        },
        controller.signal
      );

      flushBufferedDelta();
      if (streamSeqRef.current !== myStreamSeq) {
        return;
      }
      if (controller.signal.aborted) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId && m.status === 'streaming'
              ? { ...m, status: 'stopped' }
              : m
          )
        );
      } else if (!sawTerminalCallback) {
        const incompleteMsg =
          'Response stream ended unexpectedly before completion. Click Retry to continue.';
        setBannerError(incompleteMsg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId && m.status === 'streaming'
              ? {
                  ...m,
                  status: 'error',
                  metadata: { ...m.metadata, error_message: incompleteMsg },
                }
              : m
          )
        );
      }
    } catch (err) {
      flushBufferedDelta();
      if (streamSeqRef.current !== myStreamSeq) {
        return;
      }
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId && m.status === 'streaming'
              ? { ...m, status: 'stopped' }
              : m
          )
        );
      } else {
        const msgText = formatNetworkError(err, 'Failed to send message.');
        setBannerError(msgText);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId
              ? {
                  ...m,
                  status: 'error',
                  metadata: { ...m.metadata, error_message: msgText },
                }
              : m
          )
        );
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
          return;
        }
      }
    } finally {
      clearDeltaTimers();
      if (abortControllerRef.current === controller) {
        setIsStreaming(false);
        setRetryNotice(null);
        abortControllerRef.current = null;
        activeStreamRef.current = null;
      }
    }
  };
  runStreamRef.current = runStream;

  const handleStop = async () => {
    const active = activeStreamRef.current;
    const controller = abortControllerRef.current;
    if (!controller && !active) return;
    activeStreamRef.current = null;
    controller?.abort();
    if (token && active) {
      try {
        const saved = await stopChatStream(token, active.conversationId, active.messageId);
        if (activeConversationIdRef.current !== active.conversationId) {
          return;
        }
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== saved.message_id) return m;
            if (m.status === 'completed' || m.status === 'error') return m;
            const nextStatus =
              saved.status === 'completed' || saved.status === 'error'
                ? saved.status
                : 'stopped';
            return { ...m, content: saved.content || m.content, status: nextStatus };
          })
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        // Local abort already marks partial response as stopped
      }
    }
  };
  handleStopRef.current = handleStop;

  if (authLoading) {
    return (
      <div className="relative min-h-dvh flex items-center justify-center overflow-hidden px-[max(1rem,env(safe-area-inset-left))] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] z-obsidian-backdrop text-[var(--z-text-secondary)]">
        <div aria-hidden="true" className="z-light-glass-orbs" />
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-ambient-grid" />
        <CustomCursor enabled={customCursorEnabled} />
        {isDark ? (
          <SnowfallEffect enabled={winterSnowfallEnabled} />
        ) : (
          <ChampagneRippleEffect enabled={winterSnowfallEnabled} />
        )}
        <div className="relative z-10 flex flex-col items-center gap-4 text-sm font-medium z-fade-up motion-reduce:animate-none">
          <BrandMark size="lg" glow />
          <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full border border-[var(--z-border)] bg-[var(--glass-bg-strong)] shadow-[var(--z-shadow-card)]">
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
            <span className="text-[var(--z-text-primary)] tracking-[0.01em]">Initializing Z Workspace...</span>
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <>
        <CustomCursor enabled={customCursorEnabled} />
        {isDark ? (
          <SnowfallEffect enabled={winterSnowfallEnabled} />
        ) : (
          <ChampagneRippleEffect enabled={winterSnowfallEnabled} />
        )}
        <AuthScreen
          theme={theme}
          isDark={isDark}
          onToggleTheme={handleToggleTheme}
          sessionNotice={authNotice}
        />
      </>
    );
  }

  const activeConversation = conversations.find((c) => c.id === activeConversationId);
  const features = userSettings?.features || publicConfig?.features || DEFAULT_FEATURES;
  const imageGenerationEnabled = Boolean(publicConfig?.image_generation_enabled);
  const activeModelLabel = userSettings?.model || publicConfig?.default_model || 'Model';
  const activeProviderId = userSettings?.provider || publicConfig?.default_provider;
  const activeProviderInfo =
    publicConfig?.providers?.find((p) => p.id === activeProviderId) || publicConfig?.providers?.[0];
  const availableModels =
    activeProviderInfo?.models?.length
      ? activeProviderInfo.models
      : activeModelLabel
      ? [activeModelLabel]
      : [];

  return (
    <div className="relative flex h-dvh overflow-hidden z-obsidian-backdrop text-[var(--z-text-primary)]">
      <div aria-hidden="true" className="z-light-glass-orbs" />
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-ambient-grid" />
      <CustomCursor enabled={customCursorEnabled} />
      {isDark ? (
        <SnowfallEffect enabled={winterSnowfallEnabled} />
      ) : (
        <ChampagneRippleEffect enabled={winterSnowfallEnabled} />
      )}

      <Sidebar
        isOpen={mobileSidebarOpen}
        desktopOpen={desktopSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onCollapseDesktop={() => setDesktopSidebarOpen((prev) => !prev)}
        conversations={conversations}
        activeConversationId={activeConversationId}
        loading={convsLoading}
        error={convsError}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onRetryLoad={() => void loadConversations(searchQuery)}
        onNewChat={() => {
          setWorkspaceMode('chat');
          handleNewChat();
        }}
        onSelectConversation={(id) => void selectConversation(id)}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        userEmail={session.user.email ?? null}
        displayName={userSettings?.display_name ?? oauthName ?? null}
        avatarUrl={userSettings?.avatar_url ?? oauthAvatar ?? null}
        isDark={isDark}
        onToggleTheme={() => void handleToggleTheme()}
        onOpenSettings={() => setSettingsOpen(true)}
        onSignOut={() => void handleSignOut()}
        imageGenerationEnabled={imageGenerationEnabled}
        workspaceMode={workspaceMode}
        onSelectWorkspaceMode={setWorkspaceMode}
        features={features}
        hasMoreConversations={hasMoreConvs}
        loadingMoreConversations={loadingMoreConvs}
        onLoadMoreConversations={() => void loadConversations(searchQuery, { append: true })}
        onOpenMemories={() => setMemoriesOpen(true)}
        onOpenDocuments={() => setDocumentsOpen(true)}
        canExportActiveConversation={Boolean(activeConversation && messages.length > 0)}
        onExportActiveConversation={handleExportActiveConversation}
        searchInputRef={searchInputRef}
      />

      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Slim Understated Floating Glass Header */}
        <div className="pointer-events-none absolute top-0 inset-x-0 z-30 flex flex-col">
          <header className="pointer-events-auto z-glass-header pt-[env(safe-area-inset-top)]">
            <div className="h-[54px] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] sm:px-6 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 sm:gap-2.5 flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(true)}
                  aria-label="Open sidebar"
                  className="lg:hidden shrink-0 inline-flex items-center justify-center w-10 h-10 -ml-1 rounded-xl border border-transparent hover:border-[var(--z-border)] text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-all motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Menu className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopSidebarOpen((prev) => !prev)}
                  aria-label={desktopSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
                  title={desktopSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
                  className="hidden lg:inline-flex shrink-0 items-center justify-center w-8 h-8 rounded-xl border border-transparent hover:border-[var(--z-border)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  {desktopSidebarOpen ? (
                    <PanelLeftClose className="w-4 h-4" />
                  ) : (
                    <PanelLeftOpen className="w-4 h-4" />
                  )}
                </button>

                <div className="flex items-center gap-2 min-w-0">
                  {isStreaming && (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none"
                    />
                  )}
                  <h1 className="text-[13.5px] sm:text-sm font-medium tracking-[-0.01em] truncate text-[var(--z-text-primary)]">
                    {workspaceMode === 'images' ? 'Image Studio' : activeConversation?.title || 'New Chat'}
                  </h1>
                  {isStreaming && (
                    <span className="hidden sm:inline text-[11px] text-[var(--z-text-muted)] tracking-[0.02em] shrink-0">
                      Thinking...
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {imageGenerationEnabled && (
                  <button
                    type="button"
                    onClick={() => setWorkspaceMode(workspaceMode === 'images' ? 'chat' : 'images')}
                    aria-label={workspaceMode === 'images' ? 'Back to chat' : 'Open Image Studio'}
                    title={workspaceMode === 'images' ? 'Back to chat' : 'Image Studio'}
                    className={`inline-flex items-center justify-center gap-1.5 min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 sm:px-2.5 sm:py-1.5 rounded-xl border text-xs font-medium transition-all motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                      workspaceMode === 'images'
                        ? 'bg-[var(--z-accent-soft)] border-[var(--z-border-strong)] text-[var(--z-text-primary)]'
                        : 'border-transparent text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)]'
                    }`}
                  >
                    {workspaceMode === 'images' ? (
                      <>
                        <MessageSquare className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                        <span className="hidden sm:inline">Chat</span>
                      </>
                    ) : (
                      <>
                        <ImageIcon className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                        <span className="hidden sm:inline">Images</span>
                      </>
                    )}
                  </button>
                )}

                {!desktopSidebarOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setWorkspaceMode('chat');
                      handleNewChat();
                    }}
                    aria-label="Start new chat"
                    title="New Chat"
                    className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-accent-soft)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-border-strong)] text-xs font-medium text-[var(--z-text-primary)] transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <SquarePen className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span>New Chat</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceMode('chat');
                    handleNewChat();
                  }}
                  aria-label="New chat"
                  title="New Chat"
                  className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] text-[var(--z-text-primary)] transition-all motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <SquarePen className="w-4 h-4 text-[var(--z-accent)]" />
                </button>

                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label="Model and system settings"
                  title="Model and system settings"
                  className="inline-flex items-center gap-1.5 min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 px-2 sm:px-2.5 py-1.5 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] transition-all motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
                  <span className="hidden sm:inline max-w-[140px] truncate font-mono text-[11px] text-[var(--z-text-secondary)]">
                    {activeModelLabel}
                  </span>
                </button>
              </div>
            </div>
          </header>

          {bannerError && (
            <div
              role="alert"
              className="pointer-events-auto z-glass-header px-4 py-2 border-b border-[var(--z-border-strong)] text-xs text-[var(--z-text-primary)] flex items-center justify-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-[var(--z-accent)]" />
              <span className="truncate">{bannerError}</span>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                aria-label="Dismiss error banner"
                className="p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <main className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
          {workspaceMode === 'images' && imageGenerationEnabled && token ? (
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center">
                  <Loader2 className="w-5 h-5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                </div>
              }
            >
              <ImageStudio
                token={token}
                publicConfig={publicConfig}
                activeConversationId={activeConversationId}
                initialEditImage={editSeedImage}
                onClearInitialEdit={clearEditSeedImage}
                initialUploadFile={editSeedFile}
                onClearInitialUpload={clearEditSeedFile}
                onSessionExpired={() => void handleExpiredSession()}
              />
            </Suspense>
          ) : (
            <>
              <MessageList
                messages={messages}
                loading={chatLoading}
                error={chatError}
                isStreaming={isStreaming}
                retryNotice={retryNotice}
                onRetryLoad={() => {
                  if (activeConversationId) void selectConversation(activeConversationId);
                }}
                onSelectPrompt={handleSelectStarterPrompt}
                onRegenerate={handleRegenerateMessage}
                onEditMessage={handleEditMessage}
                onSaveEditMessage={handleSaveEditMessage}
                onEditImage={handleEditChatImage}
                onDownloadImage={handleDownloadMessageImage}
                feedbackEnabled={features.feedback}
                feedbackByMessageId={feedbackByMessageId}
                onSubmitFeedback={handleSubmitFeedback}
                voiceEnabled={features.voice && (userSettings?.voice_enabled ?? true)}
                voicePlayback={voicePlayback}
                onPlayVoice={handlePlayMessageVoice}
                onPauseVoice={handlePauseVoice}
                onResumeVoice={handleResumeMessageVoice}
                onStopVoice={handleStopVoice}
                onFallbackBrowserVoice={handleFallbackBrowserVoice}
              />

              <Composer
                value={draft}
                onChange={handleDraftChange}
                onSend={() => void runStream({ content: draft })}
                onStop={() => void handleStop()}
                isStreaming={isStreaming}
                disabled={chatLoading}
                features={features}
                webSearchEnabled={webSearchEnabled}
                onToggleWebSearch={() => void handleToggleWebSearch()}
                imageGenerationEnabled={imageGenerationEnabled}
                onUploadImage={(file) => {
                  setEditSeedFile(file);
                  setWorkspaceMode('images');
                }}
                models={availableModels}
                selectedModel={activeModelLabel}
                onSelectModel={(m) => void handleModelSelect(m)}
                voiceLanguage={userSettings?.voice_language}
                onTranscribeVoice={handleTranscribeVoice}
                onVoiceTranscribed={setPendingVoiceMeta}
              />
            </>
          )}
        </main>
      </div>

      <Suspense fallback={null}>
        {settingsOpen && (
          <SettingsModal
            isOpen={settingsOpen}
            onClose={() => {
              stopPreviewVoice(true);
              setSettingsOpen(false);
            }}
            publicConfig={publicConfig}
            settings={userSettings}
            loading={settingsLoading}
            error={settingsError}
            onRetryLoad={() => void loadSettings()}
            onSave={handleSaveSettings}
            onThemeChange={setTheme}
            winterSnowfallEnabled={winterSnowfallEnabled}
            onToggleWinterSnowfall={handleToggleWinterSnowfall}
            customCursorEnabled={customCursorEnabled}
            onToggleCustomCursor={handleToggleCustomCursor}
            voiceOptions={voiceCatalog}
            voicePreviewStatus={voicePreviewStatus}
            voicePreviewError={voicePreviewError}
            onPreviewVoice={handlePreviewVoice}
            onStopPreviewVoice={() => stopPreviewVoice(true)}
            userEmail={session.user.email ?? null}
            avatarUrl={userSettings?.avatar_url ?? oauthAvatar ?? null}
            onOpenMemories={() => setMemoriesOpen(true)}
            onExportAccountData={handleExportAccountData}
            onDeleteAccount={handleDeleteAccount}
            onSignOut={() => void handleSignOut()}
          />
        )}
        {memoriesOpen && (
          <MemoriesModal
            isOpen={memoriesOpen}
            onClose={() => setMemoriesOpen(false)}
            memories={memories}
            loading={memoriesLoading}
            error={memoriesError}
            memoryEnabled={userSettings?.memory_enabled ?? true}
            onToggleEnabled={handleToggleMemoryEnabled}
            onRetryLoad={() => void loadMemories()}
            onAddMemory={handleAddMemory}
            onUpdateMemory={handleUpdateMemory}
            onDeleteMemory={handleDeleteMemory}
          />
        )}
        {documentsOpen && (
          <DocumentsModal
            isOpen={documentsOpen}
            onClose={() => setDocumentsOpen(false)}
            documents={documents}
            loading={documentsLoading}
            error={documentsError}
            onRetryLoad={() => void loadDocuments()}
            onUploadDocument={handleUploadDocument}
            onDeleteDocument={handleDeleteDocument}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
