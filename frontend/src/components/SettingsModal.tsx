import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  Download,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  RotateCcw,
  Shield,
  Square,
  Sun,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  SUPPORTED_VOICE_LANGUAGES,
  type AccountExportFormat,
  type PublicConfig,
  type ThemeMode,
  type UpdateSettingsPayload,
  type UserSettings,
  type VoiceLanguagePreference,
  type VoiceOption,
  type VoicePreviewPayload,
  type VoicePreviewStatus,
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

const LANGUAGE_LABELS: Record<VoiceLanguagePreference, string> = {
  auto: 'Auto (Match your language)',
  english: 'English',
  tamil: 'Tamil',
  tanglish: 'Tanglish',
  hindi: 'Hindi',
  telugu: 'Telugu',
  malayalam: 'Malayalam',
  kannada: 'Kannada',
  bengali: 'Bengali',
  marathi: 'Marathi',
  gujarati: 'Gujarati',
  punjabi: 'Punjabi',
  odia: 'Odia',
  assamese: 'Assamese',
  urdu: 'Urdu',
};

const VOICE_LANGUAGE_OPTIONS: Array<{ value: VoiceLanguagePreference; label: string }> =
  SUPPORTED_VOICE_LANGUAGES.map((value) => ({
    value,
    label: LANGUAGE_LABELS[value],
  }));

function clampUnitInterval(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

function clampVoiceSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.min(1.2, Math.max(0.7, Math.round(value * 100) / 100));
}

