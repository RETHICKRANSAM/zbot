import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Globe, ImagePlus, Mic, MicOff, Paperclip, Square, X } from 'lucide-react';
import type { FeatureFlags } from '../types/api';

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface ComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  isStreaming: boolean;
  disabled?: boolean;
  features: FeatureFlags;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  onAttachFile?: (file: File) => void;
  imageGenerationEnabled?: boolean;
  onUploadImage?: (file: File) => void;
  models?: string[];
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  isStreaming,
  disabled = false,
  features,
  webSearchEnabled = true,
  onToggleWebSearch,
  onAttachFile,
  imageGenerationEnabled = false,
  onUploadImage,
  models,
  selectedModel,
  onSelectModel,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  const speechCtor =
    typeof window !== 'undefined'
      ? ((window as unknown as Record<string, unknown>).SpeechRecognition ||
          (window as unknown as Record<string, unknown>).webkitSpeechRecognition)
      : undefined;
  const voiceSupported = Boolean(features.voice && typeof speechCtor === 'function');

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isStreaming && value.trim() && !disabled) {
        onSend();
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFileName(file.name);
    onAttachFile?.(file);
    e.target.value = '';
  };

  const handleImageUploadChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onUploadImage?.(file);
  };

  const handleToggleVoice = () => {
    if (!voiceSupported || typeof speechCtor !== 'function') return;
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    try {
      const Ctor = speechCtor as new () => SpeechRecognitionInstance;
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onresult = (event) => {
        const lastIdx = event.results.length - 1;
        const transcript = event.results[lastIdx]?.[0]?.transcript?.trim();
        if (transcript) {
          onChange(value ? `${value.trimEnd()} ${transcript}` : transcript);
        }
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  return (
    <div className="sticky bottom-0 z-10 shrink-0 px-4 sm:px-6 pt-3 pb-4 bg-gradient-to-t from-[var(--z-bg)] via-[var(--z-bg)]/90 to-transparent">
      <div className="max-w-3xl mx-auto">
        <div className="z-glass-elevated rounded-2xl p-2.5 transition-all duration-200">
          {selectedFileName && (
            <div className="px-2 pb-2 flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-accent-soft)] border border-[var(--z-border-strong)] text-xs font-medium text-[var(--z-text-primary)]">
                <Paperclip className="w-3 h-3 text-[var(--z-accent)] shrink-0" />
                <span className="max-w-[200px] truncate">{selectedFileName}</span>
                <button
                  type="button"
                  onClick={() => setSelectedFileName(null)}
                  aria-label="Remove attached file"
                  className="p-0.5 rounded text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            </div>
          )}

          <div className="flex items-end gap-2 rounded-xl px-1 py-0.5 transition-all duration-150 focus-within:bg-[var(--z-input-bg)]/55 focus-within:ring-1 focus-within:ring-[var(--z-amber)]/35">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder="Ask Z Chatbot anything... (Shift+Enter for new line)"
              aria-label="Message input"
              className="flex-1 resize-none bg-transparent px-2.5 py-2 text-[15px] leading-relaxed text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none max-h-[200px] disabled:opacity-60"
            />

            {voiceSupported && (
              <button
                type="button"
                disabled={isStreaming || disabled}
                onClick={handleToggleVoice}
                aria-label={listening ? 'Stop voice input' : 'Start voice input'}
                title={listening ? 'Stop voice input' : 'Voice input'}
                className={`relative p-2.5 rounded-xl border transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                  listening
                    ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] border-transparent ring-2 ring-[var(--z-amber)]/45 shadow-sm'
                    : 'border-[var(--z-border)] bg-[var(--z-input-bg)] text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)]'
                }`}
              >
                {listening && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--z-amber)]"
                  />
                )}
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
            )}

            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                title="Stop generating"
                className="p-2.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 shadow-sm transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onSend}
                disabled={!value.trim() || disabled}
                aria-label="Send message"
                title="Send message"
                className="p-2.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:scale-100 disabled:hover:bg-[var(--z-accent)] shadow-sm transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 px-1.5 mt-2 border-t border-[var(--z-border)]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {features.documents && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.txt,.md,.csv,.json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach document"
                    title="Attach document"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span>Attach</span>
                  </button>
                </>
              )}

              {imageGenerationEnabled && onUploadImage && (
                <>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleImageUploadChange}
                    className="hidden"
                    aria-label="Upload photo file"
                  />
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => imageInputRef.current?.click()}
                    aria-label="Upload image to edit"
                    title="Upload PNG, JPG, or WebP image to edit"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <ImagePlus className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span className="hidden sm:inline">Upload image</span>
                  </button>
                </>
              )}

              {features.web_search && onToggleWebSearch && (
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={onToggleWebSearch}
                  aria-pressed={webSearchEnabled}
                  aria-label={webSearchEnabled ? 'Disable web search' : 'Enable web search'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                    webSearchEnabled
                      ? 'bg-[var(--z-accent-soft)] text-[var(--z-text-primary)] border border-[var(--z-border-strong)]'
                      : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] border border-transparent'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full ${
                      webSearchEnabled ? 'bg-[var(--z-amber)]' : 'bg-[var(--z-text-muted)] opacity-50'
                    }`}
                  />
                  <Globe className={`w-3.5 h-3.5 ${webSearchEnabled ? 'text-[var(--z-accent)]' : ''}`} />
                  <span>{webSearchEnabled ? 'Web Search: Auto' : 'Web Search: Off'}</span>
                </button>
              )}

              {models && models.length > 0 && onSelectModel && (
                <select
                  aria-label="Select AI model"
                  value={selectedModel || models[0]}
                  disabled={isStreaming || disabled}
                  onChange={(e) => onSelectModel(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-input-bg)] text-[11px] font-mono text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] focus:outline-none focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] transition-colors max-w-[165px] truncate disabled:opacity-45"
                >
                  {models.map((m) => (
                    <option key={m} value={m} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <span className="hidden sm:inline text-[11px] text-[var(--z-text-muted)]">
              Enter to send · Shift+Enter for new line
            </span>
          </div>
        </div>
        <p className="mt-2 text-center text-[11px] text-[var(--z-text-muted)]">
          Z Chatbot may make mistakes. Verify important details.
        </p>
      </div>
    </div>
  );
}
