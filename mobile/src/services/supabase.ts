import 'react-native-url-polyfill/auto';

import {
  createClient,
  type SupabaseClient,
  type SupportedStorage,
} from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { env } from '@/config/env';

const MAX_CHUNK_SIZE = 1800;
const CHUNK_META_SUFFIX = '.__chunks';
const CHUNK_PART_PREFIX = '.__chunk_';

const webMemoryFallback = new Map<string, string>();
const keyOperationQueue = new Map<string, Promise<unknown>>();

function enqueueKeyOperation<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = keyOperationQueue.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tracked = next.finally(() => {
    if (keyOperationQueue.get(key) === tracked) {
      keyOperationQueue.delete(key);
    }
  });
  keyOperationQueue.set(key, tracked);
  return next;
}

function sanitizeSecureKey(key: string): string {
  const cleaned = key.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned : 'supabase_storage_key';
}

function getChunkMetaKey(safeKey: string): string {
  return `${safeKey}${CHUNK_META_SUFFIX}`;
}

function getChunkPartKey(safeKey: string, index: number): string {
  return `${safeKey}${CHUNK_PART_PREFIX}${index}`;
}

function utf8ByteLength(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

/**
 * Splits a string into chunks that stay within both the character cap (<= 1800)
 * and the UTF-8 byte cap (<= 1800 bytes) so Android SecureStore's 2048-byte limit
 * is never exceeded even when user metadata contains multi-byte Unicode characters.
 */
export function splitIntoSecureChunks(
  value: string,
  maxLimit = MAX_CHUNK_SIZE
): string[] {
  if (value.length === 0) {
    return [''];
  }

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    const charBytes = utf8ByteLength(codePoint);

    if (
      current.length > 0 &&
      (currentBytes + charBytes > maxLimit || current.length + char.length > maxLimit)
    ) {
      chunks.push(current);
      current = char;
      currentBytes = charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

function parseChunkCount(raw: string | null): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

async function readWebStorage(key: string): Promise<string | null> {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage.getItem(key);
  }
  return webMemoryFallback.get(key) ?? null;
}

async function writeWebStorage(key: string, value: string): Promise<void> {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(key, value);
    return;
  }
  webMemoryFallback.set(key, value);
}

async function removeWebStorage(key: string): Promise<void> {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(key);
    return;
  }
  webMemoryFallback.delete(key);
}

export const chunkedSecureStorage: SupportedStorage = {
  getItem(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      return readWebStorage(key);
    }

    const safeKey = sanitizeSecureKey(key);
    return enqueueKeyOperation(safeKey, async () => {
      const metaRaw = await SecureStore.getItemAsync(getChunkMetaKey(safeKey));
      const chunkCount = parseChunkCount(metaRaw);

      if (chunkCount > 0) {
        const parts = await Promise.all(
          Array.from({ length: chunkCount }, (_, index) =>
            SecureStore.getItemAsync(getChunkPartKey(safeKey, index))
          )
        );

        if (parts.some((part) => part === null)) {
          return null;
        }
        return parts.join('');
      }

      return SecureStore.getItemAsync(safeKey);
    });
  },

  setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') {
      return writeWebStorage(key, value);
    }

    const safeKey = sanitizeSecureKey(key);
    return enqueueKeyOperation(safeKey, async () => {
      const metaKey = getChunkMetaKey(safeKey);
      const previousCount = parseChunkCount(await SecureStore.getItemAsync(metaKey));
      const chunks = splitIntoSecureChunks(value, MAX_CHUNK_SIZE);

      await Promise.all(
        chunks.map((chunk, index) =>
          SecureStore.setItemAsync(getChunkPartKey(safeKey, index), chunk)
        )
      );

      await SecureStore.setItemAsync(metaKey, String(chunks.length));

      const staleDeletes: Promise<void>[] = [
        SecureStore.deleteItemAsync(safeKey).catch(() => undefined),
      ];
      for (let index = chunks.length; index < previousCount; index += 1) {
        staleDeletes.push(
          SecureStore.deleteItemAsync(getChunkPartKey(safeKey, index)).catch(
            () => undefined
          )
        );
      }
      await Promise.all(staleDeletes);
    });
  },

  removeItem(key: string): Promise<void> {
    if (Platform.OS === 'web') {
      return removeWebStorage(key);
    }

    const safeKey = sanitizeSecureKey(key);
    return enqueueKeyOperation(safeKey, async () => {
      const metaKey = getChunkMetaKey(safeKey);
      const previousCount = parseChunkCount(await SecureStore.getItemAsync(metaKey));

      const deletions: Promise<void>[] = [
        SecureStore.deleteItemAsync(metaKey).catch(() => undefined),
        SecureStore.deleteItemAsync(safeKey).catch(() => undefined),
      ];

      for (let index = 0; index < previousCount; index += 1) {
        deletions.push(
          SecureStore.deleteItemAsync(getChunkPartKey(safeKey, index)).catch(
            () => undefined
          )
        );
      }

      await Promise.all(deletions);
    });
  },
};

export function getAuthRedirectUri(): string {
  return Linking.createURL('auth/callback', { scheme: env.appScheme });
}

export const supabase: SupabaseClient | null = env.isSupabaseConfigured
  ? createClient(env.supabaseUrl, env.supabaseAnonKey, {
      auth: {
        storage: chunkedSecureStorage,
        flowType: 'pkce',
        detectSessionInUrl: false,
        persistSession: true,
        autoRefreshToken: true,
      },
    })
  : null;
