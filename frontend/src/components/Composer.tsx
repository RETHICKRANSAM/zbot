import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { AlertCircle, ArrowUp, Globe, ImagePlus, Loader2, Mic, Paperclip, Square, X } from 'lucide-react';
import type { FeatureFlags, VoiceTranscribeResponse } from '../types/api';

type VoiceCaptureState = 'idle' | 'requesting' | 'recording' | 'transcribing';

function formatDetectedVoiceLabel(res: VoiceTranscribeResponse): string | null {
  const style = (res.detected_style || '').trim().toLowerCase();
  if (style === 'tanglish') return 'Tanglish';
  if (style === 'tamil') return 'Tamil';
  if (style === 'english') return 'English';
  if (style === 'hindi') return 'Hindi';
  if (style === 'mixed') return 'Tamil / English';

  const candidates = [
    ...(Array.isArray(res.detected_languages) ? res.detected_languages : []),
    res.language_code || '',
  ];
  for (const raw of candidates) {
    const norm = raw.trim().toLowerCase();
    if (!norm) continue;
    if (norm === 'tanglish') return 'Tanglish';
    if (norm === 'ta' || norm === 'tam' || norm === 'ta-in' || norm === 'tamil') return 'Tamil';
    if (norm === 'en' || norm === 'eng' || norm === 'en-in' || norm === 'en-us' || norm === 'english') {
      return 'English';
    }
    if (norm === 'hi' || norm === 'hin' || norm === 'hindi') return 'Hindi';
  }
  return null;
}

function formatRecordingDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function pickAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

function extensionFromMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('flac')) return 'flac';
  return 'webm';
}

function describeMicrophoneError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Microphone permission was denied. Allow microphone access in your browser site settings and try again.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No microphone was found. Connect an audio input device or check your sound settings.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Your microphone is currently in use by another app or unavailable.';
    }
    if (name === 'SecurityError') {
      return 'Microphone recording requires a secure (HTTPS) connection.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Unable to access the microphone.';
}

