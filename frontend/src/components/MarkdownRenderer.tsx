import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import { Check, Code2, Copy } from 'lucide-react';
import type { WebSearchSource } from '../types/api';

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLAIN_PLUGINS = [rehypeSanitize];
const REHYPE_STREAM_CODE_PLUGINS = [
  rehypeSanitize,
  [rehypeHighlight, { detect: false, ignoreMissing: true }] as [
    typeof rehypeHighlight,
    { detect: boolean; ignoreMissing: boolean },
  ],
];
const REHYPE_FINAL_CODE_PLUGINS = [
  rehypeSanitize,
  [rehypeHighlight, { detect: true, ignoreMissing: true }] as [
    typeof rehypeHighlight,
    { detect: boolean; ignoreMissing: boolean },
  ],
];

const PreBlockContext = createContext(false);
const WebSourcesContext = createContext<readonly WebSearchSource[]>([]);

const INLINE_CITATION_RE = /\[(\d{1,2})\]/g;

function sanitizeCitationHref(raw: string): string | null {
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

function linkifyInlineCitations(children: ReactNode, sources: readonly WebSearchSource[]): ReactNode {
  if (!sources.length) return children;

  const transformNode = (node: ReactNode, keyPrefix: string): ReactNode => {
    if (typeof node === 'string') {
      if (!node.includes('[')) return node;
      INLINE_CITATION_RE.lastIndex = 0;
      const parts: ReactNode[] = [];
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      let matchedAny = false;

      while ((match = INLINE_CITATION_RE.exec(node)) !== null) {
        const num = Number.parseInt(match[1], 10);
        const source = num >= 1 && num <= sources.length ? sources[num - 1] : undefined;
        const safeHref = source ? sanitizeCitationHref(source.uri) : null;
        if (!source || !safeHref) {
          continue;
        }
        matchedAny = true;
        if (match.index > lastIndex) {
          parts.push(node.slice(lastIndex, match.index));
        }
        const label = source.published_date
          ? `${source.title} (${source.published_date})`
          : source.title;
        parts.push(
          <a
            key={`${keyPrefix}-c-${match.index}-${num}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            title={label}
            aria-label={`Source ${num}: ${source.title}`}
            data-citation-index={num}
            className="inline-flex items-center justify-center min-w-[1.2rem] h-[1.1rem] px-1 mx-0.5 -translate-y-0.5 align-middle rounded-[5px] border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] text-[10px] font-semibold leading-none tabular-nums text-[var(--z-text-primary)] no-underline hover:bg-[var(--z-accent)] hover:text-[var(--z-accent-contrast)] hover:border-[var(--z-accent)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            {num}
          </a>
        );
        lastIndex = match.index + match[0].length;
      }

      if (!matchedAny) return node;
      if (lastIndex < node.length) {
        parts.push(node.slice(lastIndex));
      }
      return parts;
    }

    if (Array.isArray(node)) {
      return node.map((item, idx) => transformNode(item, `${keyPrefix}-${idx}`));
    }

    // Never rewrite citations inside links, inline code, or code blocks.
    if (isValidElement<{ children?: ReactNode }>(node)) {
      if (
        node.type === 'a' ||
        node.type === 'code' ||
        node.type === 'pre' ||
        node.type === MarkdownCode ||
        node.type === MarkdownPre
      ) {
        return node;
      }
      // ReactMarkdown passes custom component functions for nested elements (e.g. strong/em).
      // Only descend into plain formatting tags so we never mutate interactive elements.
      if (
        node.type === 'strong' ||
        node.type === 'em' ||
        node.type === 'del' ||
        node.type === 'span'
      ) {
        const nextChildren = transformNode(node.props.children, `${keyPrefix}-el`);
        if (nextChildren === node.props.children) return node;
        return cloneElement(node, undefined, nextChildren);
      }
    }

    return node;
  };

  return Children.toArray(children).map((child, idx) => transformNode(child, `k-${idx}`));
}

function CitedText({ children }: { children: ReactNode }) {
  const sources = useContext(WebSourcesContext);
  return <>{linkifyInlineCitations(children, sources)}</>;
}

interface CodeBlockProps {
  language: string;
  rawText: string;
  children: ReactNode;
}

function CodeBlock({ language, rawText, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      await navigator.clipboard.writeText(rawText);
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

  return (
    <div className="my-4 rounded-2xl overflow-hidden border border-[var(--z-border)] bg-[var(--z-code-bg)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft),var(--z-shadow-card)]">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--z-border)] bg-[var(--z-code-header)] text-xs text-[var(--z-text-secondary)]">
        <div className="flex items-center gap-2 min-w-0">
          <Code2 className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
          <span className="font-mono font-medium lowercase truncate text-[var(--z-text-primary)] tracking-[0.01em]">
            {language || 'text'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code block"
          className="inline-flex items-center gap-1.5 min-h-[28px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-all duration-150 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span className="font-medium text-[var(--z-accent)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-[var(--z-text-muted)]" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-[13px] leading-[1.68] font-mono text-[var(--z-text-primary)]">
        {children}
      </pre>
    </div>
  );
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

function getCodeBlockMeta(children: ReactNode): { language: string; rawText: string } {
  let language = '';
  for (const child of Children.toArray(children)) {
    if (isValidElement<{ className?: string }>(child)) {
      const cls = typeof child.props?.className === 'string' ? child.props.className : '';
      const match = /language-([^\s]+)/.exec(cls);
      if (match?.[1]) {
        language = match[1];
        break;
      }
    }
  }
  return {
    language,
    rawText: extractText(children).replace(/\n$/, ''),
  };
}

function MarkdownPre({ children }: ComponentPropsWithoutRef<'pre'>) {
  const { language, rawText } = getCodeBlockMeta(children);
  return (
    <PreBlockContext.Provider value={true}>
      <CodeBlock language={language} rawText={rawText}>
        {children}
      </CodeBlock>
    </PreBlockContext.Provider>
  );
}

function MarkdownCode({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) {
  const inPre = useContext(PreBlockContext);
  if (inPre) {
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  }

  const match = /language-([^\s]+)/.exec(className || '');
  const rawText = extractText(children).replace(/\n$/, '');
  const isBlock = Boolean(match) || rawText.includes('\n') || (className || '').includes('hljs');

  if (isBlock) {
    return (
      <CodeBlock language={match?.[1] || ''} rawText={rawText}>
        <code className={className} {...props}>
          {children}
        </code>
      </CodeBlock>
    );
  }

  return (
    <code
      className="px-1.5 py-[1px] rounded-[6px] bg-[var(--z-code-header)] border border-[var(--z-border)] font-mono text-[0.86em] text-[var(--z-text-primary)]"
      {...props}
    >
      {children}
    </code>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="leading-[1.75] text-[var(--z-text-primary)]">
      <CitedText>{children}</CitedText>
    </p>
  ),
  ul: ({ className, children }) => {
    const isTaskList = Boolean(className?.includes('contains-task-list'));
    return (
      <ul
        className={`space-y-1.5 marker:text-[var(--z-accent)] ${
          isTaskList
            ? 'list-none pl-0'
            : 'list-disc pl-5 [&:has(input[type=checkbox])]:list-none [&:has(input[type=checkbox])]:pl-0'
        }`}
      >
        {children}
      </ul>
    );
  },
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-1.5 marker:text-[var(--z-accent)] marker:font-medium">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-[1.72] space-y-2">
      <CitedText>{children}</CitedText>
    </li>
  ),
  input: ({ type, checked, disabled, ...props }) => {
    if (type === 'checkbox') {
      return (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          disabled={disabled}
          readOnly
          className="mr-2 h-3.5 w-3.5 align-middle rounded border-[var(--z-border-strong)] accent-[var(--z-accent)] bg-[var(--z-input-bg)]"
          {...props}
        />
      );
    }
    return <input type={type} {...props} />;
  },
  h1: ({ children }) => (
    <h1 className="font-editorial text-[26px] font-medium tracking-[-0.015em] leading-[1.2] text-[var(--z-text-primary)] mt-6 first:mt-0 mb-2.5">
      <CitedText>{children}</CitedText>
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-[18px] font-semibold tracking-[-0.01em] leading-[1.3] text-[var(--z-text-primary)] mt-5 first:mt-0 mb-2">
      <CitedText>{children}</CitedText>
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-[15.5px] font-semibold tracking-[-0.005em] leading-[1.35] text-[var(--z-text-primary)] mt-4 first:mt-0 mb-1.5">
      <CitedText>{children}</CitedText>
    </h3>
  ),
  hr: () => <hr className="my-6 border-0 border-t border-[var(--z-border)]" />,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-[var(--z-accent)] bg-[var(--z-accent-soft)] py-2.5 pr-4 pl-4 rounded-r-xl italic text-[var(--z-text-secondary)] space-y-2">
      <CitedText>{children}</CitedText>
    </blockquote>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[var(--z-text-primary)] underline decoration-[var(--z-accent)] decoration-1 underline-offset-[3px] hover:decoration-2 hover:text-[var(--z-accent)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded-sm"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto my-4 rounded-2xl border border-[var(--z-border)] bg-[var(--z-code-bg)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft),var(--z-shadow-card)]">
      <table className="min-w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  tr: ({ children }) => (
    <tr className="last:[&>td]:border-b-0 hover:bg-[var(--z-surface-hover)] transition-colors duration-150">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="border-b border-r last:border-r-0 border-[var(--z-border)] bg-[var(--z-code-header)] px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-[0.04em] text-[var(--z-text-primary)] [&_code]:whitespace-nowrap">
      <CitedText>{children}</CitedText>
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-r last:border-r-0 border-[var(--z-border)] px-4 py-2.5 text-[var(--z-text-primary)] [&_code]:whitespace-nowrap">
      <CitedText>{children}</CitedText>
    </td>
  ),
  pre: MarkdownPre,
  code: MarkdownCode,
};

export interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
  webSources?: readonly WebSearchSource[];
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
  webSources = [],
}: MarkdownRendererProps) {
  const rehypePlugins = useMemo(() => {
    const hasCodeBlock =
      content.includes('```') ||
      content.includes('~~~') ||
      /^(?: {4}|\t)/m.test(content);
    if (!hasCodeBlock) return REHYPE_PLAIN_PLUGINS;
    return isStreaming ? REHYPE_STREAM_CODE_PLUGINS : REHYPE_FINAL_CODE_PLUGINS;
  }, [content, isStreaming]);

  const streamingCursorClasses =
    isStreaming && content
      ? '[&>p:last-child]:after:content-[""] [&>p:last-child]:after:inline-block [&>p:last-child]:after:w-[7px] [&>p:last-child]:after:h-[15px] [&>p:last-child]:after:ml-1 [&>p:last-child]:after:align-text-bottom [&>p:last-child]:after:rounded-[2px] [&>p:last-child]:after:bg-[var(--z-accent)] [&>p:last-child]:after:animate-pulse motion-reduce:[&>p:last-child]:after:animate-none [&:not(:has(>p:last-child))]:after:content-[""] [&:not(:has(>p:last-child))]:after:block [&:not(:has(>p:last-child))]:after:w-2 [&:not(:has(>p:last-child))]:after:h-4 [&:not(:has(>p:last-child))]:after:mt-1.5 [&:not(:has(>p:last-child))]:after:rounded-[2px] [&:not(:has(>p:last-child))]:after:bg-[var(--z-accent)] [&:not(:has(>p:last-child))]:after:animate-pulse motion-reduce:[&:not(:has(>p:last-child))]:after:animate-none'
      : '';

  return (
    <WebSourcesContext.Provider value={webSources}>
      <div
        data-streaming={isStreaming && content ? 'true' : undefined}
        className={`prose-container text-[15px] leading-[1.75] break-words space-y-4 text-[var(--z-text-primary)] ${streamingCursorClasses}`}
      >
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={rehypePlugins}
          components={MARKDOWN_COMPONENTS}
        >
          {content}
        </ReactMarkdown>
      </div>
    </WebSourcesContext.Provider>
  );
});
