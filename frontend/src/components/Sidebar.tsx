import { useMemo, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  Check,
  Image as ImageIcon,
  LogOut,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { Conversation } from '../types/api';
import { BrandMark } from './BrandMark';

interface SidebarProps {
  isOpen: boolean;
  desktopOpen?: boolean;
  onCloseMobile: () => void;
  onCollapseDesktop?: () => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  loading: boolean;
  error: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onRetryLoad: () => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  userEmail: string | null;
  displayName: string | null;
  avatarUrl?: string | null;
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
  imageGenerationEnabled?: boolean;
  workspaceMode?: 'chat' | 'images';
  onSelectWorkspaceMode?: (mode: 'chat' | 'images') => void;
}

function groupConversationsByDate(conversations: Conversation[]): Array<{
  label: string;
  items: Conversation[];
}> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const oneDayMs = 24 * 60 * 60 * 1000;

  const buckets: Record<string, Conversation[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 Days': [],
    Older: [],
  };

  for (const conv of conversations) {
    const ts = Date.parse(conv.updated_at || conv.created_at || '');
    if (Number.isNaN(ts) || ts >= startOfToday) {
      buckets.Today.push(conv);
    } else if (ts >= startOfToday - oneDayMs) {
      buckets.Yesterday.push(conv);
    } else if (ts >= startOfToday - 7 * oneDayMs) {
      buckets['Previous 7 Days'].push(conv);
    } else {
      buckets.Older.push(conv);
    }
  }

  return (['Today', 'Yesterday', 'Previous 7 Days', 'Older'] as const)
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

export function Sidebar({
  isOpen,
  desktopOpen = true,
  onCloseMobile,
  onCollapseDesktop,
  conversations,
  activeConversationId,
  loading,
  error,
  searchQuery,
  onSearchChange,
  onRetryLoad,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  userEmail,
  displayName,
  avatarUrl,
  isDark,
  onToggleTheme,
  onOpenSettings,
  onSignOut,
  imageGenerationEnabled = false,
  workspaceMode = 'chat',
  onSelectWorkspaceMode,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [avatarLoadError, setAvatarLoadError] = useState(false);

  const grouped = useMemo(() => groupConversationsByDate(conversations), [conversations]);

  const startEditing = (conv: Conversation) => {
    setConfirmDeleteId(null);
    setEditingId(conv.id);
    setEditingTitle(conv.title);
  };

  const commitRename = async () => {
    if (!editingId) return;
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    setBusyId(editingId);
    try {
      await onRenameConversation(editingId, trimmed);
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleRenameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitRename();
    } else if (e.key === 'Escape') {
      setEditingId(null);
    }
  };

  const confirmDelete = async (id: string) => {
    setBusyId(id);
    try {
      await onDeleteConversation(id);
      setConfirmDeleteId(null);
    } finally {
      setBusyId(null);
    }
  };

  const content = (
    <div className="z-glass-sidebar flex flex-col h-full w-[280px] shrink-0 border-r text-[var(--z-text-primary)]">
      {/* Header & Brand */}
      <div className="p-4 border-b border-[var(--z-border)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-[15px] tracking-tight text-[var(--z-text-primary)]">
                  Z Chatbot
                </span>
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tracking-wider uppercase bg-[var(--z-accent-soft)] text-[var(--z-accent)] border border-[var(--z-border)]">
                  AI
                </span>
              </div>
              <p className="text-[10px] uppercase tracking-[0.14em] text-[var(--z-text-muted)]">
                AI Workspace
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {onCollapseDesktop && (
              <button
                type="button"
                onClick={onCollapseDesktop}
                aria-label="Collapse sidebar panel"
                title="Collapse sidebar"
                className="hidden lg:inline-flex p-1.5 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close sidebar"
              className="lg:hidden p-1.5 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-[0.99] text-sm font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <Plus className="w-4 h-4" />
          <span>New Chat</span>
        </button>

        {imageGenerationEnabled && onSelectWorkspaceMode && (
          <button
            type="button"
            onClick={() => {
              onSelectWorkspaceMode(workspaceMode === 'images' ? 'chat' : 'images');
              onCloseMobile();
            }}
            aria-pressed={workspaceMode === 'images'}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
              workspaceMode === 'images'
                ? 'bg-[var(--z-surface-elevated)] border-[var(--z-border-strong)] text-[var(--z-text-primary)] shadow-xs'
                : 'bg-[var(--z-surface)] border-[var(--z-border)] text-[var(--z-text-secondary)] hover:bg-[var(--z-surface-hover)] hover:text-[var(--z-text-primary)]'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <ImageIcon className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span>Image Generation</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-wider opacity-85">
              {workspaceMode === 'images' && (
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-highlight)]" />
              )}
              {workspaceMode === 'images' ? 'Active' : 'Studio'}
            </span>
          </button>
        )}

        {/* Search */}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--z-text-muted)] pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full pl-9 pr-8 py-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none focus:border-[var(--z-border-strong)] focus:ring-1 focus:ring-[var(--z-border)] transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* History List */}
      <nav aria-label="Chat history" className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {loading ? (
          <div className="space-y-2 p-1" aria-label="Loading conversations">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-9 rounded-xl bg-[var(--z-surface)] border border-[var(--z-border)] animate-pulse"
              />
            ))}
          </div>
        ) : error ? (
          <div className="p-3 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] text-xs text-[var(--z-text-primary)] space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--z-highlight)]" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={onRetryLoad}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-surface-elevated)] border border-[var(--z-border)] font-medium hover:border-[var(--z-border-strong)] transition-colors"
            >
              <RefreshCw className="w-3 h-3 text-[var(--z-accent)]" />
              <span>Retry</span>
            </button>
          </div>
        ) : conversations.length === 0 ? (
          <div className="px-3 py-12 text-center text-xs text-[var(--z-text-muted)] space-y-2.5">
            <div className="w-10 h-10 mx-auto rounded-xl bg-[var(--z-surface)] border border-[var(--z-border)] flex items-center justify-center text-[var(--z-accent)]">
              <MessageSquare className="w-4 h-4" />
            </div>
            <p>{searchQuery ? 'No matching conversations found.' : 'Your recent chats will appear here.'}</p>
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="text-[var(--z-accent)] hover:underline font-medium"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          grouped.map((group) => (
            <div key={group.label} className="space-y-1">
              <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--z-text-muted)]">
                {searchQuery && group.label === 'Today' ? 'Recent Matches' : group.label}
              </p>

              {group.items.map((conv) => {
                const isActive = conv.id === activeConversationId && workspaceMode === 'chat';
                const isEditing = editingId === conv.id;
                const isConfirmingDelete = confirmDeleteId === conv.id;
                const isBusy = busyId === conv.id;

                if (isEditing) {
                  return (
                    <div
                      key={conv.id}
                      className="flex items-center gap-1 p-1.5 rounded-xl bg-[var(--z-input-bg)] border border-[var(--z-border-strong)]"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={handleRenameKeyDown}
                        aria-label="Edit conversation title"
                        className="flex-1 min-w-0 bg-transparent text-sm px-1.5 py-0.5 text-[var(--z-text-primary)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void commitRename()}
                        aria-label="Save title"
                        className="p-1 rounded-lg text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)]"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        aria-label="Cancel rename"
                        className="p-1 rounded-lg text-[var(--z-text-muted)] hover:bg-[var(--z-surface-hover)]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                }

                return (
                  <div
                    key={conv.id}
                    className={`group relative flex items-center gap-2 rounded-xl px-2.5 py-2 text-sm border transition-all duration-150 ${
                      isActive
                        ? 'bg-[var(--z-surface-elevated)] border-[var(--z-border-strong)] text-[var(--z-text-primary)] font-medium shadow-xs'
                        : 'border-transparent text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)]'
                    }`}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="w-1 h-4 rounded-full bg-[var(--z-highlight)] shrink-0"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        onCloseMobile();
                      }}
                      className="flex-1 min-w-0 text-left truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
                      title={conv.title}
                    >
                      {conv.title}
                    </button>

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void confirmDelete(conv.id)}
                          aria-label={`Confirm delete ${conv.title}`}
                          className="px-2 py-0.5 rounded-md bg-[var(--z-highlight)] text-[var(--z-accent-contrast)] text-xs font-medium hover:opacity-90 transition-opacity"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          aria-label="Cancel delete"
                          className="p-1 rounded text-[var(--z-text-muted)] hover:bg-[var(--z-surface-hover)]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditing(conv)}
                          aria-label={`Rename ${conv.title}`}
                          className="p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setConfirmDeleteId(conv.id);
                          }}
                          aria-label={`Delete ${conv.title}`}
                          className="p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-highlight)] hover:bg-[var(--z-highlight-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </nav>

      {/* Footer / Profile & Settings */}
      <div className="p-3 border-t border-[var(--z-border)]">
        <div className="z-glass-panel rounded-2xl p-2.5 space-y-2.5">
          <div className="px-1 flex items-center gap-2.5">
            {avatarUrl && !avatarLoadError ? (
              <img
                src={avatarUrl}
                alt={displayName || userEmail || 'User avatar'}
                referrerPolicy="no-referrer"
                onError={() => setAvatarLoadError(true)}
                className="w-8 h-8 rounded-full object-cover ring-1 ring-[var(--z-border-strong)] shrink-0"
              />
            ) : (
              <div
                aria-hidden="true"
                className="w-8 h-8 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-semibold flex items-center justify-center shrink-0"
              >
                {(displayName || userEmail || 'U').charAt(0).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold truncate text-[var(--z-text-primary)]">
                {displayName || userEmail || 'Signed in'}
              </p>
              {displayName && userEmail && (
                <p className="text-[11px] text-[var(--z-text-muted)] truncate">{userEmail}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <Settings className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span>Settings</span>
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-[var(--z-accent)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="p-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-highlight-soft)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Smoothly collapsible desktop sidebar */}
      <aside
        aria-hidden={!desktopOpen}
        className={`hidden lg:flex shrink-0 h-full overflow-hidden transition-[width,opacity] duration-300 ease-out ${
          desktopOpen ? 'w-[280px] opacity-100' : 'w-0 opacity-0 pointer-events-none'
        }`}
      >
        {content}
      </aside>

      {/* Mobile / Tablet glass drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#090909]/70 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full shadow-2xl">{content}</aside>
        </div>
      )}
    </>
  );
}
