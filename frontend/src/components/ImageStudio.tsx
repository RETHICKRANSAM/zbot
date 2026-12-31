import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  Download,
  History,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  ApiError,
  downloadProtectedImage,
  editImage,
  generateImage,
  listImageHistory,
} from '../lib/api';
import type { ImageAspectRatio, ImageRecord, PublicConfig } from '../types/api';
import { BrandMark } from './BrandMark';

interface ImageStudioProps {
  token: string;
  publicConfig: PublicConfig | null;
  activeConversationId: string | null;
  initialEditImage?: ImageRecord | null;
  onClearInitialEdit?: () => void;
  initialUploadFile?: File | null;
  onClearInitialUpload?: () => void;
  onSessionExpired: () => void;
}

const DEFAULT_ASPECT_RATIOS: ImageAspectRatio[] = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const ALLOWED_UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_CLIENT_IMAGE_BYTES = 10 * 1024 * 1024;

export function ImageStudio({
  token,
  publicConfig,
  activeConversationId,
  initialEditImage,
  onClearInitialEdit,
  initialUploadFile,
  onClearInitialUpload,
  onSessionExpired,
}: ImageStudioProps) {
  const aspectRatios = (
    publicConfig?.image_aspect_ratios?.length ? publicConfig.image_aspect_ratios : DEFAULT_ASPECT_RATIOS
  ) as ImageAspectRatio[];
  const availableModels = publicConfig?.image_models?.length
    ? publicConfig.image_models
    : [publicConfig?.default_image_model || 'gemini-2.5-flash-image'];

  const [mode, setMode] = useState<'generate' | 'edit'>('generate');
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>('1:1');
  const [selectedModel, setSelectedModel] = useState<string>(
    publicConfig?.default_image_model || 'gemini-2.5-flash-image'
  );

  // Editing source state (supports fresh file upload OR chaining from a generated/edited ImageRecord)
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState<string | null>(null);
  const [referenceImage, setReferenceImage] = useState<ImageRecord | null>(null);
  const [originalImage, setOriginalImage] = useState<ImageRecord | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // Active output + last action for Regenerate / Retry
  const [activeResult, setActiveResult] = useState<ImageRecord | null>(null);
  const [lastRequest, setLastRequest] = useState<{
    mode: 'generate' | 'edit';
    prompt: string;
    aspectRatio: ImageAspectRatio;
    model: string;
    uploadFile: File | null;
    sourceImageId: string | null;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryableError, setRetryableError] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [brokenImageIds, setBrokenImageIds] = useState<Set<string>>(() => new Set());

  // History
  const [history, setHistory] = useState<ImageRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      runAbortRef.current?.abort();
      historyAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (publicConfig?.default_image_model) {
      setSelectedModel(publicConfig.default_image_model);
    }
  }, [publicConfig?.default_image_model]);

  const stageUploadFile = useCallback((file: File) => {
    if (!ALLOWED_UPLOAD_TYPES.has(file.type)) {
      setError('Unsupported file format. Please upload a PNG, JPG, or WebP image.');
      setRetryableError(false);
      return;
    }
    if (file.size > MAX_CLIENT_IMAGE_BYTES) {
      setError('Image exceeds the 10 MB upload limit.');
      setRetryableError(false);
      return;
    }

    setError(null);
    setRetryableError(false);
    setUploadFile(file);
    setReferenceImage(null);
    setOriginalImage(null);
    setMode('edit');
  }, []);

  useEffect(() => {
    if (!initialEditImage) return;
    setMode('edit');
    setUploadFile(null);
    setReferenceImage(initialEditImage);
    setOriginalImage(initialEditImage);
    setActiveResult(initialEditImage);
    setError(null);
    setRetryableError(false);
    onClearInitialEdit?.();
  }, [initialEditImage, onClearInitialEdit]);

  useEffect(() => {
    if (!initialUploadFile) return;
    stageUploadFile(initialUploadFile);
    onClearInitialUpload?.();
  }, [initialUploadFile, onClearInitialUpload, stageUploadFile]);

  useEffect(() => {
    if (!uploadFile) {
      setUploadPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(uploadFile);
    setUploadPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [uploadFile]);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;

    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const items = await listImageHistory(token, { limit: 40 });
      if (controller.signal.aborted || !isMountedRef.current) return;
      setHistory(items);
      setBrokenImageIds(new Set());
    } catch (err) {
      if (controller.signal.aborted || !isMountedRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setHistoryError(err instanceof Error ? err.message : 'Failed to load image history.');
    } finally {
      if (!controller.signal.aborted && isMountedRef.current) {
        setHistoryLoading(false);
      }
    }
  }, [token, onSessionExpired]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleSelectFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    stageUploadFile(file);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!busy) setIsDragOver(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!busy && !isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      stageUploadFile(file);
    }
  };

  const markImageBroken = useCallback((id: string) => {
    setBrokenImageIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const executeRun = async (params: {
    runMode: 'generate' | 'edit';
    runPrompt: string;
    runRatio: ImageAspectRatio;
    runModel: string;
    runFile: File | null;
    runSourceId: string | null;
  }) => {
    const cleanPrompt = params.runPrompt.trim();
    if (!cleanPrompt) {
      setError('Please enter an image description or editing instruction.');
      setRetryableError(false);
      return;
    }
    if (params.runMode === 'edit' && !params.runFile && !params.runSourceId) {
      setError('Upload a PNG, JPG, or WebP image—or choose an existing image from history—before editing.');
      setRetryableError(false);
      return;
    }

    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    setBusy(true);
    setError(null);
    setRetryableError(false);
    setProgressLabel(
      params.runMode === 'generate'
        ? `Generating ${params.runRatio} image with ${params.runModel}...`
        : `Applying multimodal image edit with ${params.runModel}...`
    );
    setLastRequest({
      mode: params.runMode,
      prompt: cleanPrompt,
      aspectRatio: params.runRatio,
      model: params.runModel,
      uploadFile: params.runFile,
      sourceImageId: params.runSourceId,
    });

    try {
      if (params.runMode === 'generate') {
        const record = await generateImage(token, {
          prompt: cleanPrompt,
          aspect_ratio: params.runRatio,
          conversation_id: activeConversationId,
          model: params.runModel,
        });
        if (controller.signal.aborted || !isMountedRef.current) return;
        setOriginalImage(null);
        setActiveResult(record);
        setHistory((prev) => [record, ...prev.filter((item) => item.id !== record.id)]);
      } else {
        const res = await editImage(token, {
          prompt: cleanPrompt,
          aspect_ratio: params.runRatio,
          conversation_id: activeConversationId,
          source_image_id: params.runSourceId,
          model: params.runModel,
          file: params.runFile,
        });
        if (controller.signal.aborted || !isMountedRef.current) return;
        setActiveResult(res.image);
        setUploadFile(null);
        setReferenceImage(res.image);
        setOriginalImage(res.original_image || res.source_image || originalImage);
        const added = [res.image, ...(res.source_image ? [res.source_image] : [])];
        setHistory((prev) => {
          const ids = new Set(added.map((a) => a.id));
          return [...added, ...prev.filter((item) => !ids.has(item.id))];
        });
      }
    } catch (err) {
      if (controller.signal.aborted || !isMountedRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setError(err instanceof Error ? err.message : 'Image request failed.');
      setRetryableError(true);
    } finally {
      if (!controller.signal.aborted && isMountedRef.current) {
        setBusy(false);
        setProgressLabel(null);
      }
    }
  };

  const handleSubmit = () => {
    void executeRun({
      runMode: mode,
      runPrompt: prompt,
      runRatio: aspectRatio,
      runModel: selectedModel,
      runFile: uploadFile,
      runSourceId: referenceImage?.id || null,
    });
  };

  const handlePromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!busy && prompt.trim()) {
        handleSubmit();
      }
    }
  };

  const handleCancelActiveRun = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setBusy(false);
    setProgressLabel(null);
  };

  const handleRegenerate = () => {
    if (lastRequest) {
      void executeRun({
        runMode: lastRequest.mode,
        runPrompt: lastRequest.prompt,
        runRatio: lastRequest.aspectRatio,
        runModel: lastRequest.model,
        runFile: lastRequest.uploadFile,
        runSourceId: lastRequest.sourceImageId,
      });
    } else if (activeResult) {
      void executeRun({
        runMode: activeResult.image_type === 'edited' ? 'edit' : 'generate',
        runPrompt: activeResult.prompt,
        runRatio: (aspectRatios.includes(activeResult.aspect_ratio as ImageAspectRatio)
          ? activeResult.aspect_ratio
          : '1:1') as ImageAspectRatio,
        runModel: activeResult.model,
        runFile: null,
        runSourceId: activeResult.parent_image_id,
      });
    }
  };

  const handleUseForEdit = (img: ImageRecord) => {
    if (busy) return;
    setMode('edit');
    setUploadFile(null);
    setReferenceImage(img);
    if (img.image_type === 'edited' && img.original_image_id) {
      const matchedOriginal =
        originalImage?.id === img.original_image_id
          ? originalImage
          : history.find((item) => item.id === img.original_image_id) || img;
      setOriginalImage(matchedOriginal);
    } else {
      setOriginalImage(img);
    }
    setActiveResult(img);
    setError(null);
    setRetryableError(false);
  };

  const handleSelectHistoryItem = (item: ImageRecord) => {
    if (busy) return;
    if (item.image_type === 'edited' && item.original_image_id) {
      const matchedOriginal =
        originalImage?.id === item.original_image_id
          ? originalImage
          : history.find((entry) => entry.id === item.original_image_id) || null;
      setOriginalImage(matchedOriginal);
    } else {
      setOriginalImage(null);
    }
    setActiveResult(item);
    setError(null);
    setRetryableError(false);
  };

  const handleDownload = async (img: ImageRecord) => {
    setDownloadingId(img.id);
    try {
      await downloadProtectedImage(token, img);
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not download image.');
      setRetryableError(false);
    } finally {
      if (isMountedRef.current) {
        setDownloadingId(null);
      }
    }
  };

  const currentSourcePreview = uploadPreviewUrl || referenceImage?.signed_url || null;

  const glassPanelClass = 'z-glass-panel rounded-[22px] bg-[var(--glass-bg)]';

  const glassElevatedClass =
    'z-glass-elevated rounded-[22px] bg-[var(--glass-bg-strong)]';

  const previewFrameClass =
    'rounded-xl overflow-hidden border border-[var(--z-border)] bg-[var(--z-code-bg)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)]';

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 pt-[calc(4.5rem+env(safe-area-inset-top,0px))] pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
      <div className="max-w-4xl mx-auto space-y-6 z-fade-up motion-reduce:animate-none">
        {/* Studio Header & Mode Tabs */}
        <div className={`${glassPanelClass} p-5 sm:p-6 space-y-5`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <BrandMark size="sm" glow />
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[var(--z-text-muted)]">
                  Creative Studio
                </p>
                <h2 className="font-editorial text-[26px] font-medium leading-tight tracking-[-0.015em] text-[var(--z-text-primary)] truncate">
                  Z Image Studio
                </h2>
                <p className="text-xs text-[var(--z-text-secondary)]">
                  Gemini image generation &amp; iterative editing saved privately to Supabase
                </p>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Image studio mode"
              className="inline-flex w-full sm:w-auto p-1 rounded-xl bg-[var(--z-input-bg)] dark:bg-[var(--glass-bg)] border border-[var(--z-border)] shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'generate'}
                disabled={busy}
                onClick={() => {
                  setMode('generate');
                  setOriginalImage(null);
                  setError(null);
                  setRetryableError(false);
                }}
                className={`flex-1 sm:flex-initial min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                  mode === 'generate'
                    ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] font-semibold shadow-xs'
                    : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--glass-bg-hover)]'
                }`}
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>Generate</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'edit'}
                disabled={busy}
                onClick={() => {
                  setMode('edit');
                  setError(null);
                  setRetryableError(false);
                }}
                className={`flex-1 sm:flex-initial min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                  mode === 'edit'
                    ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] font-semibold shadow-xs'
                    : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--glass-bg-hover)]'
                }`}
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>Edit Image</span>
              </button>
            </div>
          </div>

          {/* Edit Source Uploader / Active Reference */}
          {mode === 'edit' && (
            <div
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`rounded-xl border border-dashed p-3.5 space-y-3 transition-colors ${
                isDragOver
                  ? 'border-[var(--z-accent)] bg-[var(--z-accent-soft)]'
                  : 'border-[var(--z-border-strong)] bg-[var(--z-input-bg)] dark:bg-[var(--glass-bg)]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--z-text-primary)] min-w-0 flex-1">
                  <Layers className="w-4 h-4 shrink-0 text-[var(--z-accent)]" />
                  <span className="min-w-0 break-words">
                    {uploadFile
                      ? `Uploaded source: ${uploadFile.name}`
                      : referenceImage
                      ? `Active reference (${referenceImage.image_type}): ${referenceImage.prompt.slice(0, 60)}`
                      : 'Drag & drop or upload PNG, JPG, or WebP (max 10 MB), or pick an image below'}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={fileInputRef}
                    id="image-studio-file-input"
                    name="image_file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleSelectFile}
                    className="hidden"
                    aria-label="Upload image for editing"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-medium text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Upload className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span>Upload Image</span>
                  </button>
                  {(uploadFile || referenceImage) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setUploadFile(null);
                        setReferenceImage(null);
                        setOriginalImage(null);
                        setError(null);
                        setRetryableError(false);
                      }}
                      aria-label="Clear source image"
                      className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {currentSourcePreview && (
                <div className="flex items-center gap-3 pt-1">
                  <img
                    src={currentSourcePreview}
                    alt="Current reference source"
                    className="w-16 h-16 shrink-0 rounded-xl object-cover border border-[var(--z-border)] bg-[var(--z-code-bg)]"
                  />
                  <div className="text-xs text-[var(--z-text-secondary)] space-y-0.5 min-w-0 flex-1">
                    <p className="font-medium text-[var(--z-text-primary)]">
                      Ready for multimodal editing
                    </p>
                    <p className="break-words">
                      Original uploaded images are preserved separately in your private history.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Prompt + Aspect Ratio + Model + Submit */}
          <div className="space-y-3">
            <textarea
              id="image-studio-prompt"
              name="prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handlePromptKeyDown}
              disabled={busy}
              placeholder={
                mode === 'generate'
                  ? 'Describe the image you want to create (e.g., "Architectural minimalist concrete pavilion with soft natural daylight")...'
                  : 'Describe what to edit (e.g., "Replace the background with a misty mountain horizon and dramatic soft shadows")...'
              }
              aria-label="Image prompt"
              className="w-full resize-none rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] hover:border-[var(--z-border-strong)] focus:outline-none focus:bg-[var(--glass-bg-strong)] focus:border-[var(--z-accent)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]/35 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            />

            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="text-xs font-medium text-[var(--z-text-secondary)]">Aspect:</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Aspect ratio selection">
                  {aspectRatios.map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      disabled={busy}
                      onClick={() => setAspectRatio(ratio)}
                      aria-pressed={aspectRatio === ratio}
                      className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-xs font-mono transition-all disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                        aspectRatio === ratio
                          ? 'bg-[var(--z-accent)] text-[var(--z-accent-contrast)] font-semibold border border-transparent shadow-xs'
                          : 'border border-[var(--z-border)] bg-[var(--z-input-bg)] dark:bg-[var(--glass-bg)] text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)]'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>

                <label htmlFor="image-model-select" className="sr-only">
                  Image Model
                </label>
                <select
                  id="image-model-select"
                  name="image_model"
                  value={selectedModel}
                  disabled={busy}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="max-w-full min-w-0 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-[var(--z-border)] bg-[var(--z-input-bg)] dark:bg-[var(--glass-bg)] text-xs font-mono text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] focus:outline-none focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {availableModels.map((m) => (
                    <option
                      key={m}
                      value={m}
                      className="bg-[var(--z-bg)] text-[var(--z-text-primary)]"
                    >
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSubmit}
                disabled={busy || !prompt.trim()}
                className="w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-[0.99] motion-reduce:active:scale-100 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-semibold shadow-sm transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" />
                ) : mode === 'generate' ? (
                  <Sparkles className="w-4 h-4" />
                ) : (
                  <Wand2 className="w-4 h-4" />
                )}
                <span>{mode === 'generate' ? 'Generate Image' : 'Apply Edit'}</span>
              </button>
            </div>
          </div>

          {busy && progressLabel && (
            <div
              role="status"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] px-3.5 py-2.5 text-xs text-[var(--z-text-primary)] flex items-center justify-between gap-2.5"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full bg-[var(--z-highlight)] animate-pulse motion-reduce:animate-none shrink-0"
                />
                <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none shrink-0 text-[var(--z-accent)]" />
                <span className="min-w-0 break-words">{progressLabel}</span>
              </div>
              <button
                type="button"
                onClick={handleCancelActiveRun}
                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-code-bg)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-xs font-medium text-[var(--z-text-primary)] shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                Cancel
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] px-3.5 py-2.5 text-xs text-[var(--z-text-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-text-primary)]" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
              {lastRequest && retryableError && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRegenerate}
                  className="min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--z-code-bg)] border border-[var(--z-border)] text-[var(--z-text-primary)] font-medium shrink-0 hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <RotateCcw className="w-3 h-3 text-[var(--z-accent)]" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Active Output Showcase */}
        {activeResult && (
          <div className={`${glassElevatedClass} p-4 sm:p-5 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide bg-[var(--z-code-header)] text-[var(--z-accent)] border border-[var(--z-border)] shrink-0">
                  {activeResult.image_type}
                </span>
                <span className="text-xs font-mono text-[var(--z-text-muted)] truncate">
                  {activeResult.model} · {activeResult.aspect_ratio}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleUseForEdit(activeResult)}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-medium text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                  <span>Use for Next Edit</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRegenerate}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-medium text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                  <span>Regenerate</span>
                </button>
                <button
                  type="button"
                  disabled={downloadingId === activeResult.id}
                  onClick={() => void handleDownload(activeResult)}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  {downloadingId === activeResult.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>{downloadingId === activeResult.id ? 'Downloading...' : 'Download'}</span>
                </button>
              </div>
            </div>

            <div
              className={`grid gap-4 ${
                originalImage && originalImage.id !== activeResult.id
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1'
              }`}
            >
              {originalImage && originalImage.id !== activeResult.id && (
                <div className="space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs text-[var(--z-text-secondary)]">
                    <span className="font-medium text-[var(--z-text-primary)] truncate">
                      Preserved Original
                    </span>
                    <button
                      type="button"
                      disabled={downloadingId === originalImage.id}
                      onClick={() => void handleDownload(originalImage)}
                      className="text-[var(--z-accent)] hover:underline disabled:opacity-50 disabled:cursor-not-allowed font-medium px-1.5 py-0.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] shrink-0"
                    >
                      {downloadingId === originalImage.id ? 'Downloading...' : 'Download Original'}
                    </button>
                  </div>
                  <div className={previewFrameClass}>
                    {brokenImageIds.has(originalImage.id) ? (
                      <div className="h-48 flex flex-col items-center justify-center gap-1.5 text-xs text-[var(--z-text-muted)]">
                        <ImageIcon className="w-5 h-5" />
                        <span>Original preview unavailable</span>
                      </div>
                    ) : (
                      <img
                        src={originalImage.signed_url}
                        alt="Original uploaded image"
                        onError={() => markImageBroken(originalImage.id)}
                        className="w-full max-h-[420px] object-contain mx-auto"
                      />
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-2 min-w-0">
                {originalImage && originalImage.id !== activeResult.id && (
                  <p className="text-xs font-medium text-[var(--z-text-primary)]">
                    Latest Output
                  </p>
                )}
                <div className={previewFrameClass}>
                  {brokenImageIds.has(activeResult.id) ? (
                    <div className="h-48 flex flex-col items-center justify-center gap-1.5 text-xs text-[var(--z-text-muted)]">
                      <ImageIcon className="w-5 h-5" />
                      <span>Image preview unavailable</span>
                    </div>
                  ) : (
                    <img
                      src={activeResult.signed_url}
                      alt={activeResult.prompt}
                      onError={() => markImageBroken(activeResult.id)}
                      className="w-full max-h-[460px] object-contain mx-auto"
                    />
                  )}
                </div>
              </div>
            </div>

            <p className="text-xs text-[var(--z-text-secondary)] leading-relaxed break-words">
              <span className="font-semibold text-[var(--z-text-primary)]">Prompt:</span>{' '}
              {activeResult.prompt}
            </p>
            {activeResult.caption && (
              <p className="text-xs text-[var(--z-text-muted)] italic break-words">
                {activeResult.caption}
              </p>
            )}
          </div>
        )}

        {/* Image History */}
        <div className={`${glassPanelClass} p-4 sm:p-5 space-y-3.5`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <History className="w-4 h-4 shrink-0 text-[var(--z-accent)]" />
              <h3 className="text-sm font-semibold text-[var(--z-text-primary)] truncate">
                Image History
              </h3>
            </div>
            <button
              type="button"
              disabled={historyLoading}
              onClick={() => void loadHistory()}
              aria-label="Refresh image history"
              className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] text-xs font-medium text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[var(--z-accent)] ${historyLoading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {historyError && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong,var(--glass-bg-hover))] px-3.5 py-2.5 text-xs text-[var(--z-text-primary)] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-text-primary)]" />
              <span className="min-w-0 break-words">{historyError}</span>
            </div>
          )}

          {historyLoading && history.length === 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="aspect-video rounded-xl bg-[var(--z-skeleton-bg,var(--glass-bg))] border border-[var(--z-border)] animate-pulse motion-reduce:animate-none"
                />
              ))}
            </div>
          ) : history.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--z-text-muted)] space-y-2">
              <ImageIcon className="w-6 h-6 mx-auto text-[var(--z-accent)] opacity-70" />
              <p>No generated or edited images yet. Create your first image above.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="group rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg-strong,var(--glass-bg))] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--z-border-strong)] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)] overflow-hidden flex flex-col transition-all"
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSelectHistoryItem(item)}
                    className="relative aspect-video bg-[var(--z-code-bg)] overflow-hidden disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    {brokenImageIds.has(item.id) ? (
                      <div className="w-full h-full flex items-center justify-center text-[var(--z-text-muted)]">
                        <ImageIcon className="w-5 h-5" />
                      </div>
                    ) : (
                      <img
                        src={item.signed_url}
                        alt={item.prompt}
                        loading="lazy"
                        onError={() => markImageBroken(item.id)}
                        className="w-full h-full object-cover group-hover:scale-[1.02] motion-reduce:group-hover:scale-100 transition-transform duration-200"
                      />
                    )}
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide bg-[var(--glass-bg-strong)] text-[var(--z-text-primary)] border border-[var(--z-border-strong)] backdrop-blur-md shadow-xs">
                      {item.image_type}
                    </span>
                  </button>
                  <div className="p-2.5 flex-1 flex flex-col justify-between gap-2 min-w-0">
                    <p className="text-xs text-[var(--z-text-primary)] line-clamp-2 break-words">
                      {item.prompt}
                    </p>
                    <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-[var(--z-border)]">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleUseForEdit(item)}
                        className="px-2 py-1 -ml-1 rounded-md text-[11px] font-medium text-[var(--z-accent)] hover:underline disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={downloadingId === item.id}
                        onClick={() => void handleDownload(item)}
                        className="px-2 py-1 -mr-1 rounded-md text-[11px] font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] hover:underline disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                      >
                        {downloadingId === item.id ? 'Downloading...' : 'Download'}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
