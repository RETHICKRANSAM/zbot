import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import rehypeHighlight from 'rehype-highlight';
import { Check, Code2, Copy } from 'lucide-react';

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLAIN_PLUGINS = [rehypeSanitize];
const REHYPE_STREAM_CODE_PLUGINS = [
  rehypeSanitize,
  [rehypeHighlight, { detect: false, ignoreMissing: true }] as [typeof rehypeHighlight, { detect: boolean; ignoreMissing: boolean }],
];
const REHYPE_FINAL_CODE_PLUGINS = [
  rehypeSanitize,
  [rehypeHighlight, { detect: true, ignoreMissing: true }] as [typeof rehypeHighlight, { detect: boolean; ignoreMissing: boolean }],
];

interface CodeBlockProps {
  language: string;
  rawText: string;
  children: ReactNode;
}

function CodeBlock({ language, rawText, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="my-4 rounded-2xl overflow-hidden border border-[var(--z-border)] bg-[var(--z-code-bg)] shadow-[var(--z-shadow-card)]">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--z-border)] bg-[var(--z-code-header)] text-xs text-[var(--z-text-secondary)]">
        <div className="flex items-center gap-2">
          <Code2 className="w-3.5 h-3.5 text-[var(--z-accent)]" />
          <span className="font-mono font-medium lowercase text-[var(--z-text-primary)]">
            {language || 'text'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code block"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
      <pre className="p-4 overflow-x-auto text-[13px] leading-relaxed font-mono text-[var(--z-text-primary)]">{children}</pre>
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

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="leading-[1.72] text-[var(--z-text-primary)] last:mb-0">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-5 space-y-1.5 marker:text-[var(--z-accent)]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-1.5 marker:text-[var(--z-accent)] marker:font-medium">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-[1.68]">{children}</li>,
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
    <blockquote className="border-l-2 border-[var(--z-accent)] bg-[var(--z-highlight-soft)] py-2.5 pr-4 pl-4 rounded-r-xl italic text-[var(--z-text-secondary)]">
      {children}
    </blockquote>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[var(--z-accent)] underline decoration-[var(--z-border-strong)] underline-offset-3 hover:text-[var(--z-text-primary)] hover:decoration-[var(--z-accent)] transition-colors duration-150"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto my-4 rounded-2xl border border-[var(--z-border)] bg-[var(--z-code-bg)] shadow-[var(--z-shadow-card)]">
      <table className="min-w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  tr: ({ children }) => (
    <tr className="last:[&>td]:border-b-0 hover:bg-[var(--z-surface-hover)] transition-colors">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="border-b border-r last:border-r-0 border-[var(--z-border)] bg-[var(--z-code-header)] px-4 py-2.5 text-left font-semibold text-[var(--z-text-primary)]">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-r last:border-r-0 border-[var(--z-border)] px-4 py-2.5 text-[var(--z-text-primary)]">
      {children}
    </td>
  ),
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children, ...props }) => {
    const match = /language-([\w-]+)/.exec(className || '');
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
        className="px-1.5 py-0.5 rounded-md bg-[var(--z-highlight-soft)] border border-[var(--z-border)] font-mono text-[13px] text-[var(--z-text-primary)]"
        {...props}
      >
        {children}
      </code>
    );
  },
};

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
}: MarkdownRendererProps) {
  const rehypePlugins = useMemo(() => {
    const hasCodeBlock =
      content.includes('```') || content.includes('\n    ') || content.includes('\n\t');
    if (!hasCodeBlock) return REHYPE_PLAIN_PLUGINS;
    return isStreaming ? REHYPE_STREAM_CODE_PLUGINS : REHYPE_FINAL_CODE_PLUGINS;
  }, [content, isStreaming]);

  return (
    <div className="prose-container text-[15px] leading-[1.72] break-words space-y-3.5 text-[var(--z-text-primary)]">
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
