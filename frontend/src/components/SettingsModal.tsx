import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, X } from 'lucide-react';
import type { PublicConfig, ThemeMode, UpdateSettingsPayload, UserSettings } from '../types/api';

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
}: SettingsModalProps) {
  const [displayName, setDisplayName] = useState('');
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('gpt-4o-mini');
  const [temperature, setTemperature] = useState(0.4);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [webSearchEnabled, setWebSearchEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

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
    setSaveError(null);
    setSavedNotice(false);
  }, [isOpen, settings]);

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