function clampMaxTokens(value: number): number {
  if (!Number.isFinite(value)) return 2048;
  return Math.min(32768, Math.max(64, Math.round(value)));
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
  userEmail?: string | null;
  avatarUrl?: string | null;
  onOpenMemories?: () => void;
  onExportAccountData?: (format: AccountExportFormat) => void | Promise<void>;
  onDeleteAccount?: () => void | Promise<void>;
  onSignOut?: () => void | Promise<void>;
  winterSnowfallEnabled?: boolean;
  onToggleWinterSnowfall?: (enabled: boolean) => void;
  customCursorEnabled?: boolean;
  onToggleCustomCursor?: (enabled: boolean) => void;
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
  userEmail,
  avatarUrl,
  onOpenMemories,
  onExportAccountData,
  onDeleteAccount,
  onSignOut,
  winterSnowfallEnabled = true,
  onToggleWinterSnowfall,
  customCursorEnabled = true,
  onToggleCustomCursor,
}: SettingsModalProps) {
  const [displayName, setDisplayName] = useState('');
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('gpt-4o-mini');
  const [temperature, setTemperature] = useState(0.4);
  const [maxTokensInput, setMaxTokensInput] = useState('2048');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [preferredLanguage, setPreferredLanguage] = useState<VoiceLanguagePreference>('auto');
  const [webSearchEnabled, setWebSearchEnabled] = useState(true);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceId, setVoiceId] = useState(DEFAULT_CURATED_VOICE_ID);
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguagePreference>('auto');
  const [voiceSpeed, setVoiceSpeed] = useState(1.0);
  const [voiceStability, setVoiceStability] = useState(0.5);
  const [voiceStyle, setVoiceStyle] = useState(0.0);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [voiceAutoDetect, setVoiceAutoDetect] = useState(true);
  const [localPreviewStatus, setLocalPreviewStatus] = useState<VoicePreviewStatus>('idle');
  const [localPreviewError, setLocalPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<AccountExportFormat | null>(null);
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const onStopPreviewVoiceRef = useRef(onStopPreviewVoice);
  onStopPreviewVoiceRef.current = onStopPreviewVoice;
  const onThemeChangeRef = useRef(onThemeChange);
  onThemeChangeRef.current = onThemeChange;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const wasOpenRef = useRef(false);
  const initializedRef = useRef(false);
  const initialThemeRef = useRef<ThemeMode>('system');
  const themeEditedRef = useRef(false);
  const savingRef = useRef(false);
  const savedTimerRef = useRef<number | null>(null);
  const dialogPanelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  const handleRequestClose = useCallback(() => {
    if (savingRef.current) return;
    if (themeEditedRef.current) {
      themeEditedRef.current = false;
      onThemeChangeRef.current(initialThemeRef.current);
    }
    onCloseRef.current();
  }, []);

  useEffect(() => {
    if (!isOpen) {
      initializedRef.current = false;
      themeEditedRef.current = false;
      return;
    }
    if (!settings || initializedRef.current) return;

    setDisplayName(settings.display_name || '');
    setTheme(settings.theme);
    initialThemeRef.current = settings.theme;
    themeEditedRef.current = false;
    setProvider(settings.provider);
    setModel(settings.model);
    setTemperature(settings.temperature);
    setMaxTokensInput(String(settings.max_tokens));
    setSystemPrompt(settings.system_prompt);
    setPreferredLanguage(
      settings.preferred_language ||
        settings.voice_language ||
        publicConfig?.default_voice_language ||
        'auto'
    );
    setWebSearchEnabled(settings.web_search_enabled ?? true);
    setMemoryEnabled(settings.memory_enabled ?? true);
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
    setVoiceStability(
      clampUnitInterval(
        typeof settings.voice_stability === 'number' ? settings.voice_stability : 0.5,
        0.5
      )
    );
    setVoiceStyle(
      clampUnitInterval(
        typeof settings.voice_style === 'number' ? settings.voice_style : 0.0,
        0.0
      )
    );
    setAutoSpeak(settings.auto_speak ?? false);
    setVoiceAutoDetect(settings.voice_auto_detect ?? true);
    setLocalPreviewStatus('idle');
    setLocalPreviewError(null);
    setSaveError(null);
    setSavedNotice(false);
    setAvatarLoadError(false);
    setPrivacyNotice(null);
    setPrivacyError(null);
    setConfirmDeleteAccount(false);
    initializedRef.current = true;
  }, [isOpen, settings, publicConfig]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousActiveElementRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (closeButtonRef.current) {
        closeButtonRef.current.focus();
      } else {
        dialogPanelRef.current?.focus();
      }
    } else if (wasOpenRef.current && !isOpen) {
      clearSavedTimer();
      onStopPreviewVoiceRef.current?.();
      setLocalPreviewStatus('idle');
      setLocalPreviewError(null);
      const prev = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, clearSavedTimer]);

  useEffect(() => {
    return () => {
      clearSavedTimer();
      onStopPreviewVoiceRef.current?.();
      if (wasOpenRef.current) {
        const prev = previousActiveElementRef.current;
        previousActiveElementRef.current = null;
        if (prev && prev.isConnected) {
          prev.focus();
        }
      }
    };
  }, [clearSavedTimer]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleRequestClose();
        return;
      }

      if (e.key === 'Tab') {
        const panel = dialogPanelRef.current;
        if (!panel) return;
        const focusables = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.getAttribute('aria-hidden') !== 'true');

        if (focusables.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !panel.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !panel.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleRequestClose]);

  if (!isOpen) return null;

  const providers = publicConfig?.providers?.length
    ? publicConfig.providers
    : provider
    ? [{ id: provider, label: provider, models: model ? [model] : [] }]
    : [];
  const activeProviderInfo = providers.find((p) => p.id === provider) || providers[0];
  const modelsForProvider = activeProviderInfo?.models?.length
    ? activeProviderInfo.models.includes(model) || !model
      ? activeProviderInfo.models
      : [model, ...activeProviderInfo.models]
    : model
    ? [model]
    : [];

  const handleProviderChange = (nextProvider: string) => {
    setProvider(nextProvider);
    const info = providers.find((p) => p.id === nextProvider);
    if (info && info.models.length > 0 && !info.models.includes(model)) {
      setModel(info.models[0]);
    }
  };

  const handleResetDefaults = () => {
    if (!publicConfig || saving) return;
    setProvider(publicConfig.default_provider);
    setModel(publicConfig.default_model);
    setTemperature(publicConfig.default_temperature);
    setMaxTokensInput(String(publicConfig.default_max_tokens));
    setSystemPrompt(publicConfig.default_system_prompt);
    setPreferredLanguage(publicConfig.default_voice_language || 'auto');
    if (publicConfig.features.voice) {
      setVoiceEnabled(true);
      setVoiceId(publicConfig.default_voice_id || DEFAULT_CURATED_VOICE_ID);
      setVoiceLanguage(publicConfig.default_voice_language || 'auto');
      setVoiceSpeed(clampVoiceSpeed(publicConfig.default_voice_speed ?? 1.0));
      setVoiceStability(0.5);
      setVoiceStyle(0.0);
      setAutoSpeak(false);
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
    if (!onPreviewVoice || effectivePreviewStatus === 'loading' || saving) return;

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

  const handleThemeSelect = (next: ThemeMode) => {
    setTheme(next);
    themeEditedRef.current = next !== initialThemeRef.current;
    onThemeChange(next);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;

    const trimmedTokens = maxTokensInput.trim();
    const parsedMaxTokens = trimmedTokens === '' ? NaN : Number(trimmedTokens);
    const resolvedMaxTokens = Number.isFinite(parsedMaxTokens)
      ? clampMaxTokens(parsedMaxTokens)
      : clampMaxTokens(settings?.max_tokens ?? publicConfig?.default_max_tokens ?? 2048);

    setMaxTokensInput(String(resolvedMaxTokens));
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    clearSavedTimer();

    try {
      await onSave({
        display_name: displayName.trim(),
        theme,
        provider,
        model,
        temperature,
        max_tokens: resolvedMaxTokens,
        system_prompt: systemPrompt.trim(),
        preferred_language: preferredLanguage,
        ...(publicConfig?.features.web_search ? { web_search_enabled: webSearchEnabled } : {}),
        ...(publicConfig?.features.memory ? { memory_enabled: memoryEnabled } : {}),
        ...(publicConfig?.features.voice
          ? {
              voice_enabled: voiceEnabled,
              voice_id: voiceId,
              voice_language: voiceLanguage,
              voice_speed: clampVoiceSpeed(voiceSpeed),
              voice_stability: clampUnitInterval(voiceStability, 0.5),
              voice_style: clampUnitInterval(voiceStyle, 0.0),
              auto_speak: autoSpeak,
              voice_auto_detect: voiceAutoDetect,
            }
          : {}),
      });
      initialThemeRef.current = theme;
      themeEditedRef.current = false;
      onThemeChange(theme);
      setSavedNotice(true);
      savedTimerRef.current = window.setTimeout(() => {
        setSavedNotice(false);
        savedTimerRef.current = null;
      }, 2000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const inputClass =
    'w-full min-h-[42px] px-3.5 py-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] hover:border-[var(--z-border-strong)] focus:outline-none focus:bg-[var(--glass-bg-strong)] focus:border-[var(--z-accent)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]/35 disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

  const optionClass = 'bg-[var(--z-bg)] text-[var(--z-text-primary)]';

  const checkboxSwitchClass =
    "relative inline-flex h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] transition-colors duration-200 motion-reduce:transition-none checked:bg-[var(--z-accent)] checked:border-[var(--z-accent)] before:content-[''] before:pointer-events-none before:block before:h-4 before:w-4 before:rounded-full before:bg-[var(--z-text-secondary)] before:transition-transform before:duration-200 motion-reduce:before:transition-none before:translate-x-[3px] before:translate-y-[3px] checked:before:translate-x-[23px] checked:before:bg-[var(--z-accent-contrast)] after:content-[''] after:absolute after:-inset-y-2.5 after:inset-x-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)] disabled:opacity-50 disabled:cursor-not-allowed";

  const rangeInputClass =
    'w-full h-2 rounded-full appearance-none cursor-pointer bg-[var(--z-border-strong)] accent-[var(--z-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)] disabled:opacity-50 disabled:cursor-not-allowed [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--z-text-primary)] [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-[var(--z-bg)] [&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:transition-transform [&::-webkit-slider-thumb]:hover:scale-110 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[var(--z-text-primary)] [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-[var(--z-bg)]';

  const temperaturePct = Math.min(100, Math.max(0, (temperature / 2) * 100));
  const voiceSpeedPct = Math.min(100, Math.max(0, ((voiceSpeed - 0.7) / 0.5) * 100));
  const voiceStabilityPct = Math.min(100, Math.max(0, voiceStability * 100));
  const voiceStylePct = Math.min(100, Math.max(0, voiceStyle * 100));
  const effectiveEmail = settings?.email || userEmail || null;
  const effectiveAvatar = avatarUrl || settings?.avatar_url || null;
  const effectiveDisplayName = displayName.trim() || settings?.display_name || effectiveEmail || 'Account';

  const handleExportClick = async (format: AccountExportFormat) => {
    if (!onExportAccountData || exportingFormat !== null || deletingAccount) return;
    setPrivacyError(null);
    setPrivacyNotice(null);
    setExportingFormat(format);
    try {
      await onExportAccountData(format);
      setPrivacyNotice(
        format === 'json' ? 'Account data exported as JSON.' : 'Account data exported as Markdown.'
      );
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : 'Failed to export account data.');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (!onDeleteAccount || deletingAccount) return;
    setPrivacyError(null);
    setPrivacyNotice(null);
    setDeletingAccount(true);
    try {
      await onDeleteAccount();
      setConfirmDeleteAccount(false);
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : 'Failed to delete account data.');
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] bg-black/35 dark:bg-black/60 backdrop-blur-[8px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleRequestClose();
      }}
    >
      <div
        ref={dialogPanelRef}
        tabIndex={-1}
        className="z-glass-modal w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden rounded-[24px] text-[var(--z-text-primary)] focus:outline-none z-fade-up motion-reduce:animate-none"
      >
        <div className="sticky top-0 z-10 shrink-0 flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-[var(--z-border)] bg-[var(--glass-bg-strong)] backdrop-blur-md">
          <div className="min-w-0">
            <h2
              id="settings-modal-title"
              className="font-editorial text-[26px] font-medium leading-none tracking-[-0.015em] text-[var(--z-text-primary)] truncate"
            >
              Settings
            </h2>
            <p className="mt-1 text-[11px] tracking-wide text-[var(--z-text-muted)]">
              Appearance, model preferences, voice, and privacy controls.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={saving}
            onClick={handleRequestClose}
            aria-label="Close settings"
            className="h-9 w-9 inline-flex items-center justify-center rounded-full border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0">
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-[var(--z-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
              <span>Loading settings...</span>
            </div>
          </div>
        ) : error ? (
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0">
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] dark:bg-[var(--glass-bg-hover)] p-4 text-sm text-[var(--z-text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 mt-0.5 sm:mt-0 shrink-0 text-[var(--z-text-primary)]" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
              <button
                type="button"
                onClick={onRetryLoad}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--glass-bg-strong,var(--z-surface-elevated))] border border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        ) : !settings ? (
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0">
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] dark:bg-[var(--glass-bg-hover)] p-4 text-sm text-[var(--z-text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 mt-0.5 sm:mt-0 shrink-0 text-[var(--z-text-primary)]" />
                <span className="min-w-0 break-words">Settings are currently unavailable.</span>
              </div>
              <button
                type="button"
                onClick={onRetryLoad}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--glass-bg-strong,var(--z-surface-elevated))] border border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
            <div className="p-5 sm:p-6 overflow-y-auto flex-1 min-h-0 space-y-6">
              {/* Appearance & Identity */}
              <section aria-label="Appearance and profile" className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="min-w-0">
                    <label
                      htmlFor="settings-display-name"
                      className="block text-[11px] font-medium uppercase tracking-[0.14em] mb-1.5 text-[var(--z-text-secondary)]"
                    >
                      Display Name
                    </label>
                    <input
                      id="settings-display-name"
                      name="display_name"
                      type="text"
                      maxLength={100}
                      disabled={saving}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <div className="min-w-0">
                    <label
                      htmlFor="settings-theme"
                      className="block text-[11px] font-medium uppercase tracking-[0.14em] mb-1.5 text-[var(--z-text-secondary)]"
                    >
                      Theme
                    </label>
                    <select
                      id="settings-theme"
                      name="theme"
                      disabled={saving}
                      value={theme}
                      onChange={(e) => handleThemeSelect(e.target.value as ThemeMode)}
                      className={inputClass}
                    >
                      <option value="system" className={optionClass}>System</option>
                      <option value="light" className={optionClass}>Light</option>
                      <option value="dark" className={optionClass}>Dark</option>
                    </select>
                  </div>
                </div>

                <div
                  role="group"
                  aria-label="Quick theme mode"
                  className="grid grid-cols-3 gap-2.5"
                >
                  {([
                    { mode: 'system', Icon: Monitor },
                    { mode: 'light', Icon: Sun },
                    { mode: 'dark', Icon: Moon },
                  ] as const).map(({ mode, Icon }) => {
                    const active = theme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={saving}
                        aria-pressed={active}
                        onClick={() => handleThemeSelect(mode)}
                        className={`flex flex-col items-center justify-center gap-1.5 px-3 py-3 rounded-2xl border text-xs font-medium capitalize transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-50 ${
                          active
                            ? 'border-[var(--z-accent)] bg-[var(--z-accent-soft)] text-[var(--z-text-primary)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)]'
                            : 'border-[var(--z-border)] bg-[var(--glass-bg)] text-[var(--z-text-secondary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--z-text-primary)]'
                        }`}
                      >
                        <Icon
                          aria-hidden="true"
                          className={`w-4 h-4 ${active ? 'text-[var(--z-accent)]' : 'text-[var(--z-text-muted)]'}`}
                        />
                        <span>{mode}</span>
                      </button>
                    );
                  })}
                </div>

                {onToggleWinterSnowfall && (
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] px-3.5 py-3">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-winter-snowfall"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Winter snowfall
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Snowfall in dark mode, interactive champagne ripples in light mode.
                      </p>
                    </div>
                    <input
                      id="settings-winter-snowfall"
                      name="winter_snowfall"
                      type="checkbox"
                      disabled={saving}
                      checked={winterSnowfallEnabled}
                      onChange={(e) => onToggleWinterSnowfall(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>
                )}

                {onToggleCustomCursor && (
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] px-3.5 py-3">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-custom-cursor"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Custom cursor
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Editorial magnetic dot and lagging ring on desktop pointers.
                      </p>
                    </div>
                    <input
                      id="settings-custom-cursor"
                      name="custom_cursor"
                      type="checkbox"
                      disabled={saving}
                      checked={customCursorEnabled}
                      onChange={(e) => onToggleCustomCursor(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>
                )}
              </section>

              {/* Provider & Model (F5) */}
              <div className="pt-5 border-t border-[var(--z-border)] grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="min-w-0">
                  <label
                    htmlFor="settings-provider"
                    className="block text-[11px] font-medium uppercase tracking-[0.14em] mb-1.5 text-[var(--z-text-secondary)]"
                  >
                    Provider
                  </label>
                  <select
                    id="settings-provider"
                    name="provider"
                    disabled={saving}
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

                <div className="min-w-0">
                  <label
                    htmlFor="settings-model"
                    className="block text-[11px] font-medium uppercase tracking-[0.14em] mb-1.5 text-[var(--z-text-secondary)]"
                  >
                    Model
                  </label>
                  <select
                    id="settings-model"
                    name="model"
                    disabled={saving}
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
                <div className="min-w-0">
                  <div className="flex justify-between items-center mb-1.5 gap-2">
                    <label
                      htmlFor="settings-temperature"
                      className="text-sm font-medium text-[var(--z-text-primary)]"
                    >
                      Temperature
                    </label>
                    <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                      {temperature.toFixed(1)}
                    </span>
                  </div>
                  <div className="min-h-[42px] flex items-center px-3.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] focus-within:border-[var(--z-accent)] dark:focus-within:border-[var(--glass-highlight)] transition-colors">
                    <input
                      id="settings-temperature"
                      name="temperature"
                      type="range"
                      min={0}
                      max={2}
                      step={0.1}
                      disabled={saving}
                      value={temperature}
                      onChange={(e) => setTemperature(parseFloat(e.target.value))}
                      style={{
                        background: `linear-gradient(to right, var(--z-accent) ${temperaturePct}%, var(--z-border-strong) ${temperaturePct}%)`,
                      }}
                      className={rangeInputClass}
                    />
                  </div>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="settings-max-tokens"
                    className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                  >
                    Max Tokens
                  </label>
                  <input
                    id="settings-max-tokens"
                    name="max_tokens"
                    type="number"
                    min={64}
                    max={32768}
                    step={64}
                    disabled={saving}
                    value={maxTokensInput}
                    onChange={(e) => setMaxTokensInput(e.target.value)}
                    onBlur={() => {
                      const trimmed = maxTokensInput.trim();
                      const parsed = trimmed === '' ? NaN : Number(trimmed);
                      if (!Number.isFinite(parsed)) {
                        setMaxTokensInput(
                          String(settings.max_tokens ?? publicConfig?.default_max_tokens ?? 2048)
                        );
                      } else {
                        setMaxTokensInput(String(clampMaxTokens(parsed)));
                      }
                    }}
                    className={inputClass}
                  />
                </div>
              </div>

              {/* System Prompt */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="settings-system-prompt"
                    className="text-sm font-medium text-[var(--z-text-primary)]"
                  >
                    System Prompt
                  </label>
                  <button
                    type="button"
                    disabled={saving || !publicConfig}
                    onClick={handleResetDefaults}
                    className="min-h-[32px] px-1.5 -mr-1.5 text-xs font-medium text-[var(--z-accent)] hover:text-[var(--z-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed underline underline-offset-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
                  >
                    Reset model defaults
                  </button>
                </div>
                <textarea
                  id="settings-system-prompt"
                  name="system_prompt"
                  rows={4}
                  maxLength={4000}
                  disabled={saving}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  className={`${inputClass} leading-relaxed`}
                />
              </div>

              {/* Preferred Language */}
              <div>
                <label
                  htmlFor="settings-preferred-language"
                  className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                >
                  Preferred Language
                </label>
                <select
                  id="settings-preferred-language"
                  name="preferred_language"
                  disabled={saving}
                  value={preferredLanguage}
                  onChange={(e) => setPreferredLanguage(e.target.value as VoiceLanguagePreference)}
                  className={inputClass}
                >
                  {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value} className={optionClass}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--z-text-muted)]">
                  Choose your default response language across all 15 supported languages or Auto-detect.
                </p>
              </div>

              {publicConfig?.features.web_search && (
                <div className="pt-4 border-t border-[var(--z-border)]">
                  <div className="flex items-center justify-between gap-4 py-1">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-web-search"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Real-Time Web Search
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Allow Z Chatbot to run live web searches for current facts and clickable sources.
                      </p>
                    </div>
                    <input
                      id="settings-web-search"
                      name="web_search_enabled"
                      type="checkbox"
                      disabled={saving}
                      checked={webSearchEnabled}
                      onChange={(e) => setWebSearchEnabled(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>
                </div>
              )}

              {publicConfig?.features.memory && (
                <section
                  aria-labelledby="settings-memory-heading"
                  className="pt-4 border-t border-[var(--z-border)] space-y-3"
                >
                  <h3
                    id="settings-memory-heading"
                    className="text-sm font-semibold text-[var(--z-text-primary)]"
                  >
                    Memory
                  </h3>
                  <div className="flex items-center justify-between gap-4 py-1">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-memory-enabled"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Long-Term Memory
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Remember your saved notes and preferences across conversations.
                      </p>
                    </div>
                    <input
                      id="settings-memory-enabled"
                      name="memory_enabled"
                      type="checkbox"
                      disabled={saving}
                      checked={memoryEnabled}
                      onChange={(e) => setMemoryEnabled(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>
                  {onOpenMemories && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        handleRequestClose();
                        onOpenMemories();
                      }}
                      className="min-h-[38px] inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    >
                      <Brain className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                      <span>Open Memories</span>
                    </button>
                  )}
                </section>
              )}

              {publicConfig?.features.voice && (
                <section
                  aria-labelledby="settings-voice-heading"
                  className="pt-5 border-t border-[var(--z-border)] space-y-4"
                >
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <div className="min-w-0">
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
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-voice-enabled"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Enable Voice Responses
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Show Listen controls on assistant replies for spoken audio playback.
                      </p>
                    </div>
                    <input
                      id="settings-voice-enabled"
                      name="voice_enabled"
                      type="checkbox"
                      disabled={saving}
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
                      className={checkboxSwitchClass}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="min-w-0">
                      <label
                        htmlFor="settings-voice-id"
                        className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                      >
                        Voice Selection
                      </label>
                      <select
                        id="settings-voice-id"
                        name="voice_id"
                        disabled={saving}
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
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--z-text-muted)] break-words">
                          {selectedVoiceOption.description} · Best for {selectedVoiceOption.recommended_for}
                        </p>
                      )}
                    </div>

                    <div className="min-w-0">
                      <label
                        htmlFor="settings-voice-language"
                        className="block text-sm font-medium mb-1.5 text-[var(--z-text-primary)]"
                      >
                        Language Preference
                      </label>
                      <select
                        id="settings-voice-language"
                        name="voice_language"
                        disabled={saving}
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
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-auto-speak"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Auto-speak Responses
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Automatically read newly completed assistant replies aloud. Historical chats are never auto-played.
                      </p>
                    </div>
                    <input
                      id="settings-auto-speak"
                      name="auto_speak"
                      type="checkbox"
                      disabled={saving}
                      checked={autoSpeak}
                      onChange={(e) => setAutoSpeak(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="settings-voice-auto-detect"
                        className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
                      >
                        Automatic Language Detection
                      </label>
                      <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                        Automatically detect spoken language and Tanglish code-switching during voice input.
                      </p>
                    </div>
                    <input
                      id="settings-voice-auto-detect"
                      name="voice_auto_detect"
                      type="checkbox"
                      disabled={saving}
                      checked={voiceAutoDetect}
                      onChange={(e) => setVoiceAutoDetect(e.target.checked)}
                      className={checkboxSwitchClass}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="min-w-0">
                      <div className="flex justify-between items-center mb-1.5 gap-2">
                        <label
                          htmlFor="settings-voice-stability"
                          className="text-sm font-medium text-[var(--z-text-primary)]"
                        >
                          Voice Stability
                        </label>
                        <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                          {voiceStability.toFixed(2)}
                        </span>
                      </div>
                      <div className="min-h-[42px] flex items-center px-3.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] focus-within:border-[var(--z-accent)] dark:focus-within:border-[var(--glass-highlight)] transition-colors">
                        <input
                          id="settings-voice-stability"
                          name="voice_stability"
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={saving}
                          value={voiceStability}
                          onChange={(e) =>
                            setVoiceStability(clampUnitInterval(parseFloat(e.target.value), 0.5))
                          }
                          style={{
                            background: `linear-gradient(to right, var(--z-accent) ${voiceStabilityPct}%, var(--z-border-strong) ${voiceStabilityPct}%)`,
                          }}
                          className={rangeInputClass}
                        />
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="flex justify-between items-center mb-1.5 gap-2">
                        <label
                          htmlFor="settings-voice-style"
                          className="text-sm font-medium text-[var(--z-text-primary)]"
                        >
                          Voice Style
                        </label>
                        <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                          {voiceStyle.toFixed(2)}
                        </span>
                      </div>
                      <div className="min-h-[42px] flex items-center px-3.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] focus-within:border-[var(--z-accent)] dark:focus-within:border-[var(--glass-highlight)] transition-colors">
                        <input
                          id="settings-voice-style"
                          name="voice_style"
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={saving}
                          value={voiceStyle}
                          onChange={(e) =>
                            setVoiceStyle(clampUnitInterval(parseFloat(e.target.value), 0.0))
                          }
                          style={{
                            background: `linear-gradient(to right, var(--z-accent) ${voiceStylePct}%, var(--z-border-strong) ${voiceStylePct}%)`,
                          }}
                          className={rangeInputClass}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-end gap-4">
                    <div className="min-w-0">
                      <div className="flex justify-between items-center mb-1.5 gap-2">
                        <label
                          htmlFor="settings-voice-speed"
                          className="text-sm font-medium text-[var(--z-text-primary)]"
                        >
                          Speaking Speed
                        </label>
                        <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg)] border border-[var(--z-border)] text-xs font-mono font-medium text-[var(--z-accent)]">
                          {voiceSpeed.toFixed(2)}x
                        </span>
                      </div>
                      <div className="min-h-[42px] flex items-center px-3.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] focus-within:border-[var(--z-accent)] dark:focus-within:border-[var(--glass-highlight)] transition-colors">
                        <input
                          id="settings-voice-speed"
                          name="voice_speed"
                          type="range"
                          min={0.7}
                          max={1.2}
                          step={0.05}
                          disabled={saving}
                          value={voiceSpeed}
                          onChange={(e) => setVoiceSpeed(clampVoiceSpeed(parseFloat(e.target.value)))}
                          style={{
                            background: `linear-gradient(to right, var(--z-accent) ${voiceSpeedPct}%, var(--z-border-strong) ${voiceSpeedPct}%)`,
                          }}
                          className={rangeInputClass}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={
                        saving ||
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
                      className="min-h-[42px] w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] hover:border-[var(--z-accent)]/40 dark:hover:border-[var(--glass-highlight)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[var(--z-text-primary)] transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    >
                      {effectivePreviewStatus === 'loading' ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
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
                      className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] dark:bg-[var(--glass-bg-hover)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex items-start gap-2"
                    >
                      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--z-text-primary)]" />
                      <span className="min-w-0 break-words">{effectivePreviewError}</span>
                    </div>
                  )}
                </section>
              )}

              {/* Account Section */}
              <section
                aria-labelledby="settings-account-heading"
                className="pt-5 border-t border-[var(--z-border)] space-y-3"
              >
                <h3
                  id="settings-account-heading"
                  className="text-sm font-semibold text-[var(--z-text-primary)]"
                >
                  Account
                </h3>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] p-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    {effectiveAvatar && !avatarLoadError ? (
                      <img
                        src={effectiveAvatar}
                        alt={effectiveDisplayName}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarLoadError(true)}
                        className="w-10 h-10 rounded-full object-cover ring-1 ring-[var(--z-border-strong)] shrink-0"
                      />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="w-10 h-10 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-sm font-semibold flex items-center justify-center shrink-0"
                      >
                        {effectiveDisplayName.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[var(--z-text-primary)] truncate">
                        {effectiveDisplayName}
                      </p>
                      {effectiveEmail && (
                        <p className="text-xs text-[var(--z-text-secondary)] truncate">
                          {effectiveEmail}
                        </p>
                      )}
                    </div>
                  </div>
                  {onSignOut && (
                    <button
                      type="button"
                      disabled={saving || deletingAccount}
                      onClick={() => void onSignOut()}
                      className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    >
                      <LogOut className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                      <span>Log out</span>
                    </button>
                  )}
                </div>
              </section>

              {/* Privacy Section */}
              {(onExportAccountData || onDeleteAccount) && (
                <section
                  aria-labelledby="settings-privacy-heading"
                  className="pt-5 border-t border-[var(--z-border)] space-y-3"
                >
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[var(--z-accent)]" aria-hidden="true" />
                    <h3
                      id="settings-privacy-heading"
                      className="text-sm font-semibold text-[var(--z-text-primary)]"
                    >
                      Privacy &amp; Data
                    </h3>
                  </div>

                  {onExportAccountData && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={saving || exportingFormat !== null || deletingAccount}
                        onClick={() => void handleExportClick('json')}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                      >
                        {exportingFormat === 'json' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                        ) : (
                          <Download className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                        )}
                        <span>Export Data (JSON)</span>
                      </button>
                      <button
                        type="button"
                        disabled={saving || exportingFormat !== null || deletingAccount}
                        onClick={() => void handleExportClick('markdown')}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border)] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                      >
                        {exportingFormat === 'markdown' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                        ) : (
                          <Download className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                        )}
                        <span>Export Data (Markdown)</span>
                      </button>
                    </div>
                  )}

                  {onDeleteAccount && (
                    <div className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg)] p-3.5 space-y-2.5">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-[var(--z-text-primary)]">
                          Delete account data
                        </p>
                        <p className="text-[11px] text-[var(--z-text-secondary)] mt-0.5">
                          Permanently delete your conversations, memories, documents, and sign out.
                        </p>
                      </div>
                      {confirmDeleteAccount ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={deletingAccount}
                            onClick={() => void handleConfirmDeleteAccount()}
                            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:opacity-90 disabled:opacity-50 text-xs font-semibold transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            {deletingAccount ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                            <span>{deletingAccount ? 'Deleting...' : 'Confirm Delete Account'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={deletingAccount}
                            onClick={() => setConfirmDeleteAccount(false)}
                            className="min-h-[34px] px-3 py-1.5 rounded-xl border border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={saving || deletingAccount}
                          onClick={() => {
                            setPrivacyError(null);
                            setPrivacyNotice(null);
                            setConfirmDeleteAccount(true);
                          }}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--z-border-strong)] hover:bg-[var(--z-highlight-soft)] text-xs font-medium text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                          <span>Delete Account</span>
                        </button>
                      )}
                    </div>
                  )}

                  {privacyError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] dark:bg-[var(--glass-bg-hover)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex items-start gap-2"
                    >
                      <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--z-text-primary)]" />
                      <span className="min-w-0 break-words">{privacyError}</span>
                    </div>
                  )}

                  {privacyNotice && (
                    <div
                      role="status"
                      className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg-hover)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex items-center gap-2"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--z-accent)]" />
                      <span>{privacyNotice}</span>
                    </div>
                  )}
                </section>
              )}

              {saveError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] dark:bg-[var(--glass-bg-hover)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-text-primary)]" />
                  <span className="min-w-0 break-words">{saveError}</span>
                </div>
              )}

              {savedNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] dark:bg-[var(--glass-bg-hover)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-center gap-2.5"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--z-accent)]" />
                  <span>Settings saved.</span>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 z-10 shrink-0 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 px-5 sm:px-6 py-4 border-t border-[var(--z-border)] bg-[var(--glass-bg-strong)] backdrop-blur-md">
              <button
                type="button"
                disabled={saving}
                onClick={handleRequestClose}
                className="min-h-[42px] w-full sm:w-auto inline-flex items-center justify-center px-4 py-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-sm font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium tracking-wide shadow-[var(--z-shadow-card)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)]"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" />}
                <span>Save Settings</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
