import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  LogOut,
  MessageSquare,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { Conversation, FeatureFlags } from '../types/api';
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
  features?: Partial<FeatureFlags>;
  hasMoreConversations?: boolean;
  loadingMoreConversations?: boolean;
  onLoadMoreConversations?: () => void;
  onOpenMemories?: () => void;
  onOpenDocuments?: () => void;
  canExportActiveConversation?: boolean;
  onExportActiveConversation?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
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
  features,
  hasMoreConversations = false,
  loadingMoreConversations = false,
  onLoadMoreConversations,
  onOpenMemories,
  onOpenDocuments,
  canExportActiveConversation = false,
  onExportActiveConversation,
  searchInputRef,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [drawerEntered, setDrawerEntered] = useState(false);

  const mobileDrawerRef = useRef<HTMLElement>(null);
  const mobileCloseBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setAvatarLoadError(false);
  }, [avatarUrl]);

  useEffect(() => {
    if (!isOpen) {
      setDrawerEntered(false);
      setEditingId(null);
      setConfirmDeleteId(null);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function' && prev.isConnected) {
        prev.focus();
      }
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const raf = requestAnimationFrame(() => {
      setDrawerEntered(true);
      mobileCloseBtnRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingId) return;
        e.preventDefault();
        onCloseMobile();
        return;
      }

      if (e.key === 'Tab' && mobileDrawerRef.current) {
        const focusables = Array.from(
          mobileDrawerRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, editingId, onCloseMobile]);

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

  const handleRailSearchClick = () => {
    onCollapseDesktop?.();
    requestAnimationFrame(() => {
      setTimeout(() => {
        searchInputRef?.current?.focus();
      }, 220);
    });
  };

  const userInitial = (displayName || userEmail || 'U').charAt(0).toUpperCase();

  const renderCollapsedRail = () => (
    <div
      data-rail="true"
      className="flex flex-col items-center justify-between h-full w-[68px] py-3.5 px-2 text-[var(--z-text-primary)] select-none"
    >
      {/* Top monogram & core icon actions */}
      <div className="flex flex-col items-center gap-2.5 w-full">
        <button
          type="button"
          onClick={onCollapseDesktop}
          aria-label="Expand navigation"
          title="Expand navigation"
          className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <BrandMark size="xs" />
        </button>

        <div aria-hidden="true" className="w-7 h-px bg-[var(--z-border)]" />

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          aria-label="New Chat"
          title="New Chat"
          className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-[var(--z-border)] bg-[var(--z-accent-soft)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-border-strong)] text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <SquarePen className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={handleRailSearchClick}
          aria-label="Search conversations"
          title="Search conversations"
          className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <Search className="w-4 h-4" />
        </button>

        {imageGenerationEnabled && onSelectWorkspaceMode && (
          <button
            type="button"
            onClick={() => {
              onSelectWorkspaceMode(workspaceMode === 'images' ? 'chat' : 'images');
              onCloseMobile();
            }}
            aria-label="Image Generation"
            aria-pressed={workspaceMode === 'images'}
            title="Image Generation"
            className={`inline-flex items-center justify-center w-10 h-10 rounded-xl border transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
              workspaceMode === 'images'
                ? 'bg-[var(--z-accent-soft)] border-[var(--z-border-strong)] text-[var(--z-accent)]'
                : 'border-transparent text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)]'
            }`}
          >
            <ImageIcon className="w-4 h-4" />
          </button>
        )}

        {features?.memory && onOpenMemories && (
          <button
            type="button"
            onClick={() => {
              onOpenMemories();
              onCloseMobile();
            }}
            aria-label="Open memories"
            title="Memories"
            className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <Brain className="w-4 h-4" />
          </button>
        )}

        {features?.documents && onOpenDocuments && (
          <button
            type="button"
            onClick={() => {
              onOpenDocuments();
              onCloseMobile();
            }}
            aria-label="Open documents"
            title="Documents"
            className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <FileText className="w-4 h-4" />
          </button>
        )}

        {features?.export && canExportActiveConversation && onExportActiveConversation && (
          <button
            type="button"
            onClick={() => {
              onExportActiveConversation();
              onCloseMobile();
            }}
            aria-label="Export active chat as Markdown"
            title="Export Chat (.md)"
            className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <Download className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Bottom utilities & profile avatar */}
      <div className="flex flex-col items-center gap-1.5 w-full pt-3 border-t border-[var(--z-border)]">
        <button
          type="button"
          onClick={() => {
            onOpenSettings();
            onCloseMobile();
          }}
          aria-label="Settings"
          title="Settings"
          className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-text-secondary)] hover:text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <Settings className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
        <button
          type="button"
          onClick={() => {
            onSignOut();
            onCloseMobile();
          }}
          aria-label="Sign out"
          title="Sign out"
          className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-highlight-soft)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          <LogOut className="w-4 h-4" />
        </button>

        <div className="pt-1.5" title={displayName || userEmail || 'Signed in'}>
          {avatarUrl && !avatarLoadError ? (
            <img
              src={avatarUrl}
              alt={displayName || userEmail || 'User avatar'}
              referrerPolicy="no-referrer"
              onError={() => setAvatarLoadError(true)}
              className="w-8 h-8 rounded-full object-cover ring-1 ring-[var(--z-border-strong)]"
            />
          ) : (
            <div
              aria-hidden="true"
              className="w-8 h-8 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-semibold flex items-center justify-center"
            >
              {userInitial}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <div
      className={`flex flex-col h-full shrink-0 text-[var(--z-text-primary)] ${
        isMobileDrawer
          ? 'z-glass-sidebar w-[272px] max-w-[85vw] border-r border-[var(--z-border)] pl-[env(safe-area-inset-left)]'
          : 'w-[264px] min-w-[264px]'
      }`}
    >
      {/* Header & Top Navigation */}
      <div
        className={`px-3.5 pb-3 border-b border-[var(--z-border)] space-y-2.5 ${
          isMobileDrawer ? 'pt-[max(0.875rem,env(safe-area-inset-top))]' : 'pt-4'
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size="xs" />
            <span className="font-semibold text-[13.5px] tracking-[-0.01em] truncate text-[var(--z-text-primary)]">
              Z Chatbot
            </span>
          </div>

          {isMobileDrawer && (
            <button
              ref={mobileCloseBtnRef}
              type="button"
              onClick={onCloseMobile}
              aria-label="Close sidebar"
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-xl border border-transparent hover:border-[var(--z-border)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onCloseMobile();
            }}
            className="w-full flex items-center justify-between gap-2 min-h-[42px] sm:min-h-[38px] px-3 py-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-accent)] active:scale-[0.99] text-[13px] font-medium text-[var(--z-text-primary)] transition-all duration-150 motion-reduce:transition-none motion-reduce:active:scale-100 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <span className="inline-flex items-center gap-2.5">
              <SquarePen className="w-4 h-4 text-[var(--z-accent)]" />
              <span>New Chat</span>
            </span>
            <Plus className="w-3.5 h-3.5 text-[var(--z-accent)] opacity-80" />
          </button>

          {imageGenerationEnabled && onSelectWorkspaceMode && (
            <button
              type="button"
              onClick={() => {
                onSelectWorkspaceMode(workspaceMode === 'images' ? 'chat' : 'images');
                onCloseMobile();
              }}
              aria-pressed={workspaceMode === 'images'}
              className={`w-full flex items-center justify-between min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-xl border text-xs font-medium transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                workspaceMode === 'images'
                  ? 'bg-[var(--z-accent-soft)] border-[var(--z-border-strong)] text-[var(--z-text-primary)]'
                  : 'border-transparent bg-transparent text-[var(--z-text-secondary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] hover:text-[var(--z-text-primary)]'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <ImageIcon className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                <span>Image Generation</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-[var(--z-text-muted)]">
                {workspaceMode === 'images' && (
                  <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--z-accent)]" />
                )}
                {workspaceMode === 'images' ? 'Active' : 'Studio'}
              </span>
            </button>
          )}

          {((features?.memory && onOpenMemories) || (features?.documents && onOpenDocuments)) && (
            <div className="grid grid-cols-2 gap-1.5">
              {features?.memory && onOpenMemories && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenMemories();
                    onCloseMobile();
                  }}
                  aria-label="Open memories"
                  className="flex items-center justify-center gap-1.5 min-h-[36px] sm:min-h-[32px] px-2.5 py-1.5 rounded-xl border border-transparent text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Brain className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
                  <span className="truncate">Memories</span>
                </button>
              )}
              {features?.documents && onOpenDocuments && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenDocuments();
                    onCloseMobile();
                  }}
                  aria-label="Open documents"
                  className="flex items-center justify-center gap-1.5 min-h-[36px] sm:min-h-[32px] px-2.5 py-1.5 rounded-xl border border-transparent text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
                  <span className="truncate">Documents</span>
                </button>
              )}
            </div>
          )}

          {features?.export && canExportActiveConversation && onExportActiveConversation && (
            <button
              type="button"
              onClick={() => {
                onExportActiveConversation();
                onCloseMobile();
              }}
              aria-label="Export active chat as Markdown"
              className="w-full flex items-center justify-between gap-2 min-h-[36px] sm:min-h-[32px] px-3 py-1.5 rounded-xl border border-transparent text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Download className="w-3.5 h-3.5 text-[var(--z-accent)] shrink-0" />
                <span className="truncate">Export Chat (.md)</span>
              </span>
            </button>
          )}
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--z-text-muted)] pointer-events-none" />
          <input
            id={isMobileDrawer ? 'sidebar-search-mobile' : 'sidebar-search'}
            name="conversation_search"
            ref={isMobileDrawer === isOpen ? searchInputRef : undefined}
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations..."
            aria-label="Search conversations"
            className="w-full pl-8.5 pr-7 min-h-[38px] sm:min-h-[34px] py-1.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-[13px] text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none focus:bg-[var(--glass-bg-strong)] focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] transition-colors motion-reduce:transition-none [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* History List */}
      <nav aria-label="Chat history" className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
        {loading ? (
          <div className="space-y-2 p-0.5" aria-label="Loading conversations">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-9 rounded-xl bg-[var(--z-skeleton-bg)] border border-[var(--z-border)] animate-pulse motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : error ? (
          <div
            role="alert"
            className="p-3 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] text-xs text-[var(--z-text-primary)] space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--z-accent)]" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={onRetryLoad}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--glass-bg-strong)] border border-[var(--z-border-strong)] font-medium hover:bg-[var(--glass-bg-hover)] transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <RefreshCw className="w-3 h-3 text-[var(--z-accent)]" />
              <span>Retry</span>
            </button>
          </div>
        ) : conversations.length === 0 ? (
          <div className="px-3 py-12 text-center text-xs text-[var(--z-text-muted)] space-y-2.5">
            <div className="w-10 h-10 mx-auto rounded-xl bg-[var(--glass-bg)] border border-[var(--z-border)] flex items-center justify-center text-[var(--z-accent)]">
              <MessageSquare className="w-4 h-4" />
            </div>
            <p>{searchQuery ? 'No matching conversations found.' : 'Your recent chats will appear here.'}</p>
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="text-[var(--z-accent)] hover:underline font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded px-1"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="px-2.5 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--z-text-muted)]">
                {searchQuery ? 'Search Results' : 'Recent'}
              </span>
              <span className="text-[10px] tabular-nums text-[var(--z-text-muted)]">
                {conversations.length}
              </span>
            </div>

            {grouped.map((group) => (
              <div key={group.label} className="space-y-0.5">
                <p className="px-2.5 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--z-text-muted)]">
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
                        className="flex items-center gap-1 p-1.5 rounded-xl bg-[var(--glass-bg-strong)] border border-[var(--z-border-strong)]"
                      >
                        <input
                          id={isMobileDrawer ? 'sidebar-rename-mobile' : 'sidebar-rename'}
                          name="conversation_title"
                          type="text"
                          autoFocus
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={handleRenameKeyDown}
                          aria-label="Edit conversation title"
                          className="flex-1 min-w-0 bg-transparent text-[13px] px-1.5 py-0.5 text-[var(--z-text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void commitRename()}
                          aria-label="Save title"
                          className="p-1.5 sm:p-1 rounded-lg text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          aria-label="Cancel rename"
                          className="p-1.5 sm:p-1 rounded-lg text-[var(--z-text-muted)] hover:bg-[var(--z-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={conv.id}
                      className={`group relative flex items-center gap-1.5 rounded-xl px-2.5 py-0.5 text-[13px] border transition-all duration-150 motion-reduce:transition-none ${
                        isActive
                          ? 'bg-[var(--z-accent-soft)] border-[var(--z-border)] text-[var(--z-text-primary)] font-medium'
                          : 'border-transparent text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)]'
                      }`}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="w-[2.5px] h-4 rounded-full bg-[var(--z-accent)] shrink-0 z-active-bar"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onSelectConversation(conv.id);
                          onCloseMobile();
                        }}
                        className="flex-1 min-w-0 min-h-[44px] sm:min-h-[34px] py-1.5 text-left truncate touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] rounded"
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
                            className="px-2 py-1 sm:py-0.5 rounded-md bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-medium hover:bg-[var(--z-accent-hover)] transition-colors motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            aria-label="Cancel delete"
                            className="p-1.5 sm:p-1 rounded text-[var(--z-text-muted)] hover:bg-[var(--z-surface-hover)] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity motion-reduce:transition-none shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditing(conv)}
                            aria-label={`Rename ${conv.title}`}
                            className="inline-flex items-center justify-center min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 sm:p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-accent)] hover:bg-[var(--z-surface-hover)] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
                            className="inline-flex items-center justify-center min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 sm:p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-highlight)] hover:bg-[var(--z-highlight-soft)] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

            {hasMoreConversations && onLoadMoreConversations && (
              <div className="pt-1 px-1">
                <button
                  type="button"
                  disabled={loadingMoreConversations}
                  onClick={onLoadMoreConversations}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-border-strong)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  {loadingMoreConversations && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                  )}
                  <span>{loadingMoreConversations ? 'Loading...' : 'Load more'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </nav>

      {/* Footer / Profile & Settings */}
      <div
        className={`p-3 border-t border-[var(--z-border)] ${
          isMobileDrawer ? 'pb-[max(0.75rem,env(safe-area-inset-bottom))]' : ''
        }`}
      >
        <div className="rounded-2xl bg-[var(--glass-bg)] border border-[var(--z-border)] p-2.5 space-y-2.5">
          <div className="px-0.5 flex items-center gap-2.5">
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
                {userInitial}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-medium truncate text-[var(--z-text-primary)]">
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
              onClick={() => {
                onOpenSettings();
                onCloseMobile();
              }}
              className="flex-1 flex items-center justify-center gap-1.5 min-h-[36px] sm:min-h-[32px] py-1.5 px-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <Settings className="w-3.5 h-3.5 text-[var(--z-accent)]" />
              <span>Settings</span>
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 p-2 rounded-xl border border-transparent hover:border-[var(--z-border)] bg-transparent hover:bg-[var(--z-surface-hover)] text-[var(--z-accent)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => {
                onSignOut();
                onCloseMobile();
              }}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 p-2 rounded-xl border border-transparent hover:border-[var(--z-border)] bg-transparent hover:bg-[var(--z-highlight-soft)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] transition-all duration-150 motion-reduce:transition-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
      {/* Smoothly collapsible floating desktop glass sidebar (full <-> 68px icon rail) */}
      <aside
        aria-label="Navigation sidebar"
        data-collapsed={desktopOpen ? 'false' : 'true'}
        className={`hidden lg:flex shrink-0 overflow-hidden z-glass-sidebar transition-[width] duration-200 ease-out motion-reduce:transition-none lg:h-[calc(100%-1.5rem)] lg:my-3 lg:ml-3 lg:rounded-[20px] lg:border border-[var(--z-border)] shadow-[var(--z-shadow-card)] ${
          desktopOpen ? 'w-[264px]' : 'w-[68px]'
        }`}
      >
        {desktopOpen ? renderSidebarContent(false) : renderCollapsedRail()}
      </aside>

      {/* Mobile / Tablet glass drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className={`fixed inset-0 bg-[var(--z-bg)]/60 backdrop-blur-[2px] transition-opacity duration-200 motion-reduce:transition-none ${
              drawerEntered ? 'opacity-100' : 'opacity-0'
            }`}
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation sidebar"
            className={`relative z-50 h-full max-w-[85vw] shadow-[var(--z-shadow)] transition-transform duration-200 ease-out motion-reduce:transition-none ${
              drawerEntered ? 'translate-x-0' : '-translate-x-full'
            }`}
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