interface ComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop: () => void;
  isStreaming: boolean;
  disabled?: boolean;
  features: FeatureFlags;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  onAttachFile?: (file: File) => void;
  imageGenerationEnabled?: boolean;
  onUploadImage?: (file: File) => void;
  models?: string[];
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
  onTranscribeVoice?: (
    audioBlob: Blob,
    filename: string,
    signal: AbortSignal
  ) => Promise<VoiceTranscribeResponse | string>;
  onVoiceTranscribed?: (result: VoiceTranscribeResponse | null) => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  isStreaming,
  disabled = false,
  features,
  webSearchEnabled = true,
  onToggleWebSearch,
  onAttachFile,
  imageGenerationEnabled = false,
  onUploadImage,
  models,
  selectedModel,
  onSelectModel,
  onTranscribeVoice,
  onVoiceTranscribed,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);

  const [voiceState, setVoiceState] = useState<VoiceCaptureState>('idle');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [detectedVoiceLabel, setDetectedVoiceLabel] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onTranscribeVoiceRef = useRef(onTranscribeVoice);
  onTranscribeVoiceRef.current = onTranscribeVoice;
  const onVoiceTranscribedRef = useRef(onVoiceTranscribed);
  onVoiceTranscribedRef.current = onVoiceTranscribed;

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingIntentRef = useRef<'transcribe' | 'cancel' | null>(null);
  const requestCancelledRef = useRef(false);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioMeterIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioMeterStatsRef = useRef<{ sampleCount: number; maxPeakRms: number }>({
    sampleCount: 0,
    maxPeakRms: 0,
  });

  const stopAudioMeter = useCallback(() => {
    if (audioMeterIntervalRef.current !== null) {
      clearInterval(audioMeterIntervalRef.current);
      audioMeterIntervalRef.current = null;
    }
    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    if (ctx) {
      try {
        void ctx.close();
      } catch {
        // ignore AudioContext close errors
      }
    }
  }, []);

  const clearRecordingTimer = useCallback(() => {
    if (recordingTimerRef.current !== null) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  }, []);

  const stopMediaTracks = useCallback(() => {
    stopAudioMeter();
    const stream = mediaStreamRef.current;
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore track stop errors
      }
    }
    mediaStreamRef.current = null;
  }, [stopAudioMeter]);

  const cleanupVoiceResources = useCallback(() => {
    requestCancelledRef.current = true;
    recordingIntentRef.current = 'cancel';
    clearRecordingTimer();
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      } catch {
        // ignore recorder stop errors
      }
    }
    stopMediaTracks();
  }, [clearRecordingTimer, stopMediaTracks]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupVoiceResources();
    };
  }, [cleanupVoiceResources]);

  useEffect(() => {
    if (!features.voice) {
      cleanupVoiceResources();
      setVoiceState('idle');
      setRecordingSeconds(0);
      setVoiceError(null);
      setDetectedVoiceLabel(null);
    }
  }, [features.voice, cleanupVoiceResources]);

  useEffect(() => {
    if (!value.trim() && detectedVoiceLabel) {
      setDetectedVoiceLabel(null);
      onVoiceTranscribedRef.current?.(null);
    }
  }, [value, detectedVoiceLabel]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isStreaming && value.trim() && !disabled && voiceState === 'idle') {
        onSend();
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFileName(file.name);
    onAttachFile?.(file);
    e.target.value = '';
  };

  const handleImageUploadChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onUploadImage?.(file);
  };

  const handleCancelRecording = () => {
    requestCancelledRef.current = true;
    recordingIntentRef.current = 'cancel';
    clearRecordingTimer();

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
    }
    try {
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {
      // ignore recorder stop errors
    } finally {
      stopMediaTracks();
    }

    setRecordingSeconds(0);
    setVoiceState('idle');
  };

  const handleStopAndTranscribe = () => {
    const recorder = mediaRecorderRef.current;
    clearRecordingTimer();

    if (!recorder || recorder.state === 'inactive') {
      stopMediaTracks();
      setRecordingSeconds(0);
      setVoiceState('idle');
      return;
    }

    recordingIntentRef.current = 'transcribe';
    try {
      recorder.stop();
    } catch {
      setRecordingSeconds(0);
      setVoiceState('idle');
      setVoiceError('Could not finalize voice recording. Please try again.');
    } finally {
      stopMediaTracks();
    }
  };

  const handleCancelTranscription = () => {
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    setVoiceState('idle');
  };

  const handleStartRecording = async () => {
    if (!features.voice || isStreaming || disabled || voiceState !== 'idle') return;
    setVoiceError(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceError(
        'Voice recording is not supported in this browser. Use a recent browser (Chrome, Edge, Firefox, or Safari) over HTTPS.'
      );
      return;
    }

    requestCancelledRef.current = false;
    recordingIntentRef.current = null;
    setRecordingSeconds(0);
    setVoiceState('requesting');

    let acquiredStream: MediaStream | null = null;
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: true });

      if (!mountedRef.current || requestCancelledRef.current) {
        for (const track of acquiredStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }

      mediaStreamRef.current = acquiredStream;
      const chosenMime = pickAudioMimeType();
      const recorder = chosenMime
        ? new MediaRecorder(acquiredStream, { mimeType: chosenMime })
        : new MediaRecorder(acquiredStream);

      const sessionChunks: BlobPart[] = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          sessionChunks.push(event.data);
        }
      };

      recorder.onerror = () => {
        clearRecordingTimer();
        stopMediaTracks();
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }
        sessionChunks.length = 0;
        if (mountedRef.current) {
          setRecordingSeconds(0);
          setVoiceState('idle');
          setVoiceError('Audio recording failed. Please check your microphone and try again.');
        }
      };

      recorder.onstop = async () => {
        clearRecordingTimer();
        stopMediaTracks();
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }

        const intent = recordingIntentRef.current;
        recordingIntentRef.current = null;
        const meterSnapshot = { ...audioMeterStatsRef.current };
        const chunks = sessionChunks.splice(0, sessionChunks.length);

        if (intent === 'cancel' || !mountedRef.current) {
          if (mountedRef.current) {
            setRecordingSeconds(0);
            setVoiceState('idle');
          }
          return;
        }

        const rawMime =
          recorder.mimeType ||
          (chunks[0] instanceof Blob ? chunks[0].type : '') ||
          chosenMime ||
          'audio/webm';
        const cleanMime = rawMime.split(';')[0].trim() || 'audio/webm';
        const audioBlob = new Blob(chunks, { type: cleanMime });

        if (audioBlob.size === 0) {
          setRecordingSeconds(0);
          setVoiceState('idle');
          setVoiceError('No audio was captured. Please try speaking again.');
          return;
        }

        if (meterSnapshot.sampleCount >= 5 && meterSnapshot.maxPeakRms < 0.001) {
          setRecordingSeconds(0);
          setVoiceState('idle');
          setVoiceError(
            'No speech audio was detected (microphone appeared silent). Check your mic and try again.'
          );
          return;
        }

        const transcribeHandler = onTranscribeVoiceRef.current;
        if (!transcribeHandler) {
          setRecordingSeconds(0);
          setVoiceState('idle');
          setVoiceError('Voice transcription is currently unavailable.');
          return;
        }

        const controller = new AbortController();
        transcribeAbortRef.current = controller;
        setRecordingSeconds(0);
        setVoiceState('transcribing');

        try {
          const filename = `voice-recording.${extensionFromMimeType(cleanMime)}`;
          const rawResult = await transcribeHandler(audioBlob, filename, controller.signal);
          if (!mountedRef.current || controller.signal.aborted) {
            return;
          }
          const result: VoiceTranscribeResponse =
            typeof rawResult === 'string' ? { text: rawResult } : rawResult;
          const cleaned = (result.text || '').trim();
          if (result.speech_detected === false || !cleaned) {
            setVoiceError('No clear speech was detected in the recording. Please try speaking again.');
            return;
          }
          const currentDraft = valueRef.current;
          const nextDraft = !currentDraft
            ? cleaned
            : currentDraft.endsWith(' ') || currentDraft.endsWith('\n')
            ? `${currentDraft}${cleaned}`
            : currentDraft.trim().length === 0
            ? cleaned
            : `${currentDraft} ${cleaned}`;
          onChangeRef.current(nextDraft);
          setDetectedVoiceLabel(formatDetectedVoiceLabel(result));
          onVoiceTranscribedRef.current?.(result);
          textareaRef.current?.focus();
        } catch (err) {
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            (err instanceof DOMException && err.name === 'AbortError')
          ) {
            return;
          }
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Failed to transcribe voice recording.';
          setVoiceError(message);
        } finally {
          if (transcribeAbortRef.current === controller) {
            transcribeAbortRef.current = null;
          }
          if (mountedRef.current) {
            setVoiceState('idle');
          }
        }
      };

      audioMeterStatsRef.current = { sampleCount: 0, maxPeakRms: 0 };
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (typeof AudioCtx === 'function') {
          const ctx = new AudioCtx();
          if (
            typeof ctx.createMediaStreamSource === 'function' &&
            typeof ctx.createAnalyser === 'function'
          ) {
            audioContextRef.current = ctx;
            const source = ctx.createMediaStreamSource(acquiredStream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            const samples = new Uint8Array(analyser.frequencyBinCount);
            audioMeterIntervalRef.current = setInterval(() => {
              try {
                analyser.getByteTimeDomainData(samples);
                let sumSquares = 0;
                for (let i = 0; i < samples.length; i += 1) {
                  const centered = (samples[i] - 128) / 128;
                  sumSquares += centered * centered;
                }
                const rms = Math.sqrt(sumSquares / Math.max(1, samples.length));
                audioMeterStatsRef.current.sampleCount += 1;
                if (rms > audioMeterStatsRef.current.maxPeakRms) {
                  audioMeterStatsRef.current.maxPeakRms = rms;
                }
              } catch {
                // ignore meter sampling errors
              }
            }, 60);
          } else {
            void ctx.close();
          }
        }
      } catch {
        stopAudioMeter();
      }

      recorder.start();
      setVoiceState('recording');
      clearRecordingTimer();
      recordingTimerRef.current = setInterval(() => {
        if (mountedRef.current) {
          setRecordingSeconds((prev) => prev + 1);
        }
      }, 1000);
    } catch (err) {
      if (acquiredStream) {
        for (const track of acquiredStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
      }
      stopMediaTracks();
      clearRecordingTimer();
      mediaRecorderRef.current = null;
      if (mountedRef.current) {
        setRecordingSeconds(0);
        setVoiceState('idle');
        setVoiceError(describeMicrophoneError(err));
      }
    }
  };

  return (
    <div className="sticky bottom-0 z-10 shrink-0 px-4 sm:px-6 pt-3 pb-4 bg-gradient-to-t from-[var(--z-bg)] via-[var(--z-bg)]/90 to-transparent">
      <div className="max-w-3xl mx-auto">
        <div className="z-glass-elevated backdrop-blur-[24px] rounded-2xl p-2.5 transition-all duration-200 focus-within:border-[var(--z-border-strong)]">
          {features.voice && voiceError && (
            <div
              role="alert"
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--z-highlight)]" />
                <span className="leading-relaxed break-words">{voiceError}</span>
              </div>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                aria-label="Dismiss voice error"
                className="p-0.5 rounded text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {features.voice && voiceState === 'requesting' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] px-3 py-2 flex items-center justify-between gap-2 text-xs text-[var(--z-text-secondary)]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--z-accent)] shrink-0" />
                <span className="truncate">Requesting microphone access...</span>
              </span>
              <button
                type="button"
                onClick={handleCancelRecording}
                aria-label="Cancel recording"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          )}

          {features.voice && voiceState === 'recording' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-input-bg)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-[var(--z-highlight)] animate-pulse shrink-0"
                />
                <div aria-hidden="true" className="flex items-center gap-[3px] h-4">
                  <span className="w-[2.5px] h-2 rounded-full bg-[var(--z-accent)] animate-pulse" />
                  <span className="w-[2.5px] h-3.5 rounded-full bg-[var(--z-highlight)] animate-pulse [animation-delay:120ms]" />
                  <span className="w-[2.5px] h-4 rounded-full bg-[var(--z-accent)] animate-pulse [animation-delay:240ms]" />
                  <span className="w-[2.5px] h-2.5 rounded-full bg-[var(--z-highlight)] animate-pulse [animation-delay:80ms]" />
                  <span className="w-[2.5px] h-3.5 rounded-full bg-[var(--z-accent)] animate-pulse [animation-delay:180ms]" />
                </div>
                <span className="text-xs font-medium text-[var(--z-text-primary)]">
                  Recording
                </span>
                <span
                  aria-label="Recording duration"
                  className="text-xs font-mono tabular-nums text-[var(--z-text-secondary)]"
                >
                  {formatRecordingDuration(recordingSeconds)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 ml-auto shrink-0">
                <button
                  type="button"
                  onClick={handleCancelRecording}
                  aria-label="Cancel recording"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopAndTranscribe}
                  aria-label="Stop recording"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-xs font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop &amp; Transcribe</span>
                </button>
              </div>
            </div>
          )}

          {features.voice && voiceState === 'transcribing' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-input-bg)] px-3 py-2 flex items-center justify-between gap-2 text-xs text-[var(--z-text-primary)]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--z-accent)] shrink-0" />
                <span className="font-medium truncate">Transcribing voice...</span>
              </span>
              <button
                type="button"
                onClick={handleCancelTranscription}
                aria-label="Cancel transcription"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          )}

          {(selectedFileName || (features.voice && detectedVoiceLabel && value.trim().length > 0)) && (
            <div className="px-2 pb-2 flex flex-wrap items-center gap-2">
              {selectedFileName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-highlight-soft)] border border-[var(--z-border-strong)] text-xs font-medium text-[var(--z-text-primary)]">
                  <Paperclip className="w-3 h-3 text-[var(--z-accent)] shrink-0" />
                  <span className="max-w-[200px] truncate">{selectedFileName}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFileName(null)}
                    aria-label="Remove attached file"
                    className="p-0.5 rounded text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}

              {features.voice && detectedVoiceLabel && value.trim().length > 0 && (
                <span
                  role="status"
                  aria-label={`Detected voice language: ${detectedVoiceLabel}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--z-highlight-soft)] border border-[var(--z-border-strong)] text-xs font-medium text-[var(--z-text-primary)]"
                >
                  <Mic className="w-3 h-3 text-[var(--z-accent)] shrink-0" />
                  <span>Detected: {detectedVoiceLabel}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setDetectedVoiceLabel(null);
                      onVoiceTranscribedRef.current?.(null);
                    }}
                    aria-label="Clear detected voice language"
                    className="p-0.5 rounded text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
            </div>
          )}

          <div className="flex items-end gap-2 rounded-xl px-1 py-0.5 transition-all duration-150 focus-within:bg-[var(--z-input-bg)]/60 focus-within:ring-1 focus-within:ring-[var(--z-accent)]/35">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder="Ask Z Chatbot anything... (Shift+Enter for new line)"
              aria-label="Message input"
              className="flex-1 resize-none bg-transparent px-2.5 py-2 text-[15px] leading-relaxed text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none max-h-[200px] disabled:opacity-60"
            />

            {features.voice && voiceState === 'idle' && (
              <button
                type="button"
                disabled={isStreaming || disabled}
                onClick={() => void handleStartRecording()}
                aria-label="Start voice recording"
                title="Voice input"
                className="p-2.5 rounded-xl border border-[var(--z-border)] bg-[var(--z-input-bg)] text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <Mic className="w-4 h-4" />
              </button>
            )}

            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                title="Stop generating"
                className="p-2.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 shadow-sm transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)]"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onSend}
                disabled={!value.trim() || disabled || voiceState !== 'idle'}
                aria-label="Send message"
                title="Send message"
                className="p-2.5 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:scale-100 disabled:hover:bg-[var(--z-accent)] shadow-sm transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--z-bg)]"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 px-1.5 mt-2 border-t border-[var(--z-border)]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {features.documents && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.txt,.md,.csv,.json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach document"
                    title="Attach document"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span>Attach</span>
                  </button>
                </>
              )}

              {imageGenerationEnabled && onUploadImage && (
                <>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleImageUploadChange}
                    className="hidden"
                    aria-label="Upload photo file"
                  />
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => imageInputRef.current?.click()}
                    aria-label="Upload image to edit"
                    title="Upload PNG, JPG, or WebP image to edit"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-[var(--z-border)] bg-[var(--z-surface)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <ImagePlus className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span className="hidden sm:inline">Upload image</span>
                  </button>
                </>
              )}

              {features.web_search && onToggleWebSearch && (
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={onToggleWebSearch}
                  aria-pressed={webSearchEnabled}
                  aria-label={webSearchEnabled ? 'Disable web search' : 'Enable web search'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                    webSearchEnabled
                      ? 'bg-[var(--z-highlight-soft)] text-[var(--z-text-primary)] border border-[var(--z-border-strong)]'
                      : 'text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border)] border border-transparent'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full ${
                      webSearchEnabled ? 'bg-[var(--z-highlight)]' : 'bg-[var(--z-text-muted)] opacity-50'
                    }`}
                  />
                  <Globe className={`w-3.5 h-3.5 ${webSearchEnabled ? 'text-[var(--z-accent)]' : ''}`} />
                  <span>{webSearchEnabled ? 'Web Search: Auto' : 'Web Search: Off'}</span>
                </button>
              )}

              {models && models.length > 0 && onSelectModel && (
                <select
                  aria-label="Select AI model"
                  value={selectedModel || models[0]}
                  disabled={isStreaming || disabled}
                  onChange={(e) => onSelectModel(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border border-[var(--z-border)] bg-[var(--z-input-bg)] text-[11px] font-mono text-[var(--z-text-primary)] hover:border-[var(--z-border-strong)] hover:bg-[var(--z-surface-hover)] focus:outline-none focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] transition-colors max-w-[165px] truncate disabled:opacity-45"
                >
                  {models.map((m) => (
                    <option key={m} value={m} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <span className="hidden sm:inline text-[11px] text-[var(--z-text-muted)]">
              Enter to send · Shift+Enter for new line
            </span>
          </div>
        </div>
        <p className="mt-2 text-center text-[11px] text-[var(--z-text-muted)]">
          Z Chatbot may make mistakes. Verify important details.
        </p>
      </div>
    </div>
  );
}
