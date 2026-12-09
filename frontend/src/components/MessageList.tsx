import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  PenLine,
  RefreshCw,
  RotateCcw,
  Wand2,
} from 'lucide-react';
import type { ChatMessage, ImageRecord, WebSearchMetadata, WebSearchSource } from '../types/api';
import { BrandMark } from './BrandMark';
import { MarkdownRenderer } from './MarkdownRenderer';

interface MessageListProps {
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  isStreaming: boolean;
  retryNotice: string | null;
  onRetryLoad: () => void;
  onSelectPrompt: (prompt: string) => void;
  onRegenerate: (assistantMessageId: string) => void;
  onEditImage?: (image: ImageRecord) => void;
  onDownloadImage?: (image: ImageRecord) => void | Promise<void>;
}

const STARTER_PROMPTS = [
  {
    icon: BookOpen,
    title: 'Explain a concept',
    description: 'Break down complex ideas with clarity',
    prompt: 'Explain quantum computing fundamentals in clear, everyday terms.',
  },
  {
    icon: PenLine,
    title: 'Write something',
    description: 'Draft crisp copy, docs, or emails',
    prompt: 'Write a concise, thoughtful launch announcement for a minimal productivity app.',
  },
  {
    icon: Code2,
    title: 'Help me code',
    description: 'Debug, refactor, or architect cleanly',
    prompt: 'Write a clean Python function to merge two sorted lists and explain its time complexity.',
  },
  {
    icon: Compass,
    title: 'Explore an idea',
    description: 'Brainstorm structured possibilities together',
    prompt: 'What are the most promising real-time AI and developer workflow developments right now?',
  },
];

function formatMessageTime(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function sanitizeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return null;
}

function deduplicateSources(sources: WebSearchSource[] | undefined): WebSearchSource[] {
  if (!Array.isArray(sources) || sources.length === 0) return [];
  const seen = new Set<string>();
  const unique: WebSearchSource[] = [];
  for (const src of sources) {
    if (!src?.uri) continue;
    const safeUri = sanitizeHref(src.uri);
    if (!safeUri || seen.has(safeUri)) continue;
    seen.add(safeUri);
    unique.push({
      title: src.title || src.domain || safeUri,
      uri: safeUri,
      domain: src.domain,
    });
  }
  return unique;
}

