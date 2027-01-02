import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  ArrowUp,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import type {
  FeatureFlags,
  VoiceLanguagePreference,
  VoiceTranscribeResponse,
} from '../types/api';
import {
  createSpeechRecognizer,
  isSpeechRecognitionSupported,
  type SpeechRecognitionController,
} from '../lib/speechRecognition';

type VoiceCaptureState = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'dictating';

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

function isSupportedImageFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp') {
    return true;
  }
  return /\.(png|jpe?g|webp)$/i.test(file.name);
}

function isSupportedDocumentFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (
    mime === 'application/pdf' ||
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    mime === 'text/csv' ||
    mime === 'application/json'
  ) {
    return true;
  }
  return /\.(pdf|txt|md|csv|json)$/i.test(file.name);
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
  voiceLanguage?: VoiceLanguagePreference;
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
  onAttachFile,
  imageGenerationEnabled = false,
  onUploadImage,
  models,
  selectedModel,
  onSelectModel,
  voiceLanguage,
  onTranscribeVoice,
  onVoiceTranscribed,
}: ComposerProps) {
  const composerRootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const isComposingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);

  const [voiceState, setVoiceState] = useState<VoiceCaptureState>('idle');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [detectedVoiceLabel, setDetectedVoiceLabel] = useState<string | null>(null);
  const [interimTranscript, setInterimTranscript] = useState('');
  const speechRecognizerRef = useRef<SpeechRecognitionController | null>(null);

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
    if (speechRecognizerRef.current) {
      speechRecognizerRef.current.cleanup();
      speechRecognizerRef.current = null;
    }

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

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = 200;
    el.style.height = 'auto';
    const nextHeight = Math.max(Math.min(el.scrollHeight, maxHeight), 40);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    let lastWidth = el.clientWidth;

    const handleWidthCheck = () => {
      const currentWidth = el.clientWidth;
      if (currentWidth !== lastWidth) {
        lastWidth = currentWidth;
        resizeTextarea();
      }
    };

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? el.clientWidth;
        if (width !== lastWidth) {
          lastWidth = width;
          resizeTextarea();
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', handleWidthCheck);
    return () => window.removeEventListener('resize', handleWidthCheck);
  }, [resizeTextarea]);

  useEffect(() => {
    const el = composerRootRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;

    const syncComposerHeight = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height > 0) {
        parent.style.setProperty('--z-composer-height', `${height}px`);
      }
    };

    syncComposerHeight();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        syncComposerHeight();
      });
      observer.observe(el);
      return () => {
        observer.disconnect();
        parent.style.removeProperty('--z-composer-height');
      };
    }

    window.addEventListener('resize', syncComposerHeight);
    return () => {
      window.removeEventListener('resize', syncComposerHeight);
      parent.style.removeProperty('--z-composer-height');
    };
  }, []);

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
      setInterimTranscript('');
    }
  }, [features.voice, cleanupVoiceResources]);

  useEffect(() => {
    speechRecognizerRef.current?.setLanguage(voiceLanguage);
  }, [voiceLanguage]);

  useEffect(() => {
    if (!value.trim() && detectedVoiceLabel) {
      setDetectedVoiceLabel(null);
      onVoiceTranscribedRef.current?.(null);
    }
  }, [value, detectedVoiceLabel]);

  const triggerSend = () => {
    if (isStreaming || disabled || voiceState !== 'idle' || !value.trim()) return;
    setSelectedFileName(null);
    onSend();
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || disabled || isStreaming) return;
    setSelectedFileName(file.name);
    onAttachFile?.(file);
  };

  const handleImageUploadChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || disabled || isStreaming) return;
    onUploadImage?.(file);
  };

  const handleIncomingFile = (file: File): boolean => {
    if (disabled || isStreaming) return false;
    if (imageGenerationEnabled && onUploadImage && isSupportedImageFile(file)) {
      onUploadImage(file);
      return true;
    }
    if (features.documents && isSupportedDocumentFile(file)) {
      setSelectedFileName(file.name);
      onAttachFile?.(file);
      return true;
    }
    return false;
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

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }
      e.preventDefault();
      triggerSend();
    }
  };

  const handleStopBrowserDictation = () => {
    if (speechRecognizerRef.current) {
      speechRecognizerRef.current.stop();
    } else {
      setVoiceState('idle');
      setInterimTranscript('');
    }
  };

  const handleCancelBrowserDictation = () => {
    if (speechRecognizerRef.current) {
      speechRecognizerRef.current.cleanup();
      speechRecognizerRef.current = null;
    }
    setInterimTranscript('');
    setVoiceState('idle');
  };

  const handleStartBrowserDictation = () => {
    if (!features.voice || isStreaming || disabled || voiceState !== 'idle') return;
    if (!isSpeechRecognitionSupported()) {
      setVoiceError('Browser speech recognition is not supported in this browser.');
      return;
    }

    setVoiceError(null);
    setInterimTranscript('');

    const controller = createSpeechRecognizer({
      language: voiceLanguage,
      continuous: true,
      interimResults: true,
      onStart: () => {
        if (!mountedRef.current) return;
        setVoiceState('dictating');
      },
      onInterim: (transcript) => {
        if (!mountedRef.current) return;
        setInterimTranscript(transcript);
      },
      onFinal: (transcript) => {
        if (!mountedRef.current) return;
        const cleaned = transcript.trim();
        setInterimTranscript('');
        if (!cleaned) return;
        const currentDraft = valueRef.current;
        const nextDraft = !currentDraft
          ? cleaned
          : currentDraft.endsWith(' ') || currentDraft.endsWith('\n')
          ? `${currentDraft}${cleaned}`
          : currentDraft.trim().length === 0
          ? cleaned
          : `${currentDraft} ${cleaned}`;
        onChangeRef.current(nextDraft);
        textareaRef.current?.focus();
      },
      onError: (message, code) => {
        if (!mountedRef.current) return;
        if (code !== 'aborted') {
          setVoiceError(message);
        }
        setInterimTranscript('');
        setVoiceState('idle');
        if (speechRecognizerRef.current === controller) {
          speechRecognizerRef.current = null;
        }
      },
      onEnd: () => {
        if (!mountedRef.current) return;
        setInterimTranscript('');
        setVoiceState('idle');
        if (speechRecognizerRef.current === controller) {
          speechRecognizerRef.current = null;
        }
      },
    });

    speechRecognizerRef.current = controller;
    const started = controller.start();
    if (!started) {
      speechRecognizerRef.current = null;
      setVoiceState('idle');
    }
  };

  const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    if (isStreaming) {
      e.preventDefault();
      onStop();
      return;
    }
    if (voiceState === 'requesting' || voiceState === 'recording') {
      e.preventDefault();
      handleCancelRecording();
      return;
    }
    if (voiceState === 'transcribing') {
      e.preventDefault();
      handleCancelTranscription();
      return;
    }
    if (voiceState === 'dictating') {
      e.preventDefault();
      handleCancelBrowserDictation();
    }
  };

  const canDropFiles =
    !disabled &&
    !isStreaming &&
    (Boolean(features.documents) || Boolean(imageGenerationEnabled && onUploadImage));

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropFiles) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropFiles) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropFiles) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!canDropFiles) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragActive(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleIncomingFile(file);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || isStreaming) return;
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      if (handleIncomingFile(file)) {
        e.preventDefault();
        return;
      }
    }
  };

  const handleStartRecording = async () => {
    if (!features.voice || isStreaming || disabled || voiceState !== 'idle') return;
    setVoiceError(null);

    const mediaRecorderUnavailable =
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined';

    if (mediaRecorderUnavailable) {
      if (isSpeechRecognitionSupported()) {
        handleStartBrowserDictation();
        return;
      }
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
    <div
      ref={composerRootRef}
      className="absolute inset-x-0 bottom-0 z-20 pointer-events-none px-3 sm:px-6 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[calc(var(--z-composer-height,10rem)+1.5rem)]"
        style={{
          background:
            'linear-gradient(to bottom, var(--z-scrim-top, transparent) 0%, var(--z-scrim-mid, var(--bg-primary)) 52%, var(--z-scrim-end, var(--bg-primary)) 100%)',
        }}
      />
      <div className="relative max-w-[820px] mx-auto pointer-events-auto">
        <div
          onKeyDown={handleContainerKeyDown}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`z-glass-composer z-composer-glow rounded-[22px] p-2.5 sm:px-3.5 sm:py-3 transition-all duration-200 motion-reduce:transition-none ${
            isDragActive
              ? 'border-[var(--z-accent)] ring-2 ring-[var(--z-accent-soft)]'
              : 'focus-within:border-[var(--z-border-strong)] focus-within:ring-1 focus-within:ring-[var(--z-accent-soft)]'
          }`}
        >
          {isDragActive && (
            <div className="mb-2 rounded-xl border border-dashed border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3 py-2 text-center text-xs font-medium text-[var(--z-text-primary)]">
              Drop file to attach
            </div>
          )}

          {features.voice && voiceError && (
            <div
              role="alert"
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3 py-2 text-xs text-[var(--z-text-primary)] flex flex-wrap items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--z-accent)]" />
                <span className="leading-relaxed break-words">{voiceError}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {isSpeechRecognitionSupported() && voiceState === 'idle' && (
                  <button
                    type="button"
                    onClick={handleStartBrowserDictation}
                    className="inline-flex items-center gap-1 min-h-[28px] px-2.5 py-0.5 rounded-full bg-[var(--z-accent-soft)] border border-[var(--z-border)] hover:border-[var(--z-border-strong)] hover:bg-[var(--glass-bg-hover)] text-[var(--z-text-primary)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Mic className="w-3 h-3 text-[var(--z-accent)]" />
                    <span>Use browser dictation</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setVoiceError(null)}
                  aria-label="Dismiss voice error"
                  className="p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {features.voice && voiceState === 'dictating' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none shrink-0"
                />
                <span className="text-xs font-medium text-[var(--z-text-primary)] shrink-0">
                  Listening
                </span>
                {interimTranscript && (
                  <span
                    aria-label="Live transcript"
                    className="text-xs italic text-[var(--z-text-secondary)] truncate"
                  >
                    {interimTranscript}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 ml-auto shrink-0">
                <button
                  type="button"
                  onClick={handleCancelBrowserDictation}
                  aria-label="Cancel dictation"
                  className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopBrowserDictation}
                  aria-label="Stop dictation"
                  className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-xs font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            </div>
          )}

          {features.voice && voiceState === 'requesting' && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2 rounded-xl border border-[var(--z-border)] bg-[var(--glass-bg)] px-3 py-2 flex items-center justify-between gap-2 text-xs text-[var(--z-text-secondary)]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)] shrink-0" />
                <span className="truncate">Requesting microphone access...</span>
              </span>
              <button
                type="button"
                onClick={handleCancelRecording}
                aria-label="Cancel recording"
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none shrink-0"
                />
                <div aria-hidden="true" className="flex items-center gap-[3px] h-4">
                  <span className="w-[2.5px] h-2 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none" />
                  <span className="w-[2.5px] h-3.5 rounded-full bg-[var(--z-highlight)] animate-pulse motion-reduce:animate-none [animation-delay:120ms]" />
                  <span className="w-[2.5px] h-4 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none [animation-delay:240ms]" />
                  <span className="w-[2.5px] h-2.5 rounded-full bg-[var(--z-highlight)] animate-pulse motion-reduce:animate-none [animation-delay:80ms]" />
                  <span className="w-[2.5px] h-3.5 rounded-full bg-[var(--z-accent)] animate-pulse motion-reduce:animate-none [animation-delay:180ms]" />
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
                  className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopAndTranscribe}
                  aria-label="Stop recording"
                  className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-full bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] text-xs font-semibold shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
              className="mb-2 rounded-xl border border-[var(--z-border-strong)] bg-[var(--glass-bg-strong)] px-3 py-2 flex items-center justify-between gap-2 text-xs text-[var(--z-text-primary)]"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)] shrink-0" />
                <span className="font-medium truncate">Transcribing voice...</span>
              </span>
              <button
                type="button"
                onClick={handleCancelTranscription}
                aria-label="Cancel transcription"
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 rounded-full border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          )}

          {(selectedFileName || (features.voice && detectedVoiceLabel && value.trim().length > 0)) && (
            <div className="px-1.5 pb-2 flex flex-wrap items-center gap-2">
              {selectedFileName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-xs font-medium text-[var(--z-text-primary)]">
                  <Paperclip className="w-3 h-3 text-[var(--z-accent)] shrink-0" />
                  <span className="max-w-[200px] truncate">{selectedFileName}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFileName(null)}
                    aria-label="Remove attached file"
                    className="p-0.5 rounded-full text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}

              {features.voice && detectedVoiceLabel && value.trim().length > 0 && (
                <span
                  role="status"
                  aria-label={`Detected voice language: ${detectedVoiceLabel}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--z-accent-soft)] border border-[var(--z-border)] text-xs font-medium text-[var(--z-text-primary)]"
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
                    className="p-0.5 rounded-full text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
            </div>
          )}

          <div className="flex items-end gap-2 px-0.5">
            <textarea
              id="chat-composer-input"
              name="message"
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              disabled={disabled}
              placeholder="Ask Z anything..."
              aria-label="Message input"
              className="flex-1 min-h-[40px] max-h-[200px] resize-none overflow-y-hidden bg-transparent px-1.5 py-2 text-[15px] leading-relaxed text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] focus:outline-none disabled:opacity-60"
            />

            {features.voice && voiceState === 'idle' && (
              <button
                type="button"
                disabled={isStreaming || disabled}
                onClick={() => void handleStartRecording()}
                aria-label="Start voice recording"
                title="Voice input"
                className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 rounded-xl border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-all duration-150 shrink-0 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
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
                className="inline-flex items-center justify-center min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 motion-reduce:active:scale-100 shadow-[var(--z-shadow-card)] transition-all duration-150 shrink-0 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={triggerSend}
                disabled={!value.trim() || disabled || voiceState !== 'idle'}
                aria-label="Send message"
                title="Send message"
                className={`inline-flex items-center justify-center min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-95 motion-reduce:active:scale-100 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:scale-100 disabled:hover:bg-[var(--z-accent)] shadow-[var(--z-shadow-card)] transition-all duration-200 shrink-0 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
                  value.trim() && !disabled && voiceState === 'idle'
                    ? 'scale-100 hover:-translate-y-px'
                    : 'scale-[0.94]'
                }`}
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 px-0.5 mt-1.5 border-t border-[var(--z-border)]">
            <div className="flex items-center gap-1 flex-wrap min-w-0">
              {features.documents && (
                <>
                  <input
                    id="composer-document-input"
                    name="document_file"
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.txt,.md,.csv,.json"
                    onChange={handleFileChange}
                    className="hidden"
                    aria-label="Attach document file"
                  />
                  <button
                    type="button"
                    disabled={isStreaming || disabled}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="Attach document"
                    title="Attach document"
                    className="inline-flex items-center justify-center gap-1.5 min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-[30px] px-2 sm:px-2.5 py-1 rounded-lg text-xs font-medium text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] transition-all duration-150 disabled:opacity-45 disabled:cursor-not-allowed touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-[var(--z-accent)]" />
                    <span className="hidden sm:inline">Attach</span>
                  </button>
                </>
              )}

              {imageGenerationEnabled && onUploadImage && (
                <>
                  <input
                    id="composer-image-input"
                    name="image_file"
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleImageUploadChange}
                    className="hidden"
                    aria-label="Upload photo file"
                  />
                  <button
                    type="button"
                    disabled={isStreaming || disabled}
                    onClick={() => imageInputRef.current?.click()}
                    aria-label="Upload image to edit"
                    title="Upload PNG, JPG, or WebP image to edit"
                    className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 sm:w-8 sm:h-8 rounded-lg text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] border border-transparent hover:border-[var(--z-border)] hover:bg-[var(--z-surface-hover)] transition-all duration-150 disabled:opacity-45 disabled:cursor-not-allowed touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                  >
                    <Plus className="w-4 h-4 text-[var(--z-accent)]" />
                  </button>
                </>
              )}

              {models && models.length > 0 && onSelectModel && (
                <select
                  id="composer-model-select"
                  name="model"
                  aria-label="Select AI model"
                  value={selectedModel || models[0]}
                  disabled={isStreaming || disabled}
                  onChange={(e) => onSelectModel(e.target.value)}
                  className="min-h-[34px] sm:min-h-[30px] px-2 sm:px-2.5 py-1 rounded-lg border border-transparent hover:border-[var(--z-border)] bg-transparent hover:bg-[var(--z-surface-hover)] focus:bg-[var(--z-surface-hover)] text-[11px] font-mono text-[var(--z-text-secondary)] hover:text-[var(--z-text-primary)] focus:outline-none focus:border-[var(--z-border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] transition-all duration-150 max-w-[210px] sm:max-w-[230px] truncate disabled:opacity-45 cursor-pointer"
                >
                  {models.map((m) => (
                    <option key={m} value={m} className="bg-[var(--z-bg)] text-[var(--z-text-primary)]">
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <span className="hidden lg:inline text-[11px] text-[var(--z-text-muted)] shrink-0 tracking-[0.01em]">
              Enter to send · Shift+Enter for new line
            </span>
          </div>
        </div>
        <p className="relative mt-2 leading-tight text-center text-[10px] sm:text-[11px] text-[var(--z-text-muted)]">
          Z Chatbot may make mistakes. Verify important details.
        </p>
      </div>
    </div>
  );
}
