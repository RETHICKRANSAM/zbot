import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Composer } from '../components/Composer';
import { MessageList } from '../components/MessageList';
import { Sidebar } from '../components/Sidebar';
import type { ChatMessage, FeatureFlags } from '../types/api';

const SEARCH_ENABLED_FLAGS: FeatureFlags = {
  memory: false,
  documents: false,
  feedback: false,
  web_search: true,
  voice: false,
  export: false,
};

function makeAssistantMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    conversation_id: 'conv-1',
    user_id: 'user-1',
    role: 'assistant',
    content: 'Here is the answer.',
    status: 'completed',
    model: 'gemini-3.5-flash-lite',
    metadata: {},
    created_at: '2026-12-06T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
    ...overrides,
  };
}

describe('MessageList Web Search UI', () => {
  it('shows "Searching the web..." status animation while searching', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content: '',
            status: 'streaming',
            metadata: { web_search: { status: 'searching' } },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={true}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    expect(screen.getByText('Searching the web...')).toBeInTheDocument();
  });

  it('renders "Web search completed." and deduplicated clickable HTTP(S) citations', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content: 'Bitcoin is trading higher today.',
            metadata: {
              web_search: {
                status: 'grounded',
                queries: ['current bitcoin price'],
                sources: [
                  { title: 'CoinDesk BTC', uri: 'https://coindesk.com/price/bitcoin', domain: 'coindesk.com' },
                  { title: 'Duplicate CoinDesk', uri: 'https://coindesk.com/price/bitcoin', domain: 'coindesk.com' },
                  { title: 'Unsafe Link', uri: 'javascript:alert(1)', domain: 'bad.local' },
                  { title: 'Reuters Markets', uri: 'https://reuters.com/markets', domain: 'reuters.com' },
                ],
              },
            },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    expect(screen.getByText('Web search completed.')).toBeInTheDocument();
    expect(screen.getByText('Searched: current bitcoin price')).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'https://coindesk.com/price/bitcoin');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(links[1]).toHaveAttribute('href', 'https://reuters.com/markets');

    // Sources section can be collapsed and re-expanded
    const toggleSources = screen.getByRole('button', { name: /sources \(2\)/i });
    expect(toggleSources).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggleSources);
    expect(toggleSources).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(toggleSources);
    expect(toggleSources).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('shows neither search badge nor citations on direct coding answers', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content: '```python\ndef add(a, b): return a + b\n```',
            metadata: { web_search: { status: 'direct', queries: [], sources: [] } },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    expect(screen.queryByText(/web search completed/i)).toBeNull();
    expect(screen.queryByText(/quota exhausted/i)).toBeNull();
    expect(screen.queryByText(/^sources$/i)).toBeNull();
  });

  it('renders "Web search temporarily unavailable." when search fails transiently', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content: 'Live search could not run.',
            metadata: {
              web_search: {
                status: 'unavailable',
                queries: [],
                sources: [],
                error: 'Web search temporarily unavailable due to rate limits.',
              },
            },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    expect(screen.getByText('Web search temporarily unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Web search temporarily unavailable due to rate limits.')).toBeInTheDocument();
    expect(screen.queryByText('Web search completed.')).toBeNull();
  });

  it('renders "Search quota exhausted." when search grounding quota is exhausted', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content: 'Cannot verify live facts right now.',
            metadata: {
              web_search: {
                status: 'quota_exhausted',
                queries: [],
                sources: [],
                error: 'Search quota exhausted. Check your Google AI Studio plan and quota limits.',
              },
            },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    expect(screen.getByText('Search quota exhausted.')).toBeInTheDocument();
    expect(screen.getByText(/check your google ai studio plan/i)).toBeInTheDocument();
    expect(screen.queryByText('Web search completed.')).toBeNull();
  });

  it('renders clickable inline citations [1] [2], ignores [99] and code blocks, and handles published_date', () => {
    render(
      <MessageList
        messages={[
          makeAssistantMessage({
            content:
              'Major AI release announced [1] alongside developer updates [2]. Unverified marker [99] stays plain, and inline `[1]` plus code block stay untouched.\n\n```python\narr = [1]\n```',
            metadata: {
              web_search: {
                status: 'grounded',
                queries: ['Search the web for the latest AI technology news'],
                sources: [
                  {
                    title: 'Reuters AI',
                    uri: 'https://www.reuters.com/technology/ai',
                    domain: 'reuters.com',
                    published_date: '2026-12-28',
                  },
                  {
                    title: 'TechCrunch AI',
                    uri: 'https://techcrunch.com/ai',
                    domain: 'techcrunch.com',
                  },
                ],
              },
            },
          }),
        ]}
        loading={false}
        error={null}
        isStreaming={false}
        retryNotice={null}
        onRetryLoad={() => {}}
        onSelectPrompt={() => {}}
        onRegenerate={() => {}}
      />
    );

    const queryNode = screen.getByText('Searched: Search the web for the latest AI technology news');
    expect(queryNode).toHaveAttribute('title', 'Search the web for the latest AI technology news');

    const cite1 = screen.getByRole('link', { name: 'Source 1: Reuters AI' });
    const cite2 = screen.getByRole('link', { name: 'Source 2: TechCrunch AI' });
    expect(cite1).toHaveAttribute('href', 'https://www.reuters.com/technology/ai');
    expect(cite1).toHaveAttribute('target', '_blank');
    expect(cite1).toHaveAttribute('rel', 'noopener noreferrer');
    expect(cite1).toHaveAttribute('title', 'Reuters AI (2026-12-28)');
    expect(cite2).toHaveAttribute('href', 'https://techcrunch.com/ai');

    // Out-of-range citation [99] must remain literal text, not a link
    expect(screen.queryByRole('link', { name: /source 99/i })).toBeNull();
    expect(screen.getByText(/Unverified marker \[99\] stays plain/)).toBeInTheDocument();

    // Valid published_date renders cleanly; missing date shows domain only with no Invalid Date
    expect(screen.getByText('reuters.com · Dec 28, 2026')).toBeInTheDocument();
    expect(screen.getByText('techcrunch.com')).toBeInTheDocument();
    expect(screen.queryByText(/invalid date/i)).toBeNull();
  });
});