function SearchGroundingFooter({ webSearch }: { webSearch: WebSearchMetadata | undefined }) {
  const [expanded, setExpanded] = useState(true);

  if (!webSearch) return null;

  if (webSearch.status === 'quota_exhausted' || webSearch.status === 'unavailable') {
    const headline =
      webSearch.status === 'quota_exhausted'
        ? 'Search quota exhausted.'
        : 'Web search temporarily unavailable.';
    const detail =
      webSearch.error && webSearch.error.trim() !== headline
        ? webSearch.error
        : 'Answered from general knowledge without live web results.';

    return (
      <div
        role="status"
        className="mt-3.5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-amber-soft)] px-3.5 py-2.5 text-xs text-[var(--z-text-primary)] flex items-start gap-2.5"
      >
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-amber)]" />
        <div className="space-y-0.5">
          <p className="font-semibold text-[var(--z-text-primary)]">{headline}</p>
          <p className="text-[var(--z-text-secondary)] leading-relaxed">{detail}</p>
        </div>
      </div>
    );
  }

  if (webSearch.status !== 'grounded') return null;

  const sources = deduplicateSources(webSearch.sources);

  return (
    <div className="mt-4 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] overflow-hidden">
      <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--z-accent-soft)] text-[var(--z-text-primary)] border border-[var(--z-border)] font-medium">
            <Globe className="w-3 h-3 text-[var(--z-accent)]" />
            <span>Web search completed.</span>
          </span>
          {webSearch.queries && webSearch.queries.length > 0 && (
            <span className="text-[11px] text-[var(--z-text-muted)] truncate max-w-[260px] sm:max-w-sm">
              Searched: {webSearch.queries.join(' · ')}
            </span>
          )}
        </div>

        {sources.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <span>Sources ({sources.length})</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>

      {sources.length > 0 && expanded && (
        <div className="px-3.5 pb-3 pt-2.5 border-t border-[var(--z-border)] grid grid-cols-1 sm:grid-cols-2 gap-2">
          {sources.map((src) => (
            <a
              key={src.uri}
              href={src.uri}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-surface)] hover:bg-[var(--z-surface-elevated)] hover:border-[var(--z-border-strong)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <div className="min-w-0 flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="w-6 h-6 rounded-lg bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-[10px] font-semibold text-[var(--z-accent)] flex items-center justify-center shrink-0 uppercase"
                >
                  {(src.domain || src.title || '?').charAt(0)}
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[var(--z-text-primary)] truncate">
                    {src.title}
                  </p>
                  {src.domain && (
                    <p className="text-[11px] text-[var(--z-text-muted)] truncate">
                      {src.domain}
                    </p>
                  )}
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 text-[var(--z-text-muted)] group-hover:text-[var(--z-accent)] shrink-0 transition-colors" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function GeneratedImageCard({
  image,
  isStreaming,
  onEditImage,
  onDownloadImage,
}: {
  image: ImageRecord;
  isStreaming: boolean;
  onEditImage?: (image: ImageRecord) => void;
  onDownloadImage?: (image: ImageRecord) => void | Promise<void>;
}) {
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (downloading) return;
    if (onDownloadImage) {
      setDownloading(true);
      try {
        await onDownloadImage(image);
      } finally {
        setDownloading(false);
      }
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = image.download_url || image.signed_url;
    anchor.download = `z-image-${image.id.slice(0, 8)}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  return (
    <div className="mb-3 rounded-xl overflow-hidden border border-[var(--z-border)] bg-[var(--z-surface-elevated)] shadow-xs">
      <div className="flex items-center justify-center bg-[var(--z-code-bg)] p-2.5">
        <img
          src={image.signed_url}
          alt={image.prompt}
          className="w-full max-w-lg max-h-[500px] object-contain rounded-lg"
          loading="lazy"
        />
      </div>
      <div className="px-3.5 py-2.5 border-t border-[var(--z-border)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0 flex items-center gap-2 text-[var(--z-text-secondary)]">
          <span className="px-2 py-0.5 rounded-md bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-[11px] font-medium text-[var(--z-text-primary)] shrink-0">
            {image.aspect_ratio}
          </span>
          <span className="truncate" title={image.prompt}>
            {image.prompt}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownload()}
            aria-label="Download generated image"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-input-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-primary)] font-medium transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            {downloading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--z-accent)]" />
            ) : (
              <Download className="w-3.5 h-3.5 text-[var(--z-accent)]" />
            )}
            <span>Download</span>
          </button>
          {onEditImage && (
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => onEditImage(image)}
              aria-label="Edit generated image"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] font-medium transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function AssistantActions({
  message,
  isStreaming,
  onRegenerate,
}: {
  message: ChatMessage;
  isStreaming: boolean;
  onRegenerate: (id: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timeLabel = formatMessageTime(message.created_at);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  if (message.status === 'streaming') return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-3 pt-2.5 border-t border-[var(--z-border)] text-xs text-[var(--z-text-muted)]">
      {message.content && (
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy response"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span className="text-[var(--z-accent)] font-medium">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      )}
      <button
        type="button"
        disabled={isStreaming}
        onClick={() => onRegenerate(message.id)}
        aria-label="Regenerate response"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] disabled:opacity-40 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        <span>Regenerate</span>
      </button>

      <div className="ml-auto flex items-center gap-2">
        {timeLabel && (
          <time dateTime={message.created_at} className="text-[11px] tabular-nums text-[var(--z-text-muted)]">
            {timeLabel}
          </time>
        )}
        {message.model && (
          <span className="px-2 py-0.5 rounded-md text-[11px] font-mono text-[var(--z-text-secondary)] bg-[var(--z-accent-soft)] border border-[var(--z-border)]">
            {message.model}
          </span>
        )}
      </div>
    </div>
  );
}

export function MessageList({
  messages,
  loading,
  error,
  isStreaming,
  retryNotice,
  onRetryLoad,
  onSelectPrompt,
  onRegenerate,
  onEditImage,
  onDownloadImage,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-8">
        <div className="max-w-3xl mx-auto space-y-5" aria-label="Loading conversation">
          {[1, 2, 3].map((i) => (
            <div key={i} className={`flex ${i % 2 === 1 ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`h-14 w-2/3 rounded-2xl border border-[var(--z-border)] animate-pulse ${
                  i % 2 === 1 ? 'bg-[var(--z-surface-solid)]/25' : 'bg-[var(--z-surface)]'
                }`}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error && messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="z-glass-elevated max-w-md w-full rounded-2xl p-6 text-center space-y-3.5 border-[var(--z-border-strong)]">
          <div className="w-10 h-10 mx-auto rounded-xl bg-[var(--z-amber-soft)] border border-[var(--z-border-strong)] flex items-center justify-center">
            <AlertCircle className="w-5 h-5 text-[var(--z-amber)]" />
          </div>
          <p className="text-sm text-[var(--z-text-primary)] leading-relaxed">{error}</p>
          <button
            type="button"
            onClick={onRetryLoad}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-sm font-semibold shadow-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  if (messages.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto flex items-center justify-center px-4 sm:px-6 py-10">
        <div className="max-w-2xl w-full text-center space-y-8 z-fade-up">
          <div className="space-y-3.5">
            <div className="inline-flex flex-col items-center gap-4">
              <BrandMark size="xl" glow />
            </div>

            <h2 className="text-3xl sm:text-[34px] font-semibold tracking-tight text-[var(--z-text-primary)]">
              What can I help you with?
            </h2>
            <p className="text-sm sm:text-base text-[var(--z-text-secondary)] max-w-md mx-auto leading-relaxed">
              Think, explore, create and discover with Z.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-left">
            {STARTER_PROMPTS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => onSelectPrompt(item.prompt)}
                  className="z-glass-panel group relative p-4 rounded-2xl hover:bg-[var(--z-surface-elevated)] hover:-translate-y-0.5 hover:border-[var(--z-border-strong)] transition-all duration-200 text-left space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-[var(--z-accent-soft)] border border-[var(--z-border)] group-hover:border-[var(--z-border-strong)] flex items-center justify-center text-[var(--z-accent)] transition-colors">
                      <Icon className="w-4 h-4" />
                    </div>
                    <ArrowUpRight className="w-4 h-4 text-[var(--z-text-muted)] group-hover:text-[var(--z-accent)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-[var(--z-text-primary)]">
                      {item.title}
                    </p>
                    <p className="text-xs text-[var(--z-text-muted)] leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-7">
      <div className="max-w-3xl mx-auto space-y-6" aria-live="polite">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const webSearch = msg.metadata?.web_search;
          const generatedImage = msg.metadata?.generated_image;
          const imageGenStatus = msg.metadata?.image_generation;
          const userTime = formatMessageTime(msg.created_at);

          if (isUser) {
            return (
              <div key={msg.id} className="flex flex-col items-end gap-1 z-fade-up">
                <div className="max-w-[82%] sm:max-w-[70%] rounded-2xl rounded-br-sm px-4 py-2.5 bg-[var(--z-user-bg)] text-[var(--z-user-text)] border border-[var(--z-border-strong)] text-[15px] leading-relaxed whitespace-pre-wrap shadow-[var(--z-shadow-card)]">
                  {msg.content}
                </div>
                {userTime && (
                  <time
                    dateTime={msg.created_at}
                    className="px-1 text-[10px] tabular-nums text-[var(--z-text-muted)]"
                  >
                    {userTime}
                  </time>
                )}
              </div>
            );
          }

          return (
            <div key={msg.id} className="flex items-start gap-3 z-fade-up">
              <BrandMark size="sm" className="mt-0.5" />

              <div className="z-glass-panel flex-1 min-w-0 rounded-2xl px-4 sm:px-5 py-3.5">
                {msg.status === 'streaming' && webSearch?.status === 'searching' && (
                  <div
                    role="status"
                    className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-xs font-medium text-[var(--z-text-primary)]"
                  >
                    <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-amber)] animate-pulse" />
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--z-accent)]" />
                    <span>Searching the web...</span>
                  </div>
                )}

                {msg.status === 'streaming' && imageGenStatus?.status === 'generating' && (
                  <div
                    role="status"
                    className="mb-3 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-surface-elevated)] px-4 py-3.5 flex items-center gap-3 text-xs font-medium text-[var(--z-text-primary)]"
                  >
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--z-accent)] shrink-0" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold flex items-center gap-1.5">
                        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-amber)] animate-pulse" />
                        <span>Generating image with Gemini...</span>
                      </p>
                      <p className="text-[11px] text-[var(--z-text-muted)] truncate">
                        {imageGenStatus.prompt}
                      </p>
                    </div>
                  </div>
                )}

                {msg.status === 'streaming' && !msg.content && !imageGenStatus && (
                  <div className="py-1.5 flex items-center gap-3 text-sm text-[var(--z-text-muted)]">
                    <span className="inline-flex gap-1.5 items-center">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] animate-bounce" />
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-amber)] opacity-85 animate-bounce [animation-delay:0.15s]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] opacity-60 animate-bounce [animation-delay:0.3s]" />
                    </span>
                    <span className="text-xs text-[var(--z-text-secondary)]">
                      {retryNotice || 'Generating response...'}
                    </span>
                  </div>
                )}

                {generatedImage && (
                  <GeneratedImageCard
                    image={generatedImage}
                    isStreaming={isStreaming}
                    onEditImage={onEditImage}
                    onDownloadImage={onDownloadImage}
                  />
                )}

                {msg.content && (
                  <div className="text-[var(--z-text-primary)]">
                    <MarkdownRenderer content={msg.content} />
                  </div>
                )}

                <SearchGroundingFooter webSearch={webSearch} />

                {msg.status === 'stopped' && (
                  <span className="inline-flex items-center gap-1.5 mt-2.5 px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-[var(--z-surface-elevated)] border border-[var(--z-border)] text-[var(--z-text-muted)]">
                    <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-amber)]" />
                    <span>Generation stopped</span>
                  </span>
                )}

                {msg.status === 'error' && (
                  <div className="mt-2.5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-amber-soft)] px-3.5 py-2.5 text-xs text-[var(--z-text-primary)] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 min-w-0">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--z-amber)]" />
                      <span>
                        {(typeof msg.metadata?.error_message === 'string' && msg.metadata.error_message) ||
                          'Failed to generate response.'}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={() => onRegenerate(msg.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--z-surface-elevated)] border border-[var(--z-border)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-primary)] font-medium shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-40"
                    >
                      <RotateCcw className="w-3 h-3 text-[var(--z-accent)]" />
                      <span>Retry</span>
                    </button>
                  </div>
                )}

                <AssistantActions
                  message={msg}
                  isStreaming={isStreaming}
                  onRegenerate={onRegenerate}
                />
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
