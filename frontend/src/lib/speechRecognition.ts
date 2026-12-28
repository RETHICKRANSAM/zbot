import type { VoiceLanguagePreference } from '../types/api';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type WindowWithSpeechRecognition = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

export const VOICE_LANGUAGE_BCP47: Record<VoiceLanguagePreference, string> = {
  auto: 'en-US',
  english: 'en-US',
  tamil: 'ta-IN',
  tanglish: 'ta-IN',
  hindi: 'hi-IN',
  telugu: 'te-IN',
  malayalam: 'ml-IN',
  kannada: 'kn-IN',
  bengali: 'bn-IN',
  marathi: 'mr-IN',
  gujarati: 'gu-IN',
  punjabi: 'pa-IN',
  odia: 'or-IN',
  assamese: 'as-IN',
  urdu: 'ur-IN',
};

export function getSpeechRecognitionLang(
  language?: VoiceLanguagePreference,
  fallback = 'en-US'
): string {
  if (!language || language === 'auto') {
    if (typeof navigator !== 'undefined' && navigator.language && navigator.language.trim()) {
      return navigator.language.trim();
    }
    return fallback;
  }
  return VOICE_LANGUAGE_BCP47[language] || fallback;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as WindowWithSpeechRecognition;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function mapSpeechRecognitionError(code: string): string {
  const normalized = (code || '').trim().toLowerCase();
  switch (normalized) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Please allow microphone access in your browser settings and try again.';
    case 'no-speech':
      return 'No speech was detected. Please try speaking again.';
    case 'audio-capture':
      return 'No microphone was found or it could not be accessed.';
    case 'network':
      return 'Network error during speech recognition. Please check your connection and try again.';
    case 'aborted':
      return 'Speech recognition was stopped.';
    case 'language-not-supported':
      return 'The selected language is not supported by browser speech recognition.';
    default:
      return 'Speech recognition encountered an error. Please try again.';
  }
}

export interface SpeechRecognitionCallbacks {
  language?: VoiceLanguagePreference;
  lang?: string;
  continuous?: boolean;
  interimResults?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onInterim?: (transcript: string) => void;
  onFinal?: (transcript: string) => void;
  onError?: (message: string, code: string) => void;
}

export interface SpeechRecognitionController {
  start: () => boolean;
  stop: () => void;
  abort: () => void;
  cleanup: () => void;
  setLanguage: (language?: VoiceLanguagePreference, explicitLang?: string) => void;
  isListening: () => boolean;
}

export function createSpeechRecognizer(
  options: SpeechRecognitionCallbacks = {}
): SpeechRecognitionController {
  let recognition: BrowserSpeechRecognition | null = null;
  let listening = false;
  let currentLang = options.lang || getSpeechRecognitionLang(options.language);
  const continuous = options.continuous ?? false;
  const interimResults = options.interimResults ?? true;

  const detachHandlers = (instance: BrowserSpeechRecognition) => {
    instance.onstart = null;
    instance.onend = null;
    instance.onerror = null;
    instance.onresult = null;
  };

  const cleanup = () => {
    if (recognition) {
      const instance = recognition;
      recognition = null;
      detachHandlers(instance);
      try {
        instance.abort();
      } catch {
        // ignore abort errors during teardown
      }
    }
    listening = false;
  };

  const start = (): boolean => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      options.onError?.(
        'Speech recognition is not supported in this browser.',
        'not-supported'
      );
      return false;
    }

    if (listening && recognition) {
      return true;
    }

    cleanup();

    try {
      const instance = new Ctor();
      instance.lang = currentLang;
      instance.continuous = continuous;
      instance.interimResults = interimResults;
      instance.maxAlternatives = 1;

      instance.onstart = () => {
        listening = true;
        options.onStart?.();
      };

      instance.onend = () => {
        listening = false;
        if (recognition === instance) {
          detachHandlers(instance);
          recognition = null;
        }
        options.onEnd?.();
      };

      instance.onerror = (event: SpeechRecognitionErrorEventLike) => {
        const code = event?.error || 'unknown';
        const message = mapSpeechRecognitionError(code);
        listening = false;
        options.onError?.(message, code);
      };

      instance.onresult = (event: SpeechRecognitionEventLike) => {
        const results = event?.results;
        if (!results) return;

        let interimTranscript = '';
        let finalTranscript = '';
        const startIndex = typeof event.resultIndex === 'number' ? Math.max(0, event.resultIndex) : 0;

        for (let i = startIndex; i < results.length; i += 1) {
          const result = results[i];
          if (!result) continue;
          const alternative = result[0];
          const text = alternative?.transcript ? alternative.transcript : '';
          if (!text) continue;
          if (result.isFinal) {
            finalTranscript += text;
          } else {
            interimTranscript += text;
          }
        }

        const cleanedInterim = interimTranscript.trim();
        const cleanedFinal = finalTranscript.trim();
        if (cleanedInterim) {
          options.onInterim?.(cleanedInterim);
        }
        if (cleanedFinal) {
          options.onFinal?.(cleanedFinal);
        }
      };

      recognition = instance;
      instance.start();
      return true;
    } catch (err) {
      cleanup();
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to start speech recognition.';
      options.onError?.(message, 'start-failed');
      return false;
    }
  };

  const stop = () => {
    if (!recognition) {
      listening = false;
      return;
    }
    try {
      recognition.stop();
    } catch {
      // ignore if recognition was already stopped
      listening = false;
    }
  };

  const abort = () => {
    if (!recognition) {
      listening = false;
      return;
    }
    try {
      recognition.abort();
    } catch {
      // ignore if recognition was already stopped
    } finally {
      listening = false;
    }
  };

  const setLanguage = (language?: VoiceLanguagePreference, explicitLang?: string) => {
    currentLang = explicitLang || getSpeechRecognitionLang(language);
    if (recognition) {
      recognition.lang = currentLang;
    }
  };

  const isListening = () => listening;

  return {
    start,
    stop,
    abort,
    cleanup,
    setLanguage,
    isListening,
  };
}
