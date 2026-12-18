export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
  detail?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ThemeMode = 'system' | 'light' | 'dark';

export interface HealthResponse {
  status: 'ok';
  app: string;
  version: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
}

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

export interface PublicConfig {
  app_name: string;
  default_provider: string;
  default_model: string;
  default_temperature: number;
  default_max_tokens: number;
  default_system_prompt: string;
  providers: PublicProviderInfo[];
  features: FeatureFlags;
  image_generation_enabled: boolean;
  default_image_model: string;
  image_models: string[];
  image_aspect_ratios: string[];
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

export interface ImageGeneratePayload {
  prompt: string;
  aspect_ratio?: ImageAspectRatio;
  conversation_id?: string | null;
  model?: string;
  save_to_chat?: boolean;
  create_user_message?: boolean;
  replace_message_id?: string | null;
}

export interface NativeUploadFile {
  uri: string;
  name: string;
  type: string;
}

export interface ImageEditPayload {
  prompt: string;
  aspect_ratio?: ImageAspectRatio;
  conversation_id?: string | null;
  source_image_id?: string | null;
  model?: string;
  file?: NativeUploadFile | null;
}

export interface ImageEditResponse {
  image: ImageRecord;
  source_image: ImageRecord | null;
  original_image: ImageRecord | null;
}

export interface ImageHistoryResponse {
  images: ImageRecord[];
}

export interface UserModelSettings {
  provider?: string | null;
  model?: string | null;
  temperature?: number | null;
  max_tokens?: number | null;
  system_prompt?: string | null;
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
  features: FeatureFlags;
}

export interface UpdateSettingsPayload {
  display_name?: string | null;
  avatar_url?: string | null;
  theme?: ThemeMode;
  provider?: string;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  system_prompt?: string;
  web_search_enabled?: boolean;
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

export type WebSearchStatus =
  | 'searching'
  | 'grounded'
  | 'direct'
  | 'unavailable'
  | 'quota_exhausted';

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
    error_code?: string;
    error_message?: string;
  };
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail {
  conversation: Conversation;
  messages: ChatMessage[];
}

export interface ChatStreamPayload {
  conversation_id?: string | null;
  content?: string;
  regenerate?: boolean;
  target_message_id?: string;
  web_search?: boolean;
  model_overrides?: UserModelSettings;
}

export interface ChatStopResponse {
  message_id: string;
  status: MessageStatus;
  content: string;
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
  model_id: string;
}

export interface VoiceSynthesizePayload {
  text: string;
  voice_id?: string | null;
  model_id?: string | null;
  language_code?: string | null;
}
