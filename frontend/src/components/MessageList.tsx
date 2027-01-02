import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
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
  FileText,
  Globe,
  Loader2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  DocumentCitation,
  FeedbackRating,
  ImageRecord,
  VoicePlaybackState,
  WebSearchMetadata,
  WebSearchSource,
} from '../types/api';
import { BrandMark } from './BrandMark';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface MessageListProps {
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  isStreaming: boolean;
  retryNotice: string | null;
  onRetryLoad: () => void;
  onSelectPrompt: (prompt: string) => void;
  onRegenerate: (assistantMessageId: string) => void;
  onEditMessage?: (content: string) => void;
  onSaveEditMessage?: (messageId: string, content: string) => void | Promise<void>;
  onEditImage?: (image: ImageRecord) => void;
  onDownloadImage?: (image: ImageRecord) => void | Promise<void>;
  feedbackEnabled?: boolean;
  feedbackByMessageId?: Record<string, FeedbackRating>;
  onSubmitFeedback?: (messageId: string, rating: FeedbackRating) => void | Promise<void>;
  voiceEnabled?: boolean;
  voicePlayback?: VoicePlaybackState;
  onPlayVoice?: (message: ChatMessage) => void;
  onPauseVoice?: () => void;
  onResumeVoice?: () => void;
  onStopVoice?: () => void;
  onFallbackBrowserVoice?: (message: ChatMessage) => void;
}

const STARTER_PROMPTS = [
  {
    icon: Compass,
    title: 'Explore a topic',
    description: 'Unpack complex ideas with quiet clarity',
    prompt: 'Explain quantum computing fundamentals in clear, everyday terms.',
  },
  {
    icon: Code2,
    title: 'Build something',
    description: 'Design, write, or refine production code',
    prompt: 'Write a clean Python function to merge two sorted lists and explain its time complexity.',
  },
  {
    icon: BookOpen,
    title: 'Learn with Z',
    description: 'Study concepts step by step at your pace',
    prompt: 'Guide me through the core ideas of distributed consensus like a patient mentor.',
  },
  {
    icon: Globe,
    title: 'Search the web',
    description: 'Find current facts with grounded sources',
    prompt: 'What are the most promising real-time AI and developer workflow developments right now?',
  },
];

function getEditorialGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning.';
  if (hour < 18) return 'Good afternoon.';
  return 'Good evening.';
}

