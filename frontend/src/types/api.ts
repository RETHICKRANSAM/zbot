export type ThemeMode = 'system' | 'light' | 'dark';

export interface FeatureFlags {
  memory: boolean;
  documents: boolean;
  feedback: boolean;
  web_search: boolean;
  voice: boolean;
  export: boolean;
}

export interface PublicProviderInfo {
  id: string;
  label: string;
  models: string[];
}

export type VoiceLanguagePreference = 'auto' | 'english' | 'tamil' | 'tanglish';

export interface VoiceOption {
  id: string;
  name: string;
  accent: string;
  gender?: string | null;
  category: string;
  description: string;
  recommended_for: string;
}

export interface VoiceCatalogResponse {
  default_voice_id: string;
  voices: VoiceOption[];
}

export interface PublicConfig {
  app_name: string;
  default_provider: string;
  default_model: string;
  default_temperature: number;
  default_max_tokens: number;
  default_system_prompt: string;
  providers: PublicProviderInfo[];
  features: FeatureFlags;
  image_generation_enabled?: boolean;
  default_image_model?: string;
  image_models?: string[];
  image_aspect_ratios?: string[];
  default_voice_id?: string;
  default_voice_language?: VoiceLanguagePreference;
  default_voice_speed?: number;
  voice_languages?: string[];
  voice_options?: VoiceOption[];
}

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
export type ImageType = 'generated' | 'uploaded' | 'edited';

export interface ImageRecord {
  id: string;
  user_id: string;
  conversation_id: string | null;
  parent_image_id: string | null;
  original_image_id: string | null;
  prompt: string;
  model: string;
  image_type: ImageType;
  aspect_ratio: string;
  mime_type: string;
  storage_path: string;
  signed_url: string;
  download_url: string;
  caption?: string | null;
  created_at: string;
  updated_at: string;
  conversation?: Conversation | null;
  user_message?: ChatMessage | null;
  assistant_message?: ChatMessage | null;
}

export interface ImageGenerationStatusMetadata {
  status: 'generating' | 'error';
  prompt: string;
  error?: string;
}

export interface ImageEditResponse {
  image: ImageRecord;
  source_image: ImageRecord | null;
  original_image: ImageRecord | null;
}

export interface ImageHistoryResponse {
  images: ImageRecord[];
}

export interface UserSettings {
  id: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  theme: ThemeMode;
  provider: string;
  model: string;
  temperature: number;
  max_tokens: number;
  system_prompt: string;
  web_search_enabled: boolean;
  voice_enabled?: boolean;
  voice_id?: string;
  voice_language?: VoiceLanguagePreference;
  voice_speed?: number;
  voice_auto_detect?: boolean;
  features: FeatureFlags;
}

export interface UpdateSettingsPayload {
  display_name?: string;
  avatar_url?: string;
  theme?: ThemeMode;
  provider?: string;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  system_prompt?: string;
  web_search_enabled?: boolean;
  voice_enabled?: boolean;
  voice_id?: string;
  voice_language?: VoiceLanguagePreference;
  voice_speed?: number;
  voice_auto_detect?: boolean;
}

export interface ChatStreamRequest {
  conversation_id?: string | null;
  content?: string;
  regenerate?: boolean;
  target_message_id?: string;
  client_message_id?: string;
  web_search?: boolean;
  voice_mode?: boolean;
  voice_language?: VoiceLanguagePreference;
  stt_language_code?: string;
  stt_language_probability?: number;
}

export interface ChatResponse {
  conversation: Conversation;
  user_message: ChatMessage | null;
  assistant_message: ChatMessage;
}

export interface Conversation {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'streaming' | 'completed' | 'stopped' | 'error';

export type WebSearchStatus = 'searching' | 'grounded' | 'direct' | 'unavailable' | 'quota_exhausted';

export interface WebSearchSource {
  title: string;
  uri: string;
  domain?: string;
}

export interface WebSearchMetadata {
  status: WebSearchStatus;
  queries?: string[];
  sources?: WebSearchSource[];
  error?: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  user_id: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  model: string | null;
  metadata: Record<string, unknown> & {
    web_search?: WebSearchMetadata;
    generated_image?: ImageRecord;
    image_generation?: ImageGenerationStatusMetadata;
    error_message?: string;
  };
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail {
  conversation: Conversation;
  messages: ChatMessage[];
}

export interface StreamCallbacks {
  onMeta: (payload: {
    conversation: Conversation;
    user_message: ChatMessage | null;
    assistant_message: ChatMessage;
  }) => void;
  onRetry: (payload: {
    attempt: number;
    max_attempts: number;
    retry_after: number;
    reason: string;
    model?: string;
  }) => void;
  onSearchStatus?: (payload: {
    message_id: string;
    status: WebSearchStatus;
    message?: string;
    queries?: string[];
    sources?: WebSearchSource[];
  }) => void;
  onImageStatus?: (payload: {
    message_id: string;
    status: 'generating' | 'completed';
    message?: string;
    image?: ImageRecord;
  }) => void;
  onDelta: (payload: { message_id: string; text: string }) => void;
  onDone: (payload: { message: ChatMessage; status: MessageStatus }) => void;
  onError: (payload: {
    code: string;
    message: string;
    message_id?: string;
    partial_content?: string;
  }) => void;
}

export interface VoiceTranscribeResponse {
  text: string;
  language_code?: string | null;
  language_probability?: number | null;
  audio_duration_secs?: number | null;
  model_id?: string;
  detected_style?: string | null;
  detected_languages?: string[];
  speech_detected?: boolean;
}

export interface VoiceSynthesizePayload {
  text: string;
  voice_id?: string | null;
  model_id?: string | null;
  language_code?: string | null;
  voice_language?: VoiceLanguagePreference | null;
  speed?: number | null;
}

export interface VoicePreviewPayload {
  voice_id?: string | null;
  voice_language?: VoiceLanguagePreference | null;
  speed?: number | null;
}

export type VoicePlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type VoicePreviewStatus = 'idle' | 'loading' | 'playing' | 'error';

export interface VoicePlaybackState {
  messageId: string | null;
  status: VoicePlaybackStatus;
  error?: string | null;
}
