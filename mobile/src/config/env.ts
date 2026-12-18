import Constants from 'expo-constants';
import { Platform } from 'react-native';

export interface AppEnv {
  readonly apiBaseUrl: string;
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly appScheme: string;
  readonly isSupabaseConfigured: boolean;
  readonly hasCustomApiUrl: boolean;
}

const DEFAULT_ANDROID_API_BASE_URL = 'http://10.0.2.2:8000';
const DEFAULT_LOCAL_API_BASE_URL = 'http://localhost:8000';
const DEFAULT_APP_SCHEME = 'zchatbot';

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function isValidHttpUrl(value: string): boolean {
  return /^https?:\/\/[^/\s]+/i.test(value);
}

function readExpoConfigScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  if (typeof scheme === 'string' && scheme.trim().length > 0) {
    return scheme.trim();
  }
  if (Array.isArray(scheme) && typeof scheme[0] === 'string' && scheme[0].trim().length > 0) {
    return scheme[0].trim();
  }
  return DEFAULT_APP_SCHEME;
}

// Static property reads are required so Metro/Expo inlines EXPO_PUBLIC_* variables at bundle time.
const rawApiBaseUrl = trimTrailingSlashes(process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ?? '');
const rawSupabaseUrl = trimTrailingSlashes(process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '');
const rawSupabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
const rawAppScheme = process.env.EXPO_PUBLIC_APP_SCHEME?.trim() ?? '';

const hasCustomApiUrl = rawApiBaseUrl.length > 0;
const fallbackApiBaseUrl =
  Platform.OS === 'ios' || Platform.OS === 'web'
    ? DEFAULT_LOCAL_API_BASE_URL
    : DEFAULT_ANDROID_API_BASE_URL;

export const env: AppEnv = {
  apiBaseUrl: hasCustomApiUrl ? rawApiBaseUrl : fallbackApiBaseUrl,
  supabaseUrl: rawSupabaseUrl,
  supabaseAnonKey: rawSupabaseAnonKey,
  appScheme: rawAppScheme || readExpoConfigScheme(),
  isSupabaseConfigured: isValidHttpUrl(rawSupabaseUrl) && rawSupabaseAnonKey.length > 0,
  hasCustomApiUrl,
};
