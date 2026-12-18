import { useCallback, useEffect, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { env } from '@/config/env';
import { supabase } from '@/services/supabase';

export interface AuthSessionState {
  session: Session | null;
  user: User | null;
  accessToken: string | null;
  isLoading: boolean;
  isConfigured: boolean;
  error: string | null;
  refreshSession: () => Promise<Session | null>;
  signOut: () => Promise<void>;
}

export function useAuthSession(): AuthSessionState {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(supabase));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) {
      setSession(null);
      setIsLoading(false);
      setError(null);
      return;
    }

    let isMounted = true;
    const client = supabase;

    client.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!isMounted) return;
        if (sessionError) {
          setError(sessionError.message);
        } else {
          setError(null);
        }
        setSession(data.session ?? null);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setError(err instanceof Error ? err.message : 'Failed to load auth session.');
        setSession(null);
        setIsLoading(false);
      });

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!isMounted) return;
      setSession(nextSession ?? null);
      setIsLoading(false);
      setError(null);
    });

    let appStateSub: { remove: () => void } | null = null;
    if (Platform.OS !== 'web') {
      const handleAppStateChange = (state: AppStateStatus) => {
        if (state === 'active') {
          client.auth.startAutoRefresh();
        } else {
          client.auth.stopAutoRefresh();
        }
      };

      if (AppState.currentState === 'active') {
        client.auth.startAutoRefresh();
      }
      appStateSub = AppState.addEventListener('change', handleAppStateChange);
    }

    return () => {
      isMounted = false;
      subscription.unsubscribe();
      appStateSub?.remove();
      if (Platform.OS !== 'web') {
        client.auth.stopAutoRefresh();
      }
    };
  }, []);

  const refreshSession = useCallback(async (): Promise<Session | null> => {
    if (!supabase) {
      return null;
    }
    const { data, error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError) {
      setError(refreshError.message);
      return null;
    }
    setError(null);
    setSession(data.session ?? null);
    return data.session ?? null;
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    if (!supabase) {
      return;
    }
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) {
      setError(signOutError.message);
      throw signOutError;
    }
    setError(null);
    setSession(null);
  }, []);

  return {
    session,
    user: session?.user ?? null,
    accessToken: session?.access_token ?? null,
    isLoading,
    isConfigured: env.isSupabaseConfigured && Boolean(supabase),
    error,
    refreshSession,
    signOut,
  };
}
