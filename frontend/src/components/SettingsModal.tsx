import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Square, Volume2, X } from 'lucide-react';
import type {
  PublicConfig,
  ThemeMode,
  UpdateSettingsPayload,
  UserSettings,
  VoiceLanguagePreference,
  VoiceOption,
  VoicePreviewPayload,
  VoicePreviewStatus,
} from '../types/api';

const DEFAULT_CURATED_VOICE_ID = 'Xb7hH8MSUJpSbSDYk0k2';

const FALLBACK_VOICE_OPTIONS: VoiceOption[] = [
  {
    id: 'Xb7hH8MSUJpSbSDYk0k2',
    name: 'Alice',
    accent: 'British',
    gender: 'female',
    category: 'premade',
    description: 'Clear, engaging educator voice — verified clearest for Tamil & English.',
    recommended_for: 'Tamil, Tanglish, English',
  },
  {
    id: 'SAz9YHcvj6GT2YYXdXww',
    name: 'River',
    accent: 'American',
    gender: 'non-binary',
    category: 'premade',
    description: 'Relaxed, neutral conversational voice for clear multilingual speech.',
    recommended_for: 'Tanglish, Tamil, English',
  },
  {
    id: 'EXAVITQu4vr4xnSDxMaL',
    name: 'Sarah',
    accent: 'American',
    gender: 'female',
    category: 'premade',
    description: 'Warm, articulate narration voice for natural English responses.',
    recommended_for: 'English',
  },
  {
    id: 'JBFqnCBsd6RMkjVDRZzb',
    name: 'George',
    accent: 'British',
    gender: 'male',
    category: 'premade',
    description: 'Warm, grounded storyteller voice with crisp English articulation.',
    recommended_for: 'English',
  },
  {
    id: 'onwK4e9ZLuTAKqWW03F9',
    name: 'Daniel',
    accent: 'British',
    gender: 'male',
    category: 'premade',
    description: 'Steady, authoritative broadcast tone for clear explanations.',
    recommended_for: 'English',
  },
  {
    id: 'nPczCjzI2devNBz1zQrb',
    name: 'Brian',
    accent: 'American',
    gender: 'male',
    category: 'premade',
    description: 'Deep, calm narration voice suited for technical walkthroughs.',
    recommended_for: 'English',
  },
];

const VOICE_LANGUAGE_OPTIONS: Array<{ value: VoiceLanguagePreference; label: string }> = [
  { value: 'auto', label: 'Auto (Match your language)' },
  { value: 'english', label: 'English' },
  { value: 'tamil', label: 'Tamil' },
  { value: 'tanglish', label: 'Tanglish' },
];

function clampVoiceSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.min(1.2, Math.max(0.7, Math.round(value * 100) / 100));
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  publicConfig: PublicConfig | null;
  settings: UserSettings | null;
  loading: boolean;
  error: string | null;
  onRetryLoad: () => void;
  onSave: (payload: UpdateSettingsPayload) => Promise<void>;
  onThemeChange: (theme: ThemeMode) => void;
  voiceOptions?: VoiceOption[];
  voicePreviewStatus?: VoicePreviewStatus;
  voicePreviewError?: string | null;
  onPreviewVoice?: (payload: VoicePreviewPayload) => void | Promise<void>;
  onStopPreviewVoice?: () => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  publicConfig,
  settings,
  loading,
  error,
  onRetryLoad,
  onSave,
  onThemeChange,
  voiceOptions,
  voicePreviewStatus,
  voicePreviewError,
  onPreviewVoice,
  onStopPreviewVoice,
}: SettingsModalProps) {
  const [displayName, setDisplayName] = useState('');
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('gpt-4o-mini');
  const [temperature, setTemperature] = useState(0.4);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [webSearchEnabled, setWebSearchEnabled] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceId, setVoiceId] = useState(DEFAULT_CURATED_VOICE_ID);
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguagePreference>('auto');
  const [voiceSpeed, setVoiceSpeed] = useState(1.0);
  const [voiceAutoDetect, setVoiceAutoDetect] = useState(true);
  const [localPreviewStatus, setLocalPreviewStatus] = useState<VoicePreviewStatus>('idle');
  const [localPreviewError, setLocalPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const onStopPreviewVoiceRef = useRef(onStopPreviewVoice);
  onStopPreviewVoiceRef.current = onStopPreviewVoice;
  const wasOpenRef = useRef(isOpen);

  useEffect(() => {
    if (!isOpen || !settings) return;
    setDisplayName(settings.display_name || '');
    setTheme(settings.theme);
    setProvider(settings.provider);
    setModel(settings.model);
    setTemperature(settings.temperature);
    setMaxTokens(settings.max_tokens);
    setSystemPrompt(settings.system_prompt);
    setWebSearchEnabled(settings.web_search_enabled ?? true);
    setVoiceEnabled(settings.voice_enabled ?? true);
    setVoiceId(settings.voice_id || publicConfig?.default_voice_id || DEFAULT_CURATED_VOICE_ID);
    setVoiceLanguage(
      settings.voice_language || publicConfig?.default_voice_language || 'auto'
    );
    setVoiceSpeed(
      clampVoiceSpeed(
        typeof settings.voice_speed === 'number'
          ? settings.voice_speed
          : publicConfig?.default_voice_speed ?? 1.0
      )
    );
    setVoiceAutoDetect(settings.voice_auto_detect ?? true);
    setLocalPreviewStatus('idle');
    setLocalPreviewError(null);
    setSaveError(null);
    setSavedNotice(false);
  }, [isOpen, settings, publicConfig]);

  useEffect(() => {
    if (wasOpenRef.current && !isOpen) {
      onStopPreviewVoiceRef.current?.();
      setLocalPreviewStatus('idle');
      setLocalPreviewError(null);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    return () => {
      onStopPreviewVoiceRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const providers = publicConfig?.providers || [];
  const activeProviderInfo = providers.find((p) => p.id === provider) || providers[0];
  const modelsForProvider = activeProviderInfo?.models || (model ? [model] : []);

  const handleProviderChange = (nextProvider: string) => {
    setProvider(nextProvider);
    const info = providers.find((p) => p.id === nextProvider);
    if (info && info.models.length > 0 && !info.models.includes(model)) {
      setModel(info.models[0]);
    }
  };

  const handleResetDefaults = () => {
    if (!publicConfig) return;
    setProvider(publicConfig.default_provider);
    setModel(publicConfig.default_model);
    setTemperature(publicConfig.default_temperature);
    setMaxTokens(publicConfig.default_max_tokens);
    setSystemPrompt(publicConfig.default_system_prompt);
    if (publicConfig.features.voice) {
      setVoiceEnabled(true);
      setVoiceId(publicConfig.default_voice_id || DEFAULT_CURATED_VOICE_ID);
      setVoiceLanguage(publicConfig.default_voice_language || 'auto');
      setVoiceSpeed(clampVoiceSpeed(publicConfig.default_voice_speed ?? 1.0));
      setVoiceAutoDetect(true);
    }
  };

  const voiceCatalog =
    voiceOptions && voiceOptions.length > 0
      ? voiceOptions
      : publicConfig?.voice_options && publicConfig.voice_options.length > 0
      ? publicConfig.voice_options
      : FALLBACK_VOICE_OPTIONS;
  const availableVoices =
    voiceId && !voiceCatalog.some((v) => v.id === voiceId)
      ? [
          ...voiceCatalog,
          {
            id: voiceId,
            name: voiceId,
            accent: 'Custom',
            category: 'premade',
            description: 'Configured ElevenLabs voice ID.',
            recommended_for: 'All languages',
          },
        ]
      : voiceCatalog;
  const selectedVoiceOption =
    availableVoices.find((v) => v.id === voiceId) || availableVoices[0];

  const isControlledPreview = voicePreviewStatus !== undefined;
  const effectivePreviewStatus = isControlledPreview
    ? voicePreviewStatus
    : localPreviewStatus;
  const effectivePreviewError = isControlledPreview
    ? voicePreviewError ?? null
    : localPreviewError;

  const handlePreviewClick = async () => {
    if (effectivePreviewStatus === 'playing') {
      onStopPreviewVoice?.();
      if (!isControlledPreview) {
        setLocalPreviewStatus('idle');
      }
      return;
    }
    if (!onPreviewVoice || effectivePreviewStatus === 'loading') return;

    if (!isControlledPreview) {
      setLocalPreviewError(null);
      setLocalPreviewStatus('loading');
    }
    try {
      await onPreviewVoice({
        voice_id: voiceId,
        voice_language: voiceLanguage,
        speed: voiceSpeed,
      });
      if (!isControlledPreview) {
        setLocalPreviewStatus('idle');
      }
    } catch (err) {
      if (!isControlledPreview) {
        setLocalPreviewStatus('error');
        setLocalPreviewError(
          err instanceof Error && err.message ? err.message : 'Unable to preview voice.'
        );
      }
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      await onSave({
        display_name: displayName.trim(),
        theme,
        provider,
        model,
        temperature,
        max_tokens: maxTokens,
        system_prompt: systemPrompt.trim(),
        ...(publicConfig?.features.web_search ? { web_search_enabled: webSearchEnabled } : {}),
        ...(publicConfig?.features.voice
          ? {
              voice_enabled: voiceEnabled,
              voice_id: voiceId,
              voice_language: voiceLanguage,
              voice_speed: clampVoiceSpeed(voiceSpeed),
              voice_auto_detect: voiceAutoDetect,
            }
          : {}),
      });
      onThemeChange(theme);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] transition-colors';

  const optionClass = 'bg-[var(--z-bg)] text-[var(--z-text-primary)]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#090909]/70 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="z-glass-elevated backdrop-blur-[24px] w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl text-[var(--z-text-primary)] z-fade-up">
        <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-[var(--z-border)]">
          <h2 id="settings-modal-title" className="text-lg font-semibold tracking-tight text-[var(--z-text-primary)]">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-xl text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-[var(--z-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--z-accent)]" />
              <span>Loading settings...</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] p-4 text-sm text-[var(--z-text-primary)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 text-[var(--z-highlight)]" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={onRetryLoad}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--z-surface-elevated)] border border-[var(--z-border)] hover:border-[var(--z-border-strong)] text-xs font-medium text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Theme & Display Name */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="settings-display-name" className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]">
                    Display Name
                  </label>
                  <input
                    id="settings-display-name"
                    type="text"
                    maxLength={100}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label htmlFor="settings-theme" className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]">
                    Theme
                  </label>
                  <select
                    id="settings-theme"
                    value={theme}
                    onChange={(e) => {
                      const next = e.target.value as ThemeMode;
                      setTheme(next);
                      onThemeChange(next);
                    }}
                    className={inputClass}
                  >
                    <option value="system" className={optionClass}>System</option>
                    <option value="light" className={optionClass}>Light</option>
                    <option value="dark" className={optionClass}>Dark</option>
                  </select>
                </div>
              </div>

              {/* Provider & Model (F5) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="settings-provider" className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]">
                    Provider
                  </label>
                  <select
                    id="settings-provider"
                    value={provider}
                    onChange={(e) => handleProviderChange(e.target.value)}
                    className={inputClass}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id} className={optionClass}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="settings-model" className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]">
                    Model
                  </label>
                  <select
                    id="settings-model"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className={inputClass}
                  >
                    {modelsForProvider.map((m) => (
                      <option key={m} value={m} className={optionClass}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Temperature & Max Tokens */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex justify-between items-center mb-1.5">
                    <label htmlFor="settings-temperature" className="text-sm font-medium text-[var(--z-text-primary)]">
                      Temperature
                    </label>
                    <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                      {temperature.toFixed(1)}
                    </span>
                  </div>
                  <div className="h-[42px] flex items-center px-3 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] focus-within:border-[var(--z-border-strong)] transition-colors">
                    <input
                      id="settings-temperature"
                      type="range"
                      min={0}
                      max={2}
                      step={0.1}
                      value={temperature}
                      onChange={(e) => setTemperature(parseFloat(e.target.value))}
                      className="w-full accent-[var(--z-accent)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="settings-max-tokens" className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]">
                    Max Tokens
                  </label>
                  <input
                    id="settings-max-tokens"
                    type="number"
                    min={64}
                    max={32768}
                    step={64}
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(Number(e.target.value) || 2048)}
                    className={inputClass}
                  />
                </div>
              </div>

              {/* System Prompt */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="settings-system-prompt" className="text-sm font-medium text-[var(--z-text-primary)]">
                    System Prompt
                  </label>
                  <button
                    type="button"
                    onClick={handleResetDefaults}
                    className="text-xs font-medium text-[var(--z-accent)] hover:text-[var(--z-accent-hover)] underline underline-offset-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
                  >
                    Reset model defaults
                  </button>
                </div>
                <textarea
                  id="settings-system-prompt"
                  rows={4}
                  maxLength={4000}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  className={`${inputClass} leading-relaxed`}
                />
              </div>

              {publicConfig?.features.web_search && (
                <div className="z-glass-panel backdrop-blur-[24px] flex items-center justify-between gap-4 rounded-xl px-4 py-3.5">
                  <div>
                    <label htmlFor="settings-web-search" className="block text-sm font-medium text-[var(--z-text-primary)]">
                      Real-Time Web Search
                    </label>
                    <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                      Allow Z Chatbot to run live web searches for current facts and clickable sources.
                    </p>
                  </div>
                  <input
                    id="settings-web-search"
                    type="checkbox"
                    checked={webSearchEnabled}
                    onChange={(e) => setWebSearchEnabled(e.target.checked)}
                    className="h-4 w-4 accent-[var(--z-accent)] rounded cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  />
                </div>
              )}

              {publicConfig?.features.voice && (
                <section
                  aria-labelledby="settings-voice-heading"
                  className="z-glass-panel backdrop-blur-[24px] rounded-xl p-4 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--z-border)] pb-3">
                    <div>
                      <h3
                        id="settings-voice-heading"
                        className="text-sm font-semibold text-[var(--z-text-primary)]"
                      >
                        Voice &amp; Speech
                      </h3>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Configure speech recognition, spoken language style, voice selection, and playback speed.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <label
                        htmlFor="settings-voice-enabled"
                        className="block text-sm font-medium text-[var(--z-text-primary)]"
                      >
                        Enable Voice Responses
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Show Listen controls on assistant replies for spoken audio playback.
                      </p>
                    </div>
                    <input
                      id="settings-voice-enabled"
                      type="checkbox"
                      checked={voiceEnabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setVoiceEnabled(checked);
                        if (!checked) {
                          onStopPreviewVoice?.();
                          if (!isControlledPreview) {
                            setLocalPreviewStatus('idle');
                          }
                        }
                      }}
                      className="h-4 w-4 accent-[var(--z-accent)] rounded cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="settings-voice-id"
                        className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                      >
                        Voice Selection
                      </label>
                      <select
                        id="settings-voice-id"
                        value={voiceId}
                        onChange={(e) => {
                          setVoiceId(e.target.value);
                          if (effectivePreviewStatus === 'playing') {
                            onStopPreviewVoice?.();
                          }
                        }}
                        className={inputClass}
                      >
                        {availableVoices.map((v) => (
                          <option key={v.id} value={v.id} className={optionClass}>
                            {v.name} ({v.accent})
                          </option>
                        ))}
                      </select>
                      {selectedVoiceOption && (
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--z-text-muted)]">
                          {selectedVoiceOption.description} · Best for {selectedVoiceOption.recommended_for}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="settings-voice-language"
                        className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                      >
                        Language Preference
                      </label>
                      <select
                        id="settings-voice-language"
                        value={voiceLanguage}
                        onChange={(e) => {
                          setVoiceLanguage(e.target.value as VoiceLanguagePreference);
                          if (effectivePreviewStatus === 'playing') {
                            onStopPreviewVoice?.();
                          }
                        }}
                        className={inputClass}
                      >
                        {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} className={optionClass}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--z-text-muted)]">
                        Choose Auto to reply in English, Tamil, or Tanglish matching your input.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <label
                        htmlFor="settings-voice-auto-detect"
                        className="block text-sm font-medium text-[var(--z-text-primary)]"
                      >
                        Automatic Language Detection
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Automatically detect spoken language and Tanglish code-switching during voice input.
                      </p>
                    </div>
                    <input
                      id="settings-voice-auto-detect"
                      type="checkbox"
                      checked={voiceAutoDetect}
                      onChange={(e) => setVoiceAutoDetect(e.target.checked)}
                      className="h-4 w-4 accent-[var(--z-accent)] rounded cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-end gap-4">
                    <div>
                      <div className="flex justify-between items-center mb-1.5">
                        <label
                          htmlFor="settings-voice-speed"
                          className="text-sm font-medium text-[var(--z-text-primary)]"
                        >
                          Speaking Speed
                        </label>
                        <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                          {voiceSpeed.toFixed(2)}x
                        </span>
                      </div>
                      <div className="h-[42px] flex items-center px-3 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] focus-within:border-[var(--z-border-strong)] transition-colors">
                        <input
                          id="settings-voice-speed"
                          type="range"
                          min={0.7}
                          max={1.2}
                          step={0.05}
                          value={voiceSpeed}
                          onChange={(e) => setVoiceSpeed(clampVoiceSpeed(parseFloat(e.target.value)))}
                          className="w-full accent-[var(--z-accent)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={
                        (!onPreviewVoice && effectivePreviewStatus !== 'playing') ||
                        effectivePreviewStatus === 'loading'
                      }
                      aria-busy={effectivePreviewStatus === 'loading'}
                      aria-label={
                        effectivePreviewStatus === 'playing'
                          ? 'Stop voice preview'
                          : 'Play voice preview'
                      }
                      onClick={() => void handlePreviewClick()}
                      className="h-[42px] inline-flex items-center justify-center gap-2 px-4 rounded-xl border border-[var(--z-border)] bg-[var(--z-surface-elevated)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[var(--z-text-primary)] transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    >
                      {effectivePreviewStatus === 'loading' ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--z-accent)]" />
                          <span>Loading preview...</span>
                        </>
                      ) : effectivePreviewStatus === 'playing' ? (
                        <>
                          <Square className="w-3 h-3 fill-current text-[var(--z-accent)]" />
                          <span>Stop Preview</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                          <span>Play Preview</span>
                        </>
                      )}
                    </button>
                  </div>

                  {effectivePreviewError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex items-center gap-2"
                    >
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--z-highlight)]" />
                      <span className="break-words">{effectivePreviewError}</span>
                    </div>
                  )}
                </section>
              )}

              {saveError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 text-[var(--z-highlight)]" />
                  <span>{saveError}</span>
                </div>
              )}

              {savedNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--z-accent)]" />
                  <span>Settings saved.</span>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-3 border-t border-[var(--z-border)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-surface)] text-sm font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed text-sm font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)]"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Save Settings</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