describe('Composer minimal toolbar', () => {
  it('omits Web Search toggle and renders icon-only + button for image upload', () => {
    const onUploadImage = vi.fn();
    render(
      <Composer
        value=""
        onChange={() => {}}
        onSend={() => {}}
        onStop={() => {}}
        isStreaming={false}
        features={SEARCH_ENABLED_FLAGS}
        webSearchEnabled={true}
        onToggleWebSearch={vi.fn()}
        imageGenerationEnabled={true}
        onUploadImage={onUploadImage}
      />
    );

    expect(screen.queryByRole('button', { name: /disable web search|enable web search/i })).toBeNull();
    expect(screen.queryByText('Upload image')).toBeNull();

    const uploadBtn = screen.getByRole('button', { name: /upload image to edit/i });
    expect(uploadBtn).toBeInTheDocument();

    // Form field accessibility attributes (id + name)
    const composerInput = screen.getByRole('textbox', { name: /message input/i });
    expect(composerInput).toHaveAttribute('id', 'chat-composer-input');
    expect(composerInput).toHaveAttribute('name', 'message');
  });

  it('assigns unique id/name attributes to Composer model select and Sidebar search + closes mobile drawer on select', () => {
    const onSelectConversation = vi.fn();
    const onCloseMobile = vi.fn();
    render(
      <>
        <Composer
          value=""
          onChange={() => {}}
          onSend={() => {}}
          onStop={() => {}}
          isStreaming={false}
          features={SEARCH_ENABLED_FLAGS}
          models={['gemini-3.5-flash-lite', 'gemini-3.5-flash']}
          selectedModel="gemini-3.5-flash-lite"
          onSelectModel={vi.fn()}
        />
        <Sidebar
          isOpen={true}
          desktopOpen={true}
          onCloseMobile={onCloseMobile}
          conversations={[
            {
              id: 'conv-1',
              user_id: 'u1',
              title: 'AI News Chat',
              created_at: '2026-12-29T00:00:00Z',
              updated_at: '2026-12-29T00:00:00Z',
            },
          ]}
          activeConversationId={null}
          loading={false}
          error={null}
          searchQuery=""
          onSearchChange={() => {}}
          onRetryLoad={() => {}}
          onNewChat={() => {}}
          onSelectConversation={onSelectConversation}
          onRenameConversation={async () => {}}
          onDeleteConversation={async () => {}}
          userEmail="user@example.com"
          displayName="User"
          isDark={true}
          onToggleTheme={() => {}}
          onOpenSettings={() => {}}
          onSignOut={() => {}}
        />
      </>
    );

    const modelSelect = screen.getByRole('combobox', { name: /select ai model/i });
    expect(modelSelect).toHaveAttribute('id', 'composer-model-select');
    expect(modelSelect).toHaveAttribute('name', 'model');

    const searchInputs = screen.getAllByRole('searchbox', { name: /search conversations/i });
    expect(searchInputs.length).toBeGreaterThanOrEqual(2);
    const ids = new Set(searchInputs.map((el) => el.getAttribute('id')));
    expect(ids.size).toBe(searchInputs.length);
    for (const input of searchInputs) {
      expect(input).toHaveAttribute('name', 'conversation_search');
    }

    const mobileConvButtons = screen.getAllByRole('button', { name: 'AI News Chat' });
    fireEvent.click(mobileConvButtons[mobileConvButtons.length - 1]);
    expect(onSelectConversation).toHaveBeenCalledWith('conv-1');
    expect(onCloseMobile).toHaveBeenCalled();
  });
});
