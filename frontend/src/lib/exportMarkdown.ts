import type {
  ChatMessage,
  Conversation,
  DocumentCitation,
  WebSearchSource,
} from '../types/api';

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString();
}

function getSafeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function escapeLinkLabel(label: string): string {
  return label.replace(/[\r\n]+/g, ' ').replace(/([\\[\]])/g, '\\$1').trim();
}

function formatRoleHeader(role: ChatMessage['role']): string {
  if (role === 'user') return 'You';
  if (role === 'assistant') return 'Assistant';
  return 'System';
}

function formatWebCitations(sources: WebSearchSource[]): string[] {
  const validLines: string[] = [];
  for (const source of sources) {
    if (!source?.uri) continue;
    const safeUrl = getSafeHttpUrl(source.uri);
    if (!safeUrl) continue;
    const rawTitle = source.title || source.domain || safeUrl;
    const label = escapeLinkLabel(rawTitle) || safeUrl;
    const domainSuffix = source.domain ? ` (${source.domain.replace(/[\r\n]+/g, ' ').trim()})` : '';
    validLines.push(`- [${label}](${safeUrl})${domainSuffix}`);
  }
  if (validLines.length === 0) return [];
  return ['**Web Sources:**', '', ...validLines];
}

function formatDocumentCitations(citations: DocumentCitation[]): string[] {
  const lines: string[] = [];
  for (const cite of citations) {
    const name = (cite.document_name || 'Document').replace(/[\r\n]+/g, ' ').trim();
    const label = (cite.label || `${name}, p. ${cite.page}`).replace(/[\r\n]+/g, ' ').trim();
    const pagePart = Number.isFinite(cite.page) && cite.page > 0 ? `page ${cite.page}` : '';
    const simPart =
      typeof cite.similarity === 'number' && Number.isFinite(cite.similarity)
        ? `${Math.round(cite.similarity * 100)}% match`
        : '';
    const meta = [pagePart, simPart].filter(Boolean).join(', ');
    lines.push(meta ? `- ${label} (${meta})` : `- ${label}`);
  }
  if (lines.length === 0) return [];
  return ['**Document Citations:**', '', ...lines];
}

export function buildExportFilename(title: string): string {
  const cleaned = (title || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${cleaned || 'conversation'}.md`;
}

export function formatConversationMarkdown(
  conversation: Conversation,
  messages: ChatMessage[],
  exportedAt: Date = new Date()
): string {
  const safeTitle = (conversation.title || 'Untitled Conversation').replace(/[\r\n]+/g, ' ').trim();
  const lines: string[] = [`# ${safeTitle}`, ''];

  if (conversation.created_at) {
    lines.push(`- **Created:** ${formatTimestamp(conversation.created_at)}`);
  }
  if (conversation.updated_at) {
    lines.push(`- **Updated:** ${formatTimestamp(conversation.updated_at)}`);
  }
  lines.push(`- **Exported:** ${exportedAt.toISOString()}`);
  lines.push('');

  if (messages.length === 0) {
    lines.push('_No messages in this conversation._');
    lines.push('');
    return lines.join('\n');
  }

  for (const message of messages) {
    lines.push('---', '');
    lines.push(`## ${formatRoleHeader(message.role)}`);

    const metaParts: string[] = [];
    if (message.created_at) {
      metaParts.push(formatTimestamp(message.created_at));
    }
    if (message.model) {
      metaParts.push(message.model);
    }
    if (message.status && message.status !== 'completed') {
      metaParts.push(message.status);
    }
    if (metaParts.length > 0) {
      lines.push(`_${metaParts.join(' · ')}_`);
    }

    lines.push('');
    const content = (message.content || '').trim();
    lines.push(content || '_Empty message._');
    lines.push('');

    const webSources = message.metadata?.web_search?.sources;
    if (Array.isArray(webSources) && webSources.length > 0) {
      const webLines = formatWebCitations(webSources);
      if (webLines.length > 0) {
        lines.push(...webLines, '');
      }
    }

    const docCitations = message.metadata?.document_citations;
    if (Array.isArray(docCitations) && docCitations.length > 0) {
      const docLines = formatDocumentCitations(docCitations);
      if (docLines.length > 0) {
        lines.push(...docLines, '');
      }
    }
  }

  return lines.join('\n');
}

export function downloadConversationMarkdown(
  conversation: Conversation,
  messages: ChatMessage[],
  filename?: string
): string {
  const markdown = formatConversationMarkdown(conversation, messages);
  const resolvedFilename =
    filename && filename.trim()
      ? filename.trim().endsWith('.md')
        ? filename.trim()
        : `${filename.trim()}.md`
      : buildExportFilename(conversation.title);

  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = resolvedFilename;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  return markdown;
}
