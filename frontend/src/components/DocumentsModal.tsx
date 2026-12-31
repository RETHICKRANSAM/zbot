import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  AlertCircle,
  FileText,
  Loader2,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DocumentItem, DocumentStatus } from '../types/api';

const ALLOWED_EXTENSIONS = ['.pdf', '.txt', '.md', '.csv'] as const;
const DEFAULT_MAX_FILE_SIZE_MB = 10;

export interface DocumentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  documents: DocumentItem[];
  loading: boolean;
  error: string | null;
  maxFileSizeMb?: number;
  onRetryLoad?: () => void;
  onUploadDocument: (file: File) => Promise<void>;
  onDeleteDocument: (id: string) => Promise<void>;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileExtension(name: string): string {
  const lastDot = name.lastIndexOf('.');
  if (lastDot < 0) return '';
  return name.slice(lastDot).toLowerCase();
}

function getStatusLabel(status: DocumentStatus): string {
  switch (status) {
    case 'ready':
      return 'Ready';
    case 'processing':
      return 'Processing';
    case 'pending':
      return 'Pending';
    case 'error':
      return 'Error';
    default:
      return status;
  }
}

function validateFile(file: File, maxFileSizeMb: number): string | null {
  const ext = getFileExtension(file.name);
  if (!ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])) {
    return 'Unsupported file type. Please upload a PDF, TXT, MD, or CSV file.';
  }
  if (file.size <= 0) {
    return 'The selected file is empty.';
  }
  const maxBytes = maxFileSizeMb * 1024 * 1024;
  if (file.size > maxBytes) {
    return `File exceeds the maximum allowed size of ${maxFileSizeMb} MB.`;
  }
  return null;
}

