import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  AlertCircle,
  Image as ImageIcon,
  Loader2,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/BrandMark';
import { Composer } from './components/Composer';
import { ImageStudio } from './components/ImageStudio';
import { MessageList } from './components/MessageList';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { hasSavedThemePreference, useTheme } from './hooks/useTheme';
import {
  ApiError,
  deleteConversation,
  downloadProtectedImage,
  fetchPublicConfig,
  fetchSettings,
  generateImage,
  getConversationDetail,
  listConversations,
  renameConversation,
  stopChatStream,
  streamChat,
  synthesizeVoice,
  transcribeVoice,
  updateSettings,
} from './lib/api';
import { detectImageGenerationIntent } from './lib/imageIntent';
import { supabase } from './lib/supabase';
import type {
  ChatMessage,
  Conversation,
  FeatureFlags,
  ImageRecord,
  PublicConfig,
  ThemeMode,
  UpdateSettingsPayload,
  UserSettings,
  VoicePlaybackState,
} from './types/api';

const DEFAULT_FEATURES: FeatureFlags = {
  memory: false,
  documents: false,
  feedback: false,
  web_search: false,
  voice: false,
  export: false,
};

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
  const [workspaceMode, setWorkspaceMode] = useState<'chat' | 'images'>('chat');
  const [editSeedImage, setEditSeedImage] = useState<ImageRecord | null>(null);
  const [editSeedFile, setEditSeedFile] = useState<File | null>(null);
  const clearEditSeedImage = useCallback(() => setEditSeedImage(null), []);
  const clearEditSeedFile = useCallback(() => setEditSeedFile(null), []);

  // Conversations list state
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [convsLoading, setConvsLoading] = useState(false);
  const [convsError, setConvsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Active chat state
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Composer & streaming state
  const [draft, setDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [webSearchEnabled, setWebSearchEnabled] = useState(true);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamRef = useRef<{ conversationId: string; messageId: string } | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const handlingExpiredRef = useRef(false);
  const lastRefreshAttemptRef = useRef(0);
  activeConversationIdRef.current = activeConversationId;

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
  const voiceRequestSeqRef = useRef(0);

  const stopAndCleanupVoice = useCallback((resetState = true) => {
    voiceRequestSeqRef.current += 1;
    voiceAbortControllerRef.current?.abort();
    voiceAbortControllerRef.current = null;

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

    if (resetState) {
      setVoicePlayback({ messageId: null, status: 'idle', error: null });
    }
  }, []);

  useEffect(() => {
    return () => {
      stopAndCleanupVoice(false);
    };
  }, [stopAndCleanupVoice]);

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
      abortControllerRef.current?.abort();
      stopAndCleanupVoice(true);
      setAuthNotice('Your session has expired. Please sign in again.');
      await supabase?.auth.signOut();
    } finally {
      handlingExpiredRef.current = false;
    }
  }, [stopAndCleanupVoice]);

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
        stopAndCleanupVoice(true);
        setConversations([]);
        setActiveConversationId(null);
        setMessages([]);
        setUserSettings(null);
      }
    });

    return () => {
      mounted = false;
      subscription.subscription.unsubscribe();
    };
  }, [stopAndCleanupVoice]);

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
      let data = await fetchSettings(token);
      const emailPrefix = session?.user?.email?.split('@')[0] || null;
      const syncPatch: UpdateSettingsPayload = {};
      if (oauthName && (!data.display_name || data.display_name === emailPrefix)) {
        syncPatch.display_name = oauthName;
      }
      if (oauthAvatar && !data.avatar_url) {
        syncPatch.avatar_url = oauthAvatar;
      }
      if (Object.keys(syncPatch).length > 0) {
        try {
          data = await updateSettings(token, syncPatch);
        } catch {
          // Keep fetched profile even if optional sync patch fails
        }
      }
      setUserSettings(data);
      setWebSearchEnabled(data.web_search_enabled ?? true);
      if (
        data.theme &&
        (data.theme === 'light' || data.theme === 'dark' || hasSavedThemePreference())
      ) {
        setTheme(data.theme);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleExpiredSession();
        return;
      }
      setSettingsError(err instanceof Error ? err.message : 'Failed to load settings.');
    } finally {
      setSettingsLoading(false);
    }
  }, [token, session?.user?.email, oauthName, oauthAvatar, setTheme, handleExpiredSession]);

  useEffect(() => {
    if (token) {
      void loadSettings();
    }
  }, [token, loadSettings]);

  // 4. Load conversations (with debounced search)
  const loadConversations = useCallback(
    async (q?: string) => {
      if (!token) return;
      setConvsLoading(true);
      setConvsError(null);
      try {
        const list = await listConversations(token, q);
        setConversations(list);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
          return;
        }
        setConvsError(err instanceof Error ? err.message : 'Failed to load chat history.');
      } finally {
        setConvsLoading(false);
      }
    },
    [token, handleExpiredSession]
  );

  useEffect(() => {
    if (!token) return;
    const handle = setTimeout(() => {
      void loadConversations(searchQuery);
    }, 220);
    return () => clearTimeout(handle);
  }, [token, searchQuery, loadConversations]);

  // 5. Select / load conversation messages
  const selectConversation = useCallback(
    async (conversationId: string) => {
      if (!token) return;
      if (isStreaming) {
        abortControllerRef.current?.abort();
      }
      stopAndCleanupVoice(true);
      setWorkspaceMode('chat');
      setActiveConversationId(conversationId);
      setChatLoading(true);
      setChatError(null);
      setBannerError(null);
      try {
        const detail = await getConversationDetail(token, conversationId);
        if (activeConversationIdRef.current === conversationId) {
          setMessages(detail.messages);
        }
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'Could not load conversation.');
      } finally {
        setChatLoading(false);
      }
    },
    [token, isStreaming, stopAndCleanupVoice]
  );

  const handleNewChat = useCallback(() => {
    if (isStreaming) {
      abortControllerRef.current?.abort();
    }
    stopAndCleanupVoice(true);
    setActiveConversationId(null);
    setMessages([]);
    setChatError(null);
    setBannerError(null);
    setRetryNotice(null);
  }, [isStreaming, stopAndCleanupVoice]);

  const handleRenameConversation = async (id: string, title: string) => {
    if (!token) return;
    const updated = await renameConversation(token, id, title);
    setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
  };

  const handleDeleteConversation = async (id: string) => {
    if (!token) return;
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
    abortControllerRef.current?.abort();
    stopAndCleanupVoice(true);
    setAuthNotice(null);
    await supabase?.auth.signOut();
  };

  const handleTranscribeVoice = useCallback(
    async (audioBlob: Blob, filename: string, signal: AbortSignal): Promise<string> => {
      if (!token) {
        throw new Error('Please sign in to use voice input.');
      }
      try {
        const result = await transcribeVoice(token, audioBlob, { filename, signal });
        return result.text;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
        }
        throw err;
      }
    },
    [token, handleExpiredSession]
  );

  const handlePlayVoice = useCallback(
    async (message: ChatMessage) => {
      if (!token || !message.content.trim()) return;

      stopAndCleanupVoice(false);
      const requestSeq = voiceRequestSeqRef.current;
      const controller = new AbortController();
      voiceAbortControllerRef.current = controller;
      setVoicePlayback({ messageId: message.id, status: 'loading', error: null });

      try {
        const audioBlob = await synthesizeVoice(
          token,
          { text: message.content },
          controller.signal
        );
        if (controller.signal.aborted || voiceRequestSeqRef.current !== requestSeq) {
          return;
        }

        const objectUrl = URL.createObjectURL(audioBlob);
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

        try {
          await audio.play();
        } catch (playErr) {
          if (voiceRequestSeqRef.current !== requestSeq || controller.signal.aborted) {
            return;
          }
          if (playErr instanceof DOMException && playErr.name === 'NotAllowedError') {
            setVoicePlayback({ messageId: message.id, status: 'paused', error: null });
            return;
          }
          throw playErr;
        }

        if (voiceRequestSeqRef.current === requestSeq && !controller.signal.aborted) {
          setVoicePlayback({ messageId: message.id, status: 'playing', error: null });
        }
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
        const errorMessage =
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to synthesize voice response.';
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
    [token, handleExpiredSession, stopAndCleanupVoice]
  );

  const handlePauseVoice = useCallback(() => {
    const audio = voiceAudioRef.current;
    if (!audio) return;
    audio.pause();
    setVoicePlayback((prev) =>
      prev.messageId ? { ...prev, status: 'paused', error: null } : prev
    );
  }, []);

  const handleResumeVoice = useCallback(async () => {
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
      setBannerError(err instanceof Error ? err.message : 'Failed to download image.');
    }
  };

  // 7. Streaming Send & Regenerate (F2, F3, F6) + Image Intent Routing
  const runStream = async (options: {
    content?: string;
    regenerate?: boolean;
    targetMessageId?: string;
  }) => {
    if (!token || isStreaming) return;
    setBannerError(null);
    setRetryNotice(null);
    setChatError(null);

    const tempUserId = `temp-user-${Date.now()}`;
    const tempAssistantId = `temp-assistant-${Date.now()}`;
    const nowIso = new Date().toISOString();

    let currentAssistantId = tempAssistantId;
    const currentConvIdSnapshot = activeConversationId;
    const imageFeatureEnabled = Boolean(publicConfig?.image_generation_enabled);

    let imagePromptToGenerate: string | null = null;
    let imageModelOverride: string | undefined;
    let replaceAssistantId: string | undefined;
    let precedingUnsavedUserId: string | undefined;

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
      for (let i = Math.min(targetIdx - 1, messages.length - 1); i >= 0; i -= 1) {
        if (messages[i]?.role === 'user' && messages[i]?.content?.trim()) {
          precedingUserMsg = messages[i];
          break;
        }
      }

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
      }

      setMessages((prev) => {
        const idx = options.targetMessageId
          ? prev.findIndex((m) => m.id === options.targetMessageId)
          : prev.length - 1;
        const sliced = idx >= 0 && prev[idx]?.role === 'assistant' ? prev.slice(0, idx) : prev;
        return [
          ...sliced,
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
              : {},
            created_at: nowIso,
            updated_at: nowIso,
          },
        ];
      });
    } else {
      const userContent = (options.content || '').trim();
      if (!userContent) return;
      setDraft('');
      if (imageFeatureEnabled && detectImageGenerationIntent(userContent)) {
        imagePromptToGenerate = userContent;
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
          metadata: {},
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
            : {},
          created_at: nowIso,
          updated_at: nowIso,
        },
      ]);
    }

    if (imagePromptToGenerate) {
      setIsStreaming(true);
      try {
        const shouldCreateUserMsg = !options.regenerate || Boolean(precedingUnsavedUserId);
        const record = await generateImage(token, {
          prompt: imagePromptToGenerate,
          aspect_ratio: '1:1',
          conversation_id: currentConvIdSnapshot,
          model: imageModelOverride,
          save_to_chat: true,
          create_user_message: shouldCreateUserMsg,
          replace_message_id: shouldCreateUserMsg ? undefined : replaceAssistantId,
        });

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
            if ((m.id === tempUserId || (precedingUnsavedUserId && m.id === precedingUnsavedUserId)) && record.user_message) {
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
        if (err instanceof ApiError && err.status === 401) {
          void handleExpiredSession();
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
      } finally {
        setIsStreaming(false);
      }
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeStreamRef.current = null;
    setIsStreaming(true);

    try {
      await streamChat(
        token,
        {
          conversation_id: currentConvIdSnapshot,
          content: options.content,
          regenerate: options.regenerate,
          target_message_id: options.targetMessageId,
          web_search:
            (userSettings?.features || publicConfig?.features || DEFAULT_FEATURES).web_search
              ? webSearchEnabled
              : undefined,
        },
        {
          onMeta: ({ conversation, user_message, assistant_message }) => {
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
          onRetry: ({ attempt, max_attempts }) => {
            setRetryNotice(`Rate limited — retrying (${attempt}/${max_attempts})...`);
          },
          onSearchStatus: ({ status, message, queries, sources }) => {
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
          onImageStatus: ({ status, image }) => {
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
                                prompt: options.content || '',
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
            setRetryNotice(null);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId ? { ...m, content: m.content + text } : m
              )
            );
          },
          onDone: ({ message }) => {
            setRetryNotice(null);
            setMessages((prev) =>
              prev.map((m) => (m.id === currentAssistantId ? message : m))
            );
            void loadConversations(searchQuery);
          },
          onError: ({ message, partial_content }) => {
            setRetryNotice(null);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === currentAssistantId
                  ? {
                      ...m,
                      content: partial_content ?? m.content,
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
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === currentAssistantId && m.status === 'streaming'
              ? { ...m, status: 'stopped' }
              : m
          )
        );
      } else {
        const msgText =
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to send message.';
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
      }
    } finally {
      setIsStreaming(false);
      setRetryNotice(null);
      abortControllerRef.current = null;
      activeStreamRef.current = null;
    }
  };

  const handleStop = async () => {
    const active = activeStreamRef.current;
    abortControllerRef.current?.abort();
    if (token && active) {
      try {
        const saved = await stopChatStream(token, active.conversationId, active.messageId);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === saved.message_id
              ? { ...m, content: saved.content || m.content, status: 'stopped' }
              : m
          )
        );
      } catch {
        // Local abort already marks partial response as stopped
      }
    }
  };

  if (authLoading) {
    return (
      <div className="relative min-h-screen flex items-center justify-center overflow-hidden bg-[var(--z-bg)] text-[var(--z-text-secondary)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(9,9,9,0.03),transparent_58%)] dark:bg-[radial-gradient(ellipse_at_top,rgba(200,200,200,0.06),transparent_58%)]"
        />
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-ambient-grid opacity-55 dark:opacity-70" />
        <div className="relative flex flex-col items-center gap-3.5 text-sm font-medium z-fade-up">
          <BrandMark size="lg" glow />
          <div className="z-glass-panel inline-flex items-center gap-2 px-4 py-2 rounded-full">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--z-accent)]" />
            <span className="text-[var(--z-text-primary)]">Initializing Z Workspace...</span>
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <AuthScreen
        theme={theme}
        isDark={isDark}
        onToggleTheme={handleToggleTheme}
        sessionNotice={authNotice}
      />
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
    <div className="relative flex h-screen overflow-hidden bg-[var(--z-bg)] text-[var(--z-text-primary)]">
      {/* Subtle monochrome silver top ambient lighting */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(9,9,9,0.03),transparent_58%)] dark:bg-[radial-gradient(ellipse_at_top,rgba(200,200,200,0.06),transparent_58%)]"
      />
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-ambient-grid opacity-50 dark:opacity-70" />

      <Sidebar
        isOpen={mobileSidebarOpen}
        desktopOpen={desktopSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onCollapseDesktop={() => setDesktopSidebarOpen(false)}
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
      />

      <div className="relative flex-1 flex flex-col min-w-0 h-full">
        {/* Top Translucent Glass Header */}
        <header className="h-14 shrink-0 px-4 sm:px-6 border-b border-[var(--z-border)] flex items-center justify-between gap-3 bg-[var(--z-surface)] backdrop-blur-[24px] z-10">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open sidebar"
              className="lg:hidden p-2 rounded-xl text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setDesktopSidebarOpen((prev) => !prev)}
              aria-label={desktopSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              title={desktopSidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              className="hidden lg:inline-flex p-2 rounded-xl text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              {desktopSidebarOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>

            {!desktopSidebarOpen && <BrandMark size="xs" className="hidden lg:inline-flex" />}

            <div className="flex items-center gap-2 min-w-0">
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 transition-all ${
                  isStreaming
                    ? 'bg-[var(--z-highlight)] animate-pulse shadow-[0_0_8px_var(--z-highlight)]'
                    : 'bg-[var(--z-accent)]/60'
                }`}
              />
              <h1 className="text-sm font-semibold tracking-tight truncate text-[var(--z-text-primary)]">
                {workspaceMode === 'images' ? 'Image Studio' : activeConversation?.title || 'New Chat'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {imageGenerationEnabled && (
              <div
                role="tablist"
                aria-label="Workspace mode"
                className="inline-flex p-0.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={workspaceMode === 'chat'}
                  onClick={() => setWorkspaceMode('chat')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                    workspaceMode === 'chat'
                      ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] font-semibold shadow-xs'
                      : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)]'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Chat</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={workspaceMode === 'images'}
                  onClick={() => setWorkspaceMode('images')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                    workspaceMode === 'images'
                      ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] font-semibold shadow-xs'
                      : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)]'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Images</span>
                </button>
              </div>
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
                className="z-glass-panel hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                <span>New Chat</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Model and system settings"
              className="z-glass-panel inline-flex items-center gap-2 px-3 py-1.5 rounded-xl hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span className="max-w-[140px] truncate">{activeModelLabel}</span>
            </button>
          </div>
        </header>

        {bannerError && (
          <div
            role="alert"
            className="px-4 py-2.5 bg-[var(--z-surface-elevated)] backdrop-blur-[24px] border-b border-[var(--z-border-strong)] text-xs text-[var(--z-text-primary)] flex items-center justify-center gap-2 z-10"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-[var(--z-highlight)]" />
            <span>{bannerError}</span>
          </div>
        )}

        <main className="relative flex-1 flex flex-col min-h-0">
          {workspaceMode === 'images' && imageGenerationEnabled && token ? (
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
                onSelectPrompt={(prompt) => void runStream({ content: prompt })}
                onRegenerate={(assistantMsgId) =>
                  void runStream({ regenerate: true, targetMessageId: assistantMsgId })
                }
                onEditImage={(image) => {
                  setEditSeedImage(image);
                  setWorkspaceMode('images');
                }}
                onDownloadImage={(image) => void handleDownloadChatImage(image)}
                voiceEnabled={features.voice}
                voicePlayback={voicePlayback}
                onPlayVoice={(msg) => void handlePlayVoice(msg)}
                onPauseVoice={handlePauseVoice}
                onResumeVoice={() => void handleResumeVoice()}
                onStopVoice={handleStopVoice}
              />

              <Composer
                value={draft}
                onChange={setDraft}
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
                onTranscribeVoice={handleTranscribeVoice}
              />
            </>
          )}
        </main>
      </div>

      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        publicConfig={publicConfig}
        settings={userSettings}
        loading={settingsLoading}
        error={settingsError}
        onRetryLoad={() => void loadSettings()}
        onSave={handleSaveSettings}
        onThemeChange={setTheme}
      />
    </div>
  );
}

export default App;