function getSourceDomain(src: WebSearchSource): string {
  const raw = src.domain?.trim();
  if (raw) {
    return raw.replace(/^www\./i, '');
  }
  try {
    return new URL(src.uri).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function SourceFavicon({ src }: { src: WebSearchSource }) {
  const domain = getSourceDomain(src);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [domain]);

  const initial = (domain.charAt(0) || src.title.charAt(0) || 'W').toUpperCase();

  if (!domain || failed) {
    return (
      <span
        aria-hidden="true"
        className="w-4 h-4 rounded-[4px] bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-[9px] font-semibold leading-none text-[var(--z-text-primary)] inline-flex items-center justify-center shrink-0 select-none"
      >
        {initial}
      </span>
    );
  }

  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32`}
      alt=""
      aria-hidden="true"
      width={16}
      height={16}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-4 h-4 rounded-[4px] shrink-0 object-contain bg-[var(--z-code-header)]"
    />
  );
}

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

function formatPublishedDate(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  let date: Date;
  if (dateOnly) {
    const year = Number.parseInt(dateOnly[1], 10);
    const month = Number.parseInt(dateOnly[2], 10) - 1;
    const day = Number.parseInt(dateOnly[3], 10);
    date = new Date(Date.UTC(year, month, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
  } else {
    date = new Date(trimmed);
    if (Number.isNaN(date.getTime())) return null;
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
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
    const publishedDate =
      typeof src.published_date === 'string' && formatPublishedDate(src.published_date)
        ? src.published_date.trim()
        : undefined;
    unique.push({
      title: src.title || src.domain || safeUri,
      uri: safeUri,
      domain: src.domain,
      ...(publishedDate ? { published_date: publishedDate } : {}),
    });
  }
  return unique;
}

function SearchGroundingFooter({
  webSearch,
  sources: precomputedSources,
}: {
  webSearch: WebSearchMetadata | undefined;
  sources?: WebSearchSource[];
}) {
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
        className="mt-4 rounded-2xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg))] px-4 py-3 text-xs text-[var(--z-text-primary)] flex items-start gap-2.5"
      >
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-highlight)]" />
        <div className="space-y-0.5 min-w-0">
          <p className="font-semibold text-[var(--z-text-primary)]">{headline}</p>
          <p className="text-[var(--z-text-secondary)] leading-relaxed break-words">{detail}</p>
        </div>
      </div>
    );
  }

  if (webSearch.status !== 'grounded') return null;

  const sources = precomputedSources ?? deduplicateSources(webSearch.sources);
  const queryLabel = webSearch.queries && webSearch.queries.length > 0 ? webSearch.queries.join(' · ') : '';

  return (
    <div className="mt-5 rounded-2xl border border-[var(--z-border)] bg-[var(--glass-bg)] overflow-hidden">
      <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--z-accent-soft)] text-[var(--z-text-primary)] border border-[var(--z-border)] font-medium">
            <Globe className="w-3 h-3 text-[var(--z-accent)]" />
            <span>Web search completed.</span>
          </span>
          {queryLabel && (
            <span
              title={queryLabel}
              className="text-[11px] text-[var(--z-text-muted)] truncate max-w-[260px] sm:max-w-sm"
            >
              Searched: {queryLabel}
            </span>
          )}
        </div>

        {sources.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-full text-[11px] font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <span>Sources ({sources.length})</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>

      {sources.length > 0 && expanded && (
        <div className="px-3.5 pb-3.5 pt-3 border-t border-[var(--z-border)] grid grid-cols-1 sm:grid-cols-2 gap-2">
          {sources.map((src, idx) => {
            const formattedDate = formatPublishedDate(src.published_date);
            const metaLine = [src.domain, formattedDate].filter(Boolean).join(' · ');
            return (
              <a
                key={src.uri}
                href={src.uri}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-border-strong)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="w-5 h-5 rounded-md bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-[10px] font-semibold text-[var(--z-text-primary)] flex items-center justify-center shrink-0 tabular-nums"
                  >
                    {idx + 1}
                  </span>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SourceFavicon src={src} />
                      <p className="text-xs font-medium text-[var(--z-text-primary)] truncate">
                        {src.title}
                      </p>
                    </div>
                    {metaLine && (
                      <p className="text-[11px] text-[var(--z-text-muted)] truncate">
                        {metaLine}
                      </p>
                    )}
                  </div>
                </div>
                <ExternalLink className="w-3.5 h-3.5 text-[var(--z-text-muted)] group-hover:text-[var(--z-accent)] shrink-0 transition-colors duration-150" />
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DocumentCitationsFooter({ citations }: { citations: DocumentCitation[] | undefined }) {
  const [expanded, setExpanded] = useState(true);

  if (!Array.isArray(citations) || citations.length === 0) return null;

  return (
    <div className="mt-4 rounded-2xl border border-[var(--z-border)] bg-[var(--glass-bg)] overflow-hidden">
      <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--z-accent-soft)] text-[var(--z-text-primary)] border border-[var(--z-border)] font-medium">
            <FileText className="w-3 h-3 text-[var(--z-accent)]" />
            <span>From your documents</span>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 py-1 rounded-full text-[11px] font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <span>Citations ({citations.length})</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="px-3.5 pb-3.5 pt-3 border-t border-[var(--z-border)] grid grid-cols-1 sm:grid-cols-2 gap-2">
          {citations.map((cite, idx) => {
            const label = cite.label || `${cite.document_name || 'Document'}, p. ${cite.page}`;
            const pageLabel =
              Number.isFinite(cite.page) && cite.page > 0 ? `Page ${cite.page}` : '';
            const simLabel =
              typeof cite.similarity === 'number' && Number.isFinite(cite.similarity)
                ? `${Math.round(cite.similarity * 100)}% match`
                : '';
            const meta = [pageLabel, simLabel].filter(Boolean).join(' · ');

            return (
              <div
                key={`${cite.document_id}-${cite.page}-${idx}`}
                className="flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))]"
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="w-6 h-6 rounded-lg bg-[var(--z-accent-soft)] border border-[var(--z-border)] flex items-center justify-center shrink-0 text-[var(--z-accent)]"
                  >
                    <FileText className="w-3 h-3" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[var(--z-text-primary)] truncate" title={label}>
                      {label}
                    </p>
                    {meta && (
                      <p className="text-[11px] text-[var(--z-text-muted)] truncate">{meta}</p>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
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
    <div className="mb-3.5 rounded-2xl overflow-hidden border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] shadow-[inset_0_1px_0_var(--z-glass-specular-soft),var(--z-shadow-card)]">
      <div className="flex items-center justify-center bg-[var(--z-code-bg)] p-3">
        <img
          src={image.signed_url}
          alt={image.prompt}
          className="w-full max-w-lg max-h-[500px] object-contain rounded-xl"
          loading="lazy"
        />
      </div>
      <div className="px-4 py-3 border-t border-[var(--z-border)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="min-w-0 flex items-center gap-2 text-[var(--z-text-secondary)]">
          <span className="px-2 py-0.5 rounded-md bg-[var(--z-code-header)] border border-[var(--z-border)] text-[11px] font-medium text-[var(--z-text-primary)] shrink-0">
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
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-full border border-[var(--z-border-strong)] bg-[var(--z-code-bg)] hover:border-[var(--z-accent)] hover:bg-[var(--glass-bg-hover)] text-[var(--z-text-primary)] font-medium transition-all duration-150 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            {downloading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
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
              className="inline-flex items-center gap-1.5 min-h-[34px] px-3.5 py-1.5 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] font-medium transition-all duration-150 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
  feedbackEnabled = false,
  feedbackRating,
  onSubmitFeedback,
  voiceEnabled = false,
  voicePlayback,
  onPlayVoice,
  onPauseVoice,
  onResumeVoice,
  onStopVoice,
  onFallbackBrowserVoice,
}: {
  message: ChatMessage;
  isStreaming: boolean;
  onRegenerate: (id: string) => void;
  feedbackEnabled?: boolean;
  feedbackRating?: FeedbackRating;
  onSubmitFeedback?: (messageId: string, rating: FeedbackRating) => void | Promise<void>;
  voiceEnabled?: boolean;
  voicePlayback?: VoicePlaybackState;
  onPlayVoice?: (message: ChatMessage) => void;
  onPauseVoice?: () => void;
  onResumeVoice?: () => void;
  onStopVoice?: () => void;
  onFallbackBrowserVoice?: (message: ChatMessage) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeLabel = formatMessageTime(message.created_at);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // clipboard unavailable
    }
  };

  if (message.status === 'streaming') return null;

  const showVoiceControls = Boolean(voiceEnabled && message.content.trim());
  const isVoiceTarget = voicePlayback?.messageId === message.id;
  const voiceStatus = isVoiceTarget ? voicePlayback?.status ?? 'idle' : 'idle';
  const keepActionsVisible = isVoiceTarget && voiceStatus !== 'idle';

  return (
    <div
      className={`mt-2.5 pt-0.5 transition-opacity duration-150 ${
        keepActionsVisible
          ? 'opacity-100'
          : 'opacity-90 sm:opacity-0 sm:group-hover/assistant:opacity-100 sm:focus-within:opacity-100'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1 text-xs text-[var(--z-text-muted)]">
        {message.content && (
          <button
            type="button"
            onClick={handleCopy}
            title="Copy response"
            aria-label="Copy response"
            className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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

        {showVoiceControls && (
          <>
            {voiceStatus === 'loading' ? (
              <div className="inline-flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--z-border)] bg-[var(--glass-bg)] text-[var(--z-text-primary)] font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                  <span>Loading audio...</span>
                </span>
                <button
                  type="button"
                  onClick={() => onStopVoice?.()}
                  title="Cancel voice playback"
                  aria-label="Cancel voice playback"
                  className="inline-flex items-center gap-1 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
              </div>
            ) : voiceStatus === 'playing' ? (
              <div className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-flex items-center gap-[2px] px-2.5 py-1 rounded-full bg-[var(--z-accent-soft)] border border-[var(--z-border)] h-8 sm:h-7"
                >
                  <span className="w-[2px] h-1.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none" />
                  <span className="w-[2px] h-3 rounded-full bg-[var(--z-highlight)] animate-pulse motion-reduce:animate-none [animation-delay:120ms]" />
                  <span className="w-[2px] h-2.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none [animation-delay:240ms]" />
                  <span className="w-[2px] h-3.5 rounded-full bg-[var(--z-highlight)] animate-pulse motion-reduce:animate-none [animation-delay:90ms]" />
                </span>
                <button
                  type="button"
                  onClick={() => onPauseVoice?.()}
                  title="Pause voice playback"
                  aria-label="Pause voice playback"
                  className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] text-[var(--z-text-primary)] hover:bg-[var(--glass-bg)] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Pause className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                  <span>Pause</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStopVoice?.()}
                  title="Stop voice playback"
                  aria-label="Stop voice playback"
                  className="inline-flex items-center gap-1 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            ) : voiceStatus === 'paused' ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onResumeVoice?.()}
                  title="Resume voice playback"
                  aria-label="Resume voice playback"
                  className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] text-[var(--z-text-primary)] hover:bg-[var(--glass-bg)] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Play className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                  <span>Resume</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStopVoice?.()}
                  title="Stop voice playback"
                  aria-label="Stop voice playback"
                  className="inline-flex items-center gap-1 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onPlayVoice?.(message)}
                title="Listen"
                aria-label="Play voice response"
                className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Listen</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          disabled={isStreaming}
          onClick={() => onRegenerate(message.id)}
          title="Regenerate response"
          aria-label="Regenerate response"
          className="inline-flex items-center gap-1.5 min-h-[34px] sm:min-h-[30px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] disabled:opacity-40 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Regenerate</span>
        </button>

        {feedbackEnabled && onSubmitFeedback && message.status === 'completed' && !message.id.startsWith('temp-') && (
          <div role="group" aria-label="Response feedback" className="inline-flex items-center gap-0.5 ml-0.5">
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => void onSubmitFeedback(message.id, 1)}
              aria-label="Mark response helpful"
              aria-pressed={feedbackRating === 1}
              title="Helpful"
              className={`inline-flex items-center justify-center min-h-[34px] min-w-[34px] sm:min-h-[30px] sm:min-w-[30px] p-1.5 rounded-full border transition-all duration-150 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                feedbackRating === 1
                  ? 'border-[var(--z-accent)] bg-[var(--z-accent)] text-[var(--z-accent-contrast)]'
                  : 'border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)]'
              }`}
            >
              <ThumbsUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => void onSubmitFeedback(message.id, -1)}
              aria-label="Mark response not helpful"
              aria-pressed={feedbackRating === -1}
              title="Not helpful"
              className={`inline-flex items-center justify-center min-h-[34px] min-w-[34px] sm:min-h-[30px] sm:min-w-[30px] p-1.5 rounded-full border transition-all duration-150 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                feedbackRating === -1
                  ? 'border-[var(--z-accent)] bg-[var(--z-accent)] text-[var(--z-accent-contrast)]'
                  : 'border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)]'
              }`}
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="ml-auto flex items-center gap-2">
          {timeLabel && (
            <time dateTime={message.created_at} className="text-[11px] tabular-nums text-[var(--z-text-muted)]">
              {timeLabel}
            </time>
          )}
          {message.model && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono text-[var(--z-text-secondary)] bg-[var(--z-code-header)] border border-[var(--z-border)]">
              {message.model}
            </span>
          )}
        </div>
      </div>

      {showVoiceControls && isVoiceTarget && voiceStatus === 'error' && voicePlayback?.error && (
        <div
          role="alert"
          className="mt-2.5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] px-3 py-2.5 text-xs text-[var(--z-text-primary)] flex flex-wrap items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2 min-w-0 flex-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--z-highlight)]" />
            <span className="break-words">{voicePlayback.error}</span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onFallbackBrowserVoice &&
              typeof window !== 'undefined' &&
              'speechSynthesis' in window && (
                <button
                  type="button"
                  onClick={() => onFallbackBrowserVoice(message)}
                  className="inline-flex items-center gap-1 min-h-[26px] px-2.5 py-0.5 rounded-full bg-[var(--z-code-bg)] border border-[var(--z-border)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-[var(--z-text-primary)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Volume2 className="w-3 h-3 text-[var(--z-accent)]" />
                  <span>Use browser voice</span>
                </button>
              )}
            <button
              type="button"
              onClick={() => onStopVoice?.()}
              aria-label="Dismiss voice playback error"
              className="p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function UserMessageRow({
  msg,
  isStreaming,
  onEditMessage,
  onSaveEditMessage,
}: {
  msg: ChatMessage;
  isStreaming: boolean;
  onEditMessage?: (content: string) => void;
  onSaveEditMessage?: (messageId: string, content: string) => void | Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.content);
  const [savingEdit, setSavingEdit] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userTime = formatMessageTime(msg.created_at);

  useEffect(() => {
    setEditDraft(msg.content);
  }, [msg.content]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyPrompt = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const canInlineEdit = Boolean(onSaveEditMessage && !msg.id.startsWith('temp-'));

  const handleStartEdit = () => {
    if (canInlineEdit) {
      setEditDraft(msg.content);
      setIsEditing(true);
    } else if (onEditMessage) {
      onEditMessage(msg.content);
    }
  };

  const handleCancelEdit = () => {
    if (savingEdit) return;
    setEditDraft(msg.content);
    setIsEditing(false);
  };

  const handleSubmitEdit = async () => {
    if (!onSaveEditMessage || savingEdit) return;
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setSavingEdit(true);
    try {
      await onSaveEditMessage(msg.id, trimmed);
      setIsEditing(false);
    } finally {
      setSavingEdit(false);
    }
  };

  if (isEditing) {
    return (
      <div className="flex flex-col items-end gap-2 z-fade-up">
        <div className="w-full max-w-[92%] sm:max-w-[78%] rounded-[22px] p-3 bg-[var(--z-user-bg)] text-[var(--z-user-text)] border border-[var(--z-border-strong)] backdrop-blur-[14px] shadow-[var(--z-shadow-card)] space-y-2.5">
          <textarea
            aria-label="Edit message content"
            rows={3}
            autoFocus
            disabled={savingEdit}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                handleCancelEdit();
              } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmitEdit();
              }
            }}
            className="w-full resize-y rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] px-3 py-2 text-[15px] leading-relaxed text-[var(--z-text-primary)] focus:outline-none focus:border-[var(--z-accent)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-50"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={savingEdit}
              onClick={handleCancelEdit}
              className="min-h-[32px] px-3 py-1 rounded-full border border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingEdit || !editDraft.trim()}
              onClick={() => void handleSubmitEdit()}
              className="min-h-[32px] inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-xs font-semibold disabled:opacity-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              {savingEdit && <Loader2 className="w-3 h-3 animate-spin motion-reduce:animate-none" />}
              <span>Save &amp; Resend</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group/user flex flex-col items-end gap-1.5 z-msg-enter">
      <div className="max-w-[85%] sm:max-w-[74%] rounded-[20px] rounded-br-[6px] px-4 sm:px-5 py-3 bg-[var(--z-user-bg)] text-[var(--z-user-text)] border border-[var(--z-border)] backdrop-blur-[12px] text-[15px] leading-[1.65] whitespace-pre-wrap break-words shadow-[inset_0_1px_0_var(--z-glass-specular-soft),var(--z-shadow-card)]">
        {msg.content}
      </div>
      <div className="flex items-center justify-end gap-1 px-0.5 text-[11px] text-[var(--z-text-muted)] opacity-90 sm:opacity-0 sm:group-hover/user:opacity-100 sm:focus-within:opacity-100 transition-opacity duration-150">
        {msg.content && (
          <button
            type="button"
            onClick={handleCopyPrompt}
            title="Copy prompt"
            aria-label="Copy prompt"
            className="inline-flex items-center gap-1 min-h-[28px] px-2 py-1 rounded-full hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-[var(--z-accent)]" />
                <span className="text-[var(--z-accent)] font-medium">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        )}
        {(canInlineEdit || onEditMessage) && msg.content && (
          <button
            type="button"
            disabled={isStreaming}
            onClick={handleStartEdit}
            title="Edit prompt"
            aria-label="Edit prompt"
            className="inline-flex items-center gap-1 min-h-[28px] px-2 py-1 rounded-full hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)] disabled:opacity-40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <Pencil className="w-3 h-3" />
            <span>Edit</span>
          </button>
        )}
        {userTime && (
          <time dateTime={msg.created_at} className="px-1 tabular-nums text-[var(--z-text-muted)]">
            {userTime}
          </time>
        )}
      </div>
    </div>
  );
}

interface MessageRowProps {
  msg: ChatMessage;
  isStreaming: boolean;
  retryNotice: string | null;
  onRegenerate: (assistantMessageId: string) => void;
  onEditMessage?: (content: string) => void;
  onSaveEditMessage?: (messageId: string, content: string) => void | Promise<void>;
  onEditImage?: (image: ImageRecord) => void;
  onDownloadImage?: (image: ImageRecord) => void;
  feedbackEnabled?: boolean;
  feedbackRating?: FeedbackRating;
  onSubmitFeedback?: (messageId: string, rating: FeedbackRating) => void | Promise<void>;
  voiceEnabled?: boolean;
  voicePlayback?: VoicePlaybackState;
  onPlayVoice?: (message: ChatMessage) => void;
  onPauseVoice?: () => void;
  onResumeVoice?: () => void;
  onStopVoice?: () => void;
  onFallbackBrowserVoice?: (message: ChatMessage) => void;
}

const MessageRow = memo(
  function MessageRow({
    msg,
    isStreaming,
    retryNotice,
    onRegenerate,
    onEditMessage,
    onSaveEditMessage,
    onEditImage,
    onDownloadImage,
    feedbackEnabled,
    feedbackRating,
    onSubmitFeedback,
    voiceEnabled,
    voicePlayback,
    onPlayVoice,
    onPauseVoice,
    onResumeVoice,
    onStopVoice,
    onFallbackBrowserVoice,
  }: MessageRowProps) {
    if (msg.role === 'user') {
      return (
        <UserMessageRow
          msg={msg}
          isStreaming={isStreaming}
          onEditMessage={onEditMessage}
          onSaveEditMessage={onSaveEditMessage}
        />
      );
    }

    const webSearch = msg.metadata?.web_search;
    const groundedSources =
      webSearch?.status === 'grounded' ? deduplicateSources(webSearch.sources) : [];
    const documentCitations = msg.metadata?.document_citations;
    const generatedImage = msg.metadata?.generated_image;
    const imageGenStatus = msg.metadata?.image_generation;
    const isSearchingWeb = msg.status === 'streaming' && webSearch?.status === 'searching';
    const isGeneratingImage =
      msg.status === 'streaming' && imageGenStatus?.status === 'generating';
    const showDefaultStreamingIndicator =
      msg.status === 'streaming' && !msg.content && !isGeneratingImage && !isSearchingWeb;
    const showInlineRetryNotice =
      msg.status === 'streaming' && Boolean(retryNotice) && !showDefaultStreamingIndicator;

    return (
      <div className="group/assistant flex items-start gap-3.5 sm:gap-4 z-msg-enter">
        <BrandMark size="sm" className="mt-0.5 shrink-0" />

        <div className="flex-1 min-w-0 pt-0.5">
          {isSearchingWeb && (
            <div
              role="status"
              className="mb-3 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--glass-bg-strong,var(--glass-bg))] border border-[var(--z-border)] text-xs font-medium text-[var(--z-text-primary)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)]"
            >
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none"
              />
              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
              <span>Searching the web...</span>
            </div>
          )}

          {isGeneratingImage && (
            <div
              role="status"
              className="mb-3.5 rounded-2xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg))] px-4 py-3.5 flex items-center gap-3 text-xs font-medium text-[var(--z-text-primary)]"
            >
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--z-accent)] shrink-0" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-semibold flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none"
                  />
                  <span>Generating image with Gemini...</span>
                </p>
                <p className="text-[11px] text-[var(--z-text-muted)] truncate">
                  {imageGenStatus.prompt}
                </p>
              </div>
            </div>
          )}

          {showDefaultStreamingIndicator && (
            <div role="status" className="py-2 flex items-center gap-3 text-sm text-[var(--z-text-muted)]">
              <span className="inline-flex gap-1.5 items-center" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none" />
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] opacity-75 animate-pulse motion-reduce:animate-none [animation-delay:180ms]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)] opacity-50 animate-pulse motion-reduce:animate-none [animation-delay:360ms]" />
              </span>
              <span className="text-xs text-[var(--z-text-secondary)]">
                {retryNotice || 'Generating response...'}
              </span>
            </div>
          )}

          {showInlineRetryNotice && retryNotice && (
            <div
              role="status"
              className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--glass-bg-strong,var(--glass-bg))] border border-[var(--z-border)] text-xs text-[var(--z-text-secondary)]"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)] shrink-0" />
              <span>{retryNotice}</span>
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

          {Boolean(msg.content) && (
            <div className="text-[var(--z-text-primary)]">
              <MarkdownRenderer
                content={msg.content}
                isStreaming={msg.status === 'streaming'}
                webSources={groundedSources}
              />
            </div>
          )}

          <SearchGroundingFooter webSearch={webSearch} sources={groundedSources} />

          <DocumentCitationsFooter citations={documentCitations} />

          {msg.status === 'stopped' && (
            <span className="inline-flex items-center gap-1.5 mt-3 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--z-code-header)] border border-[var(--z-border)] text-[var(--z-text-muted)]">
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-highlight)]" />
              <span>Generation stopped</span>
            </span>
          )}

          {msg.status === 'error' && (
            <div
              role="alert"
              className="mt-3 rounded-2xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] px-4 py-3 text-xs text-[var(--z-text-primary)] flex flex-wrap items-center justify-between gap-2.5"
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--z-highlight)]" />
                <span className="break-words">
                  {(typeof msg.metadata?.error_message === 'string' && msg.metadata.error_message) ||
                    'Failed to generate response.'}
                </span>
              </span>
              <button
                type="button"
                disabled={isStreaming}
                onClick={() => onRegenerate(msg.id)}
                className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1.5 rounded-full bg-[var(--z-code-bg)] border border-[var(--z-border-strong)] hover:border-[var(--z-accent)] hover:bg-[var(--glass-bg-hover)] text-[var(--z-text-primary)] font-medium shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-40"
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
            feedbackEnabled={feedbackEnabled}
            feedbackRating={feedbackRating}
            onSubmitFeedback={onSubmitFeedback}
            voiceEnabled={voiceEnabled}
            voicePlayback={voicePlayback}
            onPlayVoice={onPlayVoice}
            onPauseVoice={onPauseVoice}
            onResumeVoice={onResumeVoice}
            onStopVoice={onStopVoice}
            onFallbackBrowserVoice={onFallbackBrowserVoice}
          />
        </div>
      </div>
    );
  },
  (prev, next) => {
    if (prev.msg !== next.msg) return false;
    if (prev.isStreaming !== next.isStreaming) return false;
    if (prev.msg.status === 'streaming' && prev.retryNotice !== next.retryNotice) return false;
    if (prev.voiceEnabled !== next.voiceEnabled) return false;
    if (prev.feedbackEnabled !== next.feedbackEnabled) return false;
    if (prev.feedbackRating !== next.feedbackRating) return false;
    if (
      prev.onRegenerate !== next.onRegenerate ||
      prev.onEditMessage !== next.onEditMessage ||
      prev.onSaveEditMessage !== next.onSaveEditMessage ||
      prev.onSubmitFeedback !== next.onSubmitFeedback ||
      prev.onEditImage !== next.onEditImage ||
      prev.onDownloadImage !== next.onDownloadImage ||
      prev.onPlayVoice !== next.onPlayVoice ||
      prev.onPauseVoice !== next.onPauseVoice ||
      prev.onResumeVoice !== next.onResumeVoice ||
      prev.onStopVoice !== next.onStopVoice ||
      prev.onFallbackBrowserVoice !== next.onFallbackBrowserVoice
    ) {
      return false;
    }
    const prevVoiceActive = prev.voicePlayback?.messageId === prev.msg.id;
    const nextVoiceActive = next.voicePlayback?.messageId === next.msg.id;
    if (prevVoiceActive || nextVoiceActive) {
      return (
        prevVoiceActive === nextVoiceActive &&
        prev.voicePlayback?.status === next.voicePlayback?.status &&
        prev.voicePlayback?.error === next.voicePlayback?.error
      );
    }
    return true;
  }
);

