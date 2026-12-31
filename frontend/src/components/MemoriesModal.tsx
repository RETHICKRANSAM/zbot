import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoryItem } from '../types/api';

const MEMORY_CATEGORIES = ['general', 'preference', 'fact', 'project', 'goal'] as const;
const MAX_MEMORY_LENGTH = 2000;

export interface MemoriesModalProps {
  isOpen: boolean;
  onClose: () => void;
  memories: MemoryItem[];
  loading: boolean;
  error: string | null;
  memoryEnabled: boolean;
  onToggleEnabled?: (enabled: boolean) => void | Promise<void>;
  onRetryLoad?: () => void;
  onAddMemory: (content: string, category?: string) => Promise<void>;
  onUpdateMemory: (id: string, content: string, category?: string) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
}

function formatMemoryDate(iso?: string): string {
  if (!iso) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function MemoriesModal({
  isOpen,
  onClose,
  memories,
  loading,
  error,
  memoryEnabled,
  onToggleEnabled,
  onRetryLoad,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
}: MemoriesModalProps) {
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<string>('general');
  const [adding, setAdding] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<string>('general');
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingEnabled, setTogglingEnabled] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);

  const dialogPanelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isBusy = adding || savingEdit || deletingId !== null || togglingEnabled;

  const handleRequestClose = useCallback(() => {
    if (isBusy) return;
    onCloseRef.current();
  }, [isBusy]);

  useEffect(() => {
    if (!isOpen) {
      setEditingId(null);
      setConfirmDeleteId(null);
      setActionError(null);
      return;
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousActiveElementRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (closeButtonRef.current) {
        closeButtonRef.current.focus();
      } else {
        dialogPanelRef.current?.focus();
      }
    } else if (wasOpenRef.current && !isOpen) {
      const prev = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        const prev = previousActiveElementRef.current;
        previousActiveElementRef.current = null;
        if (prev && prev.isConnected) {
          prev.focus();
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleRequestClose();
        return;
      }

      if (e.key === 'Tab') {
        const panel = dialogPanelRef.current;
        if (!panel) return;
        const focusables = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.getAttribute('aria-hidden') !== 'true');

        if (focusables.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !panel.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !panel.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleRequestClose]);

  if (!isOpen) return null;

  const handleToggle = async (next: boolean) => {
    if (!onToggleEnabled || togglingEnabled) return;
    setActionError(null);
    setTogglingEnabled(true);
    try {
      await onToggleEnabled(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update memory preference.');
    } finally {
      setTogglingEnabled(false);
    }
  };

  const handleAddSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newContent.trim();
    if (!cleaned) {
      setActionError('Please enter a memory before saving.');
      return;
    }
    if (cleaned.length > MAX_MEMORY_LENGTH) {
      setActionError(`Memory must be ${MAX_MEMORY_LENGTH} characters or fewer.`);
      return;
    }

    setActionError(null);
    setAdding(true);
    try {
      await onAddMemory(cleaned, newCategory);
      setNewContent('');
      setNewCategory('general');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save memory.');
    } finally {
      setAdding(false);
    }
  };

  const startEdit = (item: MemoryItem) => {
    setActionError(null);
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditContent(item.content);
    setEditCategory(item.category || 'general');
  };

  const cancelEdit = () => {
    if (savingEdit) return;
    setEditingId(null);
    setEditContent('');
    setEditCategory('general');
  };

  const handleSaveEdit = async (id: string) => {
    const cleaned = editContent.trim();
    if (!cleaned) {
      setActionError('Memory content cannot be empty.');
      return;
    }
    if (cleaned.length > MAX_MEMORY_LENGTH) {
      setActionError(`Memory must be ${MAX_MEMORY_LENGTH} characters or fewer.`);
      return;
    }

    setActionError(null);
    setSavingEdit(true);
    try {
      await onUpdateMemory(id, cleaned, editCategory);
      setEditingId(null);
      setEditContent('');
      setEditCategory('general');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update memory.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setActionError(null);
    setDeletingId(id);
    try {
      await onDeleteMemory(id);
      setConfirmDeleteId(null);
      if (editingId === id) {
        setEditingId(null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete memory.');
    } finally {
      setDeletingId(null);
    }
  };

  const inputClass =
    'w-full px-3.5 py-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] hover:border-[var(--z-border-strong)] focus:outline-none focus:bg-[var(--glass-bg-strong)] focus:border-[var(--z-accent)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]/35 disabled:opacity-50 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none';

  const switchClass =
    "relative inline-flex h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] transition-colors duration-200 motion-reduce:transition-none checked:bg-[var(--z-accent)] checked:border-[var(--z-accent)] before:content-[''] before:pointer-events-none before:block before:h-4 before:w-4 before:rounded-full before:bg-[var(--z-text-secondary)] before:transition-transform before:duration-200 motion-reduce:before:transition-none before:translate-x-[3px] before:translate-y-[3px] checked:before:translate-x-[23px] checked:before:bg-[var(--z-accent-contrast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)] disabled:opacity-50 disabled:cursor-not-allowed";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="memories-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] bg-black/35 dark:bg-black/60 backdrop-blur-[8px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleRequestClose();
      }}
    >
      <div
        ref={dialogPanelRef}
        tabIndex={-1}
        className="z-glass-modal w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden rounded-[24px] text-[var(--z-text-primary)] focus:outline-none z-fade-up motion-reduce:animate-none"
      >
        <div className="sticky top-0 z-10 shrink-0 flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-[var(--z-border)] bg-[var(--glass-bg-strong)] backdrop-blur-md">
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-9 w-9 rounded-xl border border-[var(--z-border)] bg-[var(--z-accent-soft)] inline-flex items-center justify-center shrink-0">
              <Brain className="w-4 h-4 text-[var(--z-accent)]" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex items-baseline gap-2.5">
              <h2
                id="memories-modal-title"
                className="font-editorial text-[26px] font-medium leading-none tracking-[-0.015em] text-[var(--z-text-primary)] truncate"
              >
                Memories
              </h2>
              <span className="px-2 py-0.5 rounded-full border border-[var(--z-border)] bg-[var(--glass-bg)] text-[11px] font-medium text-[var(--z-text-secondary)] shrink-0">
                {memories.length}
              </span>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={isBusy}
            onClick={handleRequestClose}
            aria-label="Close memories"
            className="h-9 w-9 inline-flex items-center justify-center rounded-full border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0 space-y-5">
          {/* Enable / Disable Toggle */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] px-4 py-3">
            <div className="min-w-0 flex-1">
              <label
                htmlFor="memories-enabled-toggle"
                className="block text-sm font-medium text-[var(--z-text-primary)] cursor-pointer"
              >
                Enable long-term memory
              </label>
              <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                Allow Z Chatbot to reference saved notes and preferences across conversations.
              </p>
            </div>
            <input
              id="memories-enabled-toggle"
              name="memory_enabled"
              type="checkbox"
              checked={memoryEnabled}
              disabled={!onToggleEnabled || togglingEnabled}
              onChange={(e) => void handleToggle(e.target.checked)}
              className={switchClass}
            />
          </div>

          {actionError && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-accent)]" />
              <span className="min-w-0 break-words">{actionError}</span>
            </div>
          )}

          {/* Add Memory Form */}
          <form
            onSubmit={handleAddSubmit}
            className="rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="new-memory-content"
                className="text-sm font-medium text-[var(--z-text-primary)]"
              >
                Add a memory
              </label>
              <div className="flex items-center gap-2">
                <label htmlFor="new-memory-category" className="sr-only">
                  Category
                </label>
                <select
                  id="new-memory-category"
                  name="new_memory_category"
                  value={newCategory}
                  disabled={adding}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--glass-bg-strong)] text-xs text-[var(--z-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-50"
                >
                  {MEMORY_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <textarea
              id="new-memory-content"
              name="new_memory_content"
              rows={2}
              maxLength={MAX_MEMORY_LENGTH}
              disabled={adding}
              value={newContent}
              onChange={(e) => {
                setNewContent(e.target.value);
                if (actionError) setActionError(null);
              }}
              placeholder="e.g., Prefer concise TypeScript code examples with strict types."
              className={`${inputClass} resize-y`}
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--z-text-secondary)]">
                {newContent.length}/{MAX_MEMORY_LENGTH}
              </span>
              <button
                type="submit"
                disabled={adding || !newContent.trim()}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-medium hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)]"
              >
                {adding ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>{adding ? 'Saving...' : 'Add memory'}</span>
              </button>
            </div>
          </form>

          {/* Memories List */}
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-[var(--z-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
              <span>Loading memories...</span>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] p-4 text-sm text-[var(--z-text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 mt-0.5 sm:mt-0 shrink-0 text-[var(--z-accent)]" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
              {onRetryLoad && (
                <button
                  type="button"
                  onClick={onRetryLoad}
                  className="min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-primary)] shrink-0 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          ) : memories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--z-border-strong)] bg-[var(--glass-bg)] py-10 px-4 text-center">
              <Brain className="w-6 h-6 mx-auto mb-2 text-[var(--z-text-secondary)]" aria-hidden="true" />
              <p className="text-sm font-medium text-[var(--z-text-primary)]">No saved memories yet</p>
              <p className="text-xs mt-1 text-[var(--z-text-secondary)]">
                Add facts or preferences above so Z Chatbot can remember them across chats.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5" aria-label="Saved memories">
              {memories.map((item) => {
                const isEditing = editingId === item.id;
                const isConfirmingDelete = confirmDeleteId === item.id;
                const isDeleting = deletingId === item.id;
                const formattedDate = formatMemoryDate(item.updated_at || item.created_at);

                return (
                  <li
                    key={item.id}
                    className="rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] p-3.5 transition-colors motion-reduce:transition-none hover:border-[var(--z-border-strong)]"
                  >
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-[var(--z-text-secondary)]">
                            Editing memory
                          </span>
                          <select
                            id={`edit-memory-category-${item.id}`}
                            name="edit_memory_category"
                            aria-label="Edit memory category"
                            value={editCategory}
                            disabled={savingEdit}
                            onChange={(e) => setEditCategory(e.target.value)}
                            className="px-2 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--glass-bg-strong)] text-xs text-[var(--z-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-50"
                          >
                            {!MEMORY_CATEGORIES.includes(
                              editCategory as (typeof MEMORY_CATEGORIES)[number]
                            ) && (
                              <option value={editCategory} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                                {editCategory}
                              </option>
                            )}
                            {MEMORY_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                                {cat}
                              </option>
                            ))}
                          </select>
                        </div>
                        <textarea
                          id={`edit-memory-content-${item.id}`}
                          name="edit_memory_content"
                          aria-label="Edit memory content"
                          rows={2}
                          maxLength={MAX_MEMORY_LENGTH}
                          disabled={savingEdit}
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                          className={`${inputClass} resize-y`}
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={cancelEdit}
                            className="min-h-[32px] px-3 py-1 rounded-lg border border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit || !editContent.trim()}
                            onClick={() => void handleSaveEdit(item.id)}
                            className="min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            {savingEdit ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>{savingEdit ? 'Saving...' : 'Save'}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="text-sm text-[var(--z-text-primary)] whitespace-pre-wrap break-words leading-relaxed">
                            {item.content}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--z-text-secondary)]">
                            <span className="px-2 py-0.5 rounded-md border border-[var(--z-border)] bg-[var(--glass-bg-strong)] text-[var(--z-text-primary)] font-medium">
                              {item.category || 'general'}
                            </span>
                            {formattedDate && <span>{formattedDate}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {isConfirmingDelete ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs text-[var(--z-text-secondary)] hidden sm:inline">
                                Delete?
                              </span>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleConfirmDelete(item.id)}
                                className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--z-accent)] text-[var(--z-accent-contrast)] text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                              >
                                {isDeleting && (
                                  <Loader2 className="w-3 h-3 animate-spin motion-reduce:animate-none" />
                                )}
                                <span>{isDeleting ? 'Deleting...' : 'Confirm'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteId(null)}
                                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => startEdit(item)}
                                aria-label={`Edit memory: ${item.content.slice(0, 32)}`}
                                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setActionError(null);
                                  setConfirmDeleteId(item.id);
                                }}
                                aria-label={`Delete memory: ${item.content.slice(0, 32)}`}
                                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
