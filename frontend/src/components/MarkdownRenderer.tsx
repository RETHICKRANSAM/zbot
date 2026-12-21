import {
  Children,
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
    <div className="my-4 rounded-2xl overflow-hidden border border-[var(--glass-border)] bg-[#FAFAFA] dark:bg-[rgba(17,17,19,0.92)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65),0_8px_24px_-12px_rgba(9,9,9,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_12px_30px_-14px_rgba(0,0,0,0.65)]">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--glass-border)] bg-[rgba(9,9,9,0.035)] dark:bg-[rgba(255,255,255,0.035)] text-xs text-[var(--text-secondary)]">
        <div className="flex items-center gap-2 min-w-0">
          <Code2 className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
          <span className="font-mono font-medium lowercase truncate text-[var(--text-primary)]">
            {language || 'text'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code block"
          className="inline-flex items-center gap-1.5 min-h-[28px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-all duration-150 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
      <pre className="p-4 overflow-x-auto text-[13px] leading-[1.65] font-mono text-[var(--text-primary)]">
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
      className="px-1.5 py-0.5 rounded-md bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] font-mono text-[13px] text-[var(--text-primary)]"
      {...props}
    >
      {children}
    </code>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="leading-[1.75] text-[var(--text-primary)]">{children}</p>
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
  li: ({ children }) => <li className="leading-[1.68] space-y-2">{children}</li>,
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
    <h1 className="text-xl font-semibold tracking-tight text-[var(--z-text-primary)] mt-6 mb-2.5">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-lg font-semibold tracking-tight text-[var(--z-text-primary)] mt-5 mb-2">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-base font-semibold tracking-tight text-[var(--z-text-primary)] mt-4 mb-1.5">
      {children}
    </h3>
  ),
  hr: () => <hr className="my-5 border-0 border-t border-[var(--z-border)]" />,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-[var(--accent-silver)] bg-[var(--glass-bg)] py-2.5 pr-4 pl-4 rounded-r-xl italic text-[var(--text-secondary)] space-y-2">
      {children}
    </blockquote>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[var(--z-accent)] underline decoration-[var(--glass-highlight)] underline-offset-4 hover:text-[var(--text-primary)] hover:decoration-[var(--z-accent)] transition-colors duration-150"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto my-4 rounded-2xl border border-[var(--glass-border)] bg-[#FAFAFA] dark:bg-[rgba(17,17,19,0.92)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65),0_8px_24px_-12px_rgba(9,9,9,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_12px_30px_-14px_rgba(0,0,0,0.6)]">
      <table className="min-w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  tr: ({ children }) => (
    <tr className="last:[&>td]:border-b-0 hover:bg-[var(--glass-bg)] transition-colors">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="border-b border-r last:border-r-0 border-[var(--glass-border)] bg-[rgba(9,9,9,0.04)] dark:bg-[rgba(255,255,255,0.04)] px-4 py-2.5 text-left font-semibold text-[var(--text-primary)] [&_code]:whitespace-nowrap">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-r last:border-r-0 border-[var(--glass-border)] px-4 py-2.5 text-[var(--text-primary)] [&_code]:whitespace-nowrap">
      {children}
    </td>
  ),
  pre: MarkdownPre,
  code: MarkdownCode,
};

export interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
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
    <div
      data-streaming={isStreaming && content ? 'true' : undefined}
      className={`prose-container text-[15px] leading-[1.75] break-words space-y-4 text-[var(--text-primary)] ${streamingCursorClasses}`}
    >
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