export function MessageList({
  messages,
  loading,
  error,
  isStreaming,
  retryNotice,
  onRetryLoad,
  onSelectPrompt,
  onRegenerate,
  onEditMessage,
  onSaveEditMessage,
  onEditImage,
  onDownloadImage,
  feedbackEnabled,
  feedbackByMessageId,
  onSubmitFeedback,
  voiceEnabled,
  voicePlayback,
  onPlayVoice,
  onPauseVoice,
  onResumeVoice,
  onStopVoice,
  onFallbackBrowserVoice,
}: MessageListProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastMessage = messages[messages.length - 1];
  const prevTailRole = messages.length >= 2 ? messages[messages.length - 2]?.role : undefined;
  const lastContent = lastMessage?.content;
  const lastStatus = lastMessage?.status;
  const lastSearchStatus = lastMessage?.metadata?.web_search?.status;
  const lastDocCitationsCount = Array.isArray(lastMessage?.metadata?.document_citations)
    ? lastMessage.metadata.document_citations.length
    : 0;
  const lastImageGenStatus = lastMessage?.metadata?.image_generation?.status;
  const lastGeneratedImageId = lastMessage?.metadata?.generated_image?.id;
  const hasFeed = !loading && !(error && messages.length === 0) && messages.length > 0;

  const isPinnedToBottomRef = useRef(true);
  const prevMessageCountRef = useRef(messages.length);
  const prevStreamingRef = useRef(isStreaming);
  const prevAutoScrollStreamingRef = useRef(isStreaming);
  const prevLastStatusRef = useRef(lastStatus);
  const isProgrammaticSmoothScrollRef = useRef(false);
  const smoothScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollTopRef = useRef(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const clearSmoothScrollGuard = useCallback(() => {
    isProgrammaticSmoothScrollRef.current = false;
    if (smoothScrollTimerRef.current !== null) {
      clearTimeout(smoothScrollTimerRef.current);
      smoothScrollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearSmoothScrollGuard();
  }, [clearSmoothScrollGuard]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScrollEnd = () => {
      clearSmoothScrollGuard();
    };
    el.addEventListener('scrollend', handleScrollEnd);
    return () => {
      el.removeEventListener('scrollend', handleScrollEnd);
    };
  }, [clearSmoothScrollGuard, hasFeed]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = currentTop;
    const distance = el.scrollHeight - currentTop - el.clientHeight;
    const nearBottom = distance <= 80;

    if (isProgrammaticSmoothScrollRef.current) {
      if (nearBottom) {
        clearSmoothScrollGuard();
        isPinnedToBottomRef.current = true;
        setShowScrollToBottom(false);
        return;
      }
      // Cancel programmatic smooth-scroll suppression if the user manually scrolls upward.
      if (currentTop < prevTop - 2) {
        clearSmoothScrollGuard();
      } else {
        return;
      }
    }

    isPinnedToBottomRef.current = nearBottom;
    setShowScrollToBottom(!nearBottom && messages.length > 0);
  }, [clearSmoothScrollGuard, messages.length]);

  const performScrollToBottom = useCallback(
    (behavior: ScrollBehavior) => {
      const el = scrollRef.current;
      if (el && typeof el.scrollTo === 'function') {
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (behavior === 'smooth' && distance > 80) {
          isProgrammaticSmoothScrollRef.current = true;
          lastScrollTopRef.current = el.scrollTop;
          if (smoothScrollTimerRef.current !== null) {
            clearTimeout(smoothScrollTimerRef.current);
          }
          smoothScrollTimerRef.current = setTimeout(() => {
            isProgrammaticSmoothScrollRef.current = false;
            smoothScrollTimerRef.current = null;
          }, 700);
        } else {
          clearSmoothScrollGuard();
        }
        el.scrollTo({ top: el.scrollHeight, behavior });
        return;
      }
      clearSmoothScrollGuard();
      bottomRef.current?.scrollIntoView?.({ behavior, block: 'end' });
    },
    [clearSmoothScrollGuard]
  );

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
      performScrollToBottom(behavior);
    },
    [performScrollToBottom]
  );

  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;

    const wasStreaming = prevAutoScrollStreamingRef.current;
    const prevLastStatus = prevLastStatusRef.current;
    prevAutoScrollStreamingRef.current = isStreaming;
    prevLastStatusRef.current = lastStatus;

    const addedCount = messages.length - prevCount;
    const userJustSentMessage =
      addedCount > 0 &&
      (lastMessage?.role === 'user' || (addedCount >= 2 && prevTailRole === 'user'));

    if (userJustSentMessage) {
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
    }

    if (isPinnedToBottomRef.current) {
      const justFinishedStreaming =
        (wasStreaming && !isStreaming) ||
        (prevLastStatus === 'streaming' && lastStatus !== 'streaming');
      if (justFinishedStreaming) {
        setShowScrollToBottom(false);
      }
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const behavior: ScrollBehavior =
        isStreaming ||
        lastStatus === 'streaming' ||
        justFinishedStreaming ||
        prevCount === 0 ||
        prefersReducedMotion
          ? 'auto'
          : 'smooth';
      performScrollToBottom(behavior);
    }
  }, [
    messages.length,
    lastMessage?.role,
    prevTailRole,
    lastContent,
    lastStatus,
    lastSearchStatus,
    lastDocCitationsCount,
    lastImageGenStatus,
    lastGeneratedImageId,
    isStreaming,
    performScrollToBottom,
  ]);

  useEffect(() => {
    if (!hasFeed) {
      clearSmoothScrollGuard();
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
      return;
    }
    const parent = rootRef.current?.parentElement;
    if (!parent || typeof MutationObserver === 'undefined') return;

    let rafId: number | null = null;
    const syncScroll = () => {
      const el = scrollRef.current;
      if (el && isPinnedToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    };

    const observer = new MutationObserver(() => {
      if (!isPinnedToBottomRef.current) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncScroll();
      });
    });

    observer.observe(parent, { attributes: true, attributeFilter: ['style'] });
    return () => {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [hasFeed, clearSmoothScrollGuard]);

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = isStreaming;

    if (isStreaming) {
      if (lastSearchStatus === 'searching') {
        setLiveAnnouncement('Web search in progress.');
      } else if (lastImageGenStatus === 'generating') {
        setLiveAnnouncement('Image generation in progress.');
      } else if (!wasStreaming) {
        setLiveAnnouncement('Z is replying.');
      }
      return;
    }

    if (wasStreaming && !isStreaming && lastMessage?.role === 'assistant') {
      if (lastStatus === 'stopped') {
        setLiveAnnouncement('Assistant stopped generating.');
      } else if (lastStatus === 'error') {
        setLiveAnnouncement('Assistant encountered an error.');
      } else {
        setLiveAnnouncement('Assistant response complete.');
      }
    }
  }, [isStreaming, lastMessage?.role, lastStatus, lastSearchStatus, lastImageGenStatus]);

  if (loading) {
    return (
      <div
        className="flex-1 overflow-y-auto px-4 sm:px-6 pt-[calc(3.5rem+env(safe-area-inset-top,0px)+1.25rem)]"
        style={{ paddingBottom: 'calc(var(--z-composer-height, 10.5rem) + 1.5rem)' }}
      >
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading conversation"
          className="max-w-[820px] mx-auto space-y-7"
        >
          <div className="flex justify-end">
            <div className="h-11 w-48 sm:w-64 rounded-2xl rounded-br-sm border border-[var(--z-border)] bg-[var(--z-skeleton-strong,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="flex items-start gap-3 sm:gap-4">
            <div className="w-8 h-8 rounded-xl border border-[var(--z-border)] bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none shrink-0" />
            <div className="flex-1 space-y-2.5 pt-1">
              <div className="h-4 w-5/6 rounded-lg bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
              <div className="h-4 w-full rounded-lg bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
              <div className="h-4 w-2/3 rounded-lg bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
            </div>
          </div>
          <div className="flex justify-end">
            <div className="h-10 w-36 sm:w-52 rounded-2xl rounded-br-sm border border-[var(--z-border)] bg-[var(--z-skeleton-strong,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="flex items-start gap-3 sm:gap-4">
            <div className="w-8 h-8 rounded-xl border border-[var(--z-border)] bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none shrink-0" />
            <div className="flex-1 space-y-2.5 pt-1">
              <div className="h-4 w-4/5 rounded-lg bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
              <div className="h-4 w-1/2 rounded-lg bg-[var(--z-skeleton-bg,var(--z-surface))] animate-pulse motion-reduce:animate-none" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error && messages.length === 0) {
    return (
      <div
        className="flex-1 overflow-y-auto flex flex-col px-4 sm:px-6 pt-[calc(3.5rem+env(safe-area-inset-top,0px)+1.25rem)]"
        style={{ paddingBottom: 'calc(var(--z-composer-height, 10.5rem) + 1.5rem)' }}
      >
        <div
          role="alert"
          className="my-auto mx-auto z-glass-panel max-w-md w-full rounded-2xl p-6 text-center space-y-4 border-[var(--z-border-strong)]"
        >
          <div className="w-10 h-10 mx-auto rounded-xl bg-[var(--z-accent-soft)] border border-[var(--z-border-strong)] flex items-center justify-center">
            <AlertCircle className="w-5 h-5 text-[var(--z-highlight)]" />
          </div>
          <p className="text-sm text-[var(--z-text-primary)] leading-relaxed break-words">{error}</p>
          <button
            type="button"
            onClick={onRetryLoad}
            className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-2 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-sm font-semibold shadow-sm transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  if (messages.length === 0) {
    const greeting = getEditorialGreeting();
    return (
      <div
        className="flex-1 overflow-y-auto px-4 sm:px-6 pt-[calc(3.5rem+env(safe-area-inset-top,0px)+1rem)]"
        style={{ paddingBottom: 'calc(var(--z-composer-height, 10.5rem) + 1.5rem)' }}
      >
        <div className="min-h-full flex flex-col py-8 sm:py-12">
          <div className="relative my-auto max-w-[820px] w-full mx-auto text-center space-y-10 sm:space-y-12">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-0 w-[340px] sm:w-[580px] h-[260px] rounded-full bg-[var(--z-accent-soft)] blur-3xl z-aura-breathe"
            />
            <div className="relative space-y-5">
              <div className="inline-flex flex-col items-center gap-5">
                <div className="z-stagger" style={{ '--z-delay': '0ms' } as React.CSSProperties}>
                  <BrandMark size="lg" glow />
                </div>
                <p
                  className="z-stagger text-[11px] font-medium uppercase tracking-[0.26em] text-[var(--z-text-muted)]"
                  style={{ '--z-delay': '70ms' } as React.CSSProperties}
                >
                  Intelligence, Refined.
                </p>
              </div>

              <h1
                className="z-stagger font-editorial text-[40px] sm:text-[56px] font-medium tracking-[-0.025em] leading-[1.06] text-[var(--z-text-primary)]"
                style={{ '--z-delay': '140ms' } as React.CSSProperties}
              >
                <span className="block">{greeting}</span>
                <span className="block text-[var(--z-text-secondary)]">What shall we explore?</span>
              </h1>
              <p
                className="z-stagger text-sm sm:text-[15px] text-[var(--z-text-secondary)] max-w-md mx-auto leading-relaxed"
                style={{ '--z-delay': '210ms' } as React.CSSProperties}
              >
                Think deeper. Create freely. Discover more.
              </p>
            </div>

            <div className="relative grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-[680px] mx-auto text-left">
              {STARTER_PROMPTS.map((item, idx) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => onSelectPrompt(item.prompt)}
                    style={{ '--z-delay': `${270 + idx * 65}ms` } as React.CSSProperties}
                    className="group z-stagger z-sheen-card z-glass-card px-4 py-3.5 sm:px-5 sm:py-4 rounded-2xl hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.99] transition-all duration-200 motion-reduce:transition-none motion-reduce:hover:translate-y-0 text-left flex items-start gap-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <div className="w-8 h-8 rounded-xl bg-[var(--z-accent-soft)] border border-[var(--z-border)] group-hover:border-[var(--z-border-strong)] group-hover:scale-105 flex items-center justify-center text-[var(--z-accent)] shrink-0 mt-0.5 transition-all duration-200 motion-reduce:group-hover:scale-100">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[13.5px] font-semibold text-[var(--z-text-primary)] truncate">
                          {item.title}
                        </p>
                        <ArrowUpRight className="w-3.5 h-3.5 text-[var(--z-text-muted)] group-hover:text-[var(--z-accent)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 shrink-0 transition-all duration-200 motion-reduce:transition-none" />
                      </div>
                      <p className="text-xs text-[var(--z-text-secondary)] truncate">
                        {item.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative flex-1 flex flex-col min-h-0">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 sm:px-6 pt-[calc(3.5rem+env(safe-area-inset-top,0px)+1.25rem)]"
      >
        <div className="max-w-[820px] mx-auto space-y-8 sm:space-y-9">
          {error && (
            <div
              role="alert"
              className="sticky top-2 z-10 rounded-2xl border border-[var(--z-border-strong)] bg-[var(--z-surface-elevated)] backdrop-blur-[20px] px-4 py-3 text-xs text-[var(--z-text-primary)] flex flex-wrap items-center justify-between gap-2.5 shadow-[var(--z-shadow-card)]"
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0 text-[var(--z-highlight)]" />
                <span className="break-words">{error}</span>
              </span>
              <button
                type="button"
                onClick={onRetryLoad}
                className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1.5 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-xs font-semibold shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}

          {messages.map((msg) => (
            <MessageRow
              key={msg.id}
              msg={msg}
              isStreaming={isStreaming}
              retryNotice={retryNotice}
              onRegenerate={onRegenerate}
              onEditMessage={onEditMessage}
              onSaveEditMessage={onSaveEditMessage}
              onEditImage={onEditImage}
              onDownloadImage={onDownloadImage}
              feedbackEnabled={feedbackEnabled}
              feedbackRating={feedbackByMessageId?.[msg.id]}
              onSubmitFeedback={onSubmitFeedback}
              voiceEnabled={voiceEnabled}
              voicePlayback={voicePlayback}
              onPlayVoice={onPlayVoice}
              onPauseVoice={onPauseVoice}
              onResumeVoice={onResumeVoice}
              onStopVoice={onStopVoice}
              onFallbackBrowserVoice={onFallbackBrowserVoice}
            />
          ))}
        </div>
        <div
          aria-hidden="true"
          className="shrink-0"
          style={{ height: 'calc(var(--z-composer-height, 10.5rem) + 1.5rem)' }}
        />
        <div ref={bottomRef} />
      </div>

      {showScrollToBottom && (
        <div
          className="pointer-events-none absolute inset-x-0 z-10 flex justify-center px-4"
          style={{ bottom: 'calc(var(--z-composer-height, 10rem) - 0.35rem)' }}
        >
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            aria-label="Scroll to bottom"
            className="pointer-events-auto inline-flex items-center justify-center w-8 h-8 rounded-full bg-[var(--glass-bg-strong,var(--z-composer-bg))] backdrop-blur-[20px] border border-[var(--z-border-strong)] text-[var(--z-text-primary)] hover:bg-[var(--glass-bg-hover)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft),var(--z-shadow-card)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