export function DocumentsModal({
  isOpen,
  onClose,
  documents,
  loading,
  error,
  maxFileSizeMb = DEFAULT_MAX_FILE_SIZE_MB,
  onRetryLoad,
  onUploadDocument,
  onDeleteDocument,
}: DocumentsModalProps) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogPanelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isBusy = uploading || deletingId !== null;

  const handleRequestClose = useCallback(() => {
    if (isBusy) return;
    onCloseRef.current();
  }, [isBusy]);

  useEffect(() => {
    if (!isOpen) {
      setDragging(false);
      setUploadError(null);
      setConfirmDeleteId(null);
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

  const processFile = async (file: File | null | undefined) => {
    if (!file || uploading) return;
    const validationError = validateFile(file, maxFileSizeMb);
    if (validationError) {
      setUploadError(validationError);
      return;
    }

    setUploadError(null);
    setUploading(true);
    try {
      await onUploadDocument(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload document.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    void processFile(file);
  };

  const handleDragOver = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (!uploading) {
      setDragging(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDragging(false);
    if (uploading) return;
    const file = e.dataTransfer?.files?.[0];
    void processFile(file);
  };

  const handleConfirmDelete = async (id: string) => {
    setUploadError(null);
    setDeletingId(id);
    try {
      await onDeleteDocument(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to delete document.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="documents-modal-title"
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
              <FileText className="w-4 h-4 text-[var(--z-accent)]" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex items-baseline gap-2.5">
              <h2
                id="documents-modal-title"
                className="font-editorial text-[26px] font-medium leading-none tracking-[-0.015em] text-[var(--z-text-primary)] truncate"
              >
                Documents
              </h2>
              <span className="px-2 py-0.5 rounded-full border border-[var(--z-border)] bg-[var(--glass-bg)] text-[11px] font-medium text-[var(--z-text-secondary)] shrink-0">
                {documents.length}
              </span>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={isBusy}
            onClick={handleRequestClose}
            aria-label="Close documents"
            className="h-9 w-9 inline-flex items-center justify-center rounded-full border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 min-h-0 space-y-5">
          {/* Upload Dropzone */}
          <div>
            <input
              ref={fileInputRef}
              id="documents-file-input"
              name="document_file"
              type="file"
              accept={ALLOWED_EXTENSIONS.join(',')}
              disabled={uploading}
              onChange={handleFileChange}
              className="sr-only"
              aria-label="Upload document file"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`w-full rounded-2xl border border-dashed px-4 py-8 text-center transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-60 disabled:cursor-not-allowed ${
                dragging
                  ? 'border-[var(--z-accent)] bg-[var(--z-accent-soft)]'
                  : 'border-[var(--z-border-strong)] bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-accent)]'
              }`}
            >
              <div className="flex flex-col items-center justify-center gap-2.5">
                <span className="h-11 w-11 rounded-2xl border border-[var(--z-border)] bg-[var(--z-accent-soft)] inline-flex items-center justify-center">
                  {uploading ? (
                    <Loader2 className="w-5 h-5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
                  ) : (
                    <Upload className="w-5 h-5 text-[var(--z-accent)]" aria-hidden="true" />
                  )}
                </span>
                <p className="text-sm font-medium text-[var(--z-text-primary)]">
                  {uploading
                    ? 'Uploading and indexing document...'
                    : 'Click to upload or drag and drop'}
                </p>
                <p className="text-xs text-[var(--z-text-secondary)]">
                  PDF, TXT, MD, or CSV · Max {maxFileSizeMb} MB
                </p>
              </div>
            </button>
          </div>

          {uploadError && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-accent)]" />
              <span className="min-w-0 break-words">{uploadError}</span>
            </div>
          )}

          {/* Documents List */}
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-[var(--z-text-secondary)]">
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" />
              <span>Loading documents...</span>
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
          ) : documents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--z-border-strong)] bg-[var(--glass-bg)] py-10 px-4 text-center">
              <FileText className="w-6 h-6 mx-auto mb-2 text-[var(--z-text-secondary)]" aria-hidden="true" />
              <p className="text-sm font-medium text-[var(--z-text-primary)]">No documents uploaded</p>
              <p className="text-xs mt-1 text-[var(--z-text-secondary)]">
                Upload PDF, TXT, MD, or CSV files to ground answers with citations.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5" aria-label="Uploaded documents">
              {documents.map((doc) => {
                const isConfirmingDelete = confirmDeleteId === doc.id;
                const isDeleting = deletingId === doc.id;
                const isProcessing = doc.status === 'processing' || doc.status === 'pending';

                return (
                  <li
                    key={doc.id}
                    className="rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] p-3.5 transition-colors motion-reduce:transition-none hover:border-[var(--z-border-strong)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <FileText
                          className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-text-secondary)]"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-sm font-medium text-[var(--z-text-primary)] break-words">
                            {doc.name}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--z-text-secondary)]">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium ${
                                doc.status === 'ready'
                                  ? 'border-[var(--z-accent)] bg-[var(--z-accent)] text-[var(--z-accent-contrast)]'
                                  : 'border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] text-[var(--z-text-primary)]'
                              }`}
                            >
                              {isProcessing && (
                                <Loader2 className="w-3 h-3 animate-spin motion-reduce:animate-none" />
                              )}
                              <span>{getStatusLabel(doc.status)}</span>
                            </span>
                            <span>{formatFileSize(doc.size_bytes)}</span>
                            {typeof doc.chunk_count === 'number' && (
                              <span>
                                {doc.chunk_count} {doc.chunk_count === 1 ? 'chunk' : 'chunks'}
                              </span>
                            )}
                            {typeof doc.page_count === 'number' && (
                              <span>
                                {doc.page_count} {doc.page_count === 1 ? 'page' : 'pages'}
                              </span>
                            )}
                          </div>
                          {doc.status === 'error' && doc.error_message && (
                            <p className="text-xs text-[var(--z-text-secondary)] break-words pt-0.5">
                              {doc.error_message}
                            </p>
                          )}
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
                              onClick={() => void handleConfirmDelete(doc.id)}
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
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setUploadError(null);
                              setConfirmDeleteId(doc.id);
                            }}
                            aria-label={`Delete document: ${doc.name}`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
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
