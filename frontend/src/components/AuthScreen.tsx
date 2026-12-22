import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2, Mail, Moon, Sun } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { ThemeMode } from '../types/api';
import { BrandMark } from './BrandMark';

interface AuthScreenProps {
  theme: ThemeMode;
  isDark: boolean;
  onToggleTheme: () => void;
  sessionNotice?: string | null;
}

function GoogleLogo() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

function getAuthRedirectUrl(): string {
  const pathname = window.location.pathname || '/';
  const baseUrl = import.meta.env.BASE_URL || '/';

  if (baseUrl !== '/') {
    const withLeading = baseUrl.startsWith('/') ? baseUrl : `/${baseUrl}`;
    const normalizedBase = withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
    const basePrefix = normalizedBase.slice(0, -1);
    if (pathname === basePrefix || pathname.startsWith(normalizedBase)) {
      return `${window.location.origin}${normalizedBase}`;
    }
  }

  if (pathname === '/zbot' || pathname.startsWith('/zbot/')) {
    return `${window.location.origin}/zbot/`;
  }

  return window.location.origin;
}

function mapAuthCallbackError(errorCode: string | null, errorDesc: string | null): {
  message: string;
  needsConfirm: boolean;
} {
  const normalizedCode = (errorCode || '').toLowerCase();
  const normalizedDesc = (errorDesc || '').toLowerCase();

  if (normalizedCode === 'otp_expired') {
    return {
      message:
        'That confirmation link is invalid or expired (a newer email may have replaced it). Enter your email below and click "Resend confirmation email", or open the newest email in the thread.',
      needsConfirm: true,
    };
  }

  if (
    normalizedCode === 'access_denied' ||
    normalizedDesc.includes('access_denied') ||
    normalizedDesc.includes('cancelled') ||
    normalizedDesc.includes('denied')
  ) {
    return {
      message: 'Google sign-in was cancelled. You can try again whenever you are ready.',
      needsConfirm: false,
    };
  }

  if (normalizedDesc.includes('redirect') || normalizedCode.includes('redirect')) {
    return {
      message:
        'Invalid redirect URL configuration. Verify this app URL is authorized in Supabase Redirect URLs.',
      needsConfirm: false,
    };
  }

  if (errorDesc) {
    return { message: errorDesc, needsConfirm: false };
  }

  return {
    message: 'Google authentication failed. Please try again.',
    needsConfirm: false,
  };
}

function formatOAuthStartError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('provider is not enabled') || lower.includes('unsupported provider')) {
    return 'Google sign-in is not enabled yet in Supabase. Enable the Google provider in Supabase Authentication settings.';
  }
  if (lower.includes('redirect')) {
    return 'Invalid OAuth redirect URL. Please authorize this application URL in Supabase Redirect URLs.';
  }
  if (lower.includes('fetch') || lower.includes('network')) {
    return 'Network error while connecting to Google sign-in. Please check your connection and try again.';
  }
  return message;
}

export function AuthScreen({ isDark, onToggleTheme, sessionNotice }: AuthScreenProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(sessionNotice || null);
  const oauthInFlightRef = useRef(false);

  useEffect(() => {
    if (sessionNotice) {
      setNotice(sessionNotice);
    }
  }, [sessionNotice]);

  useEffect(() => {
    const hashParams = window.location.hash
      ? new URLSearchParams(window.location.hash.replace(/^#/, ''))
      : null;
    const searchParams = window.location.search
      ? new URLSearchParams(window.location.search)
      : null;

    const hasHashError = Boolean(hashParams && (hashParams.get('error') || hashParams.get('error_code') || hashParams.get('error_description')));
    const hasSearchError = Boolean(searchParams && (searchParams.get('error') || searchParams.get('error_code') || searchParams.get('error_description')));

    if (!hasHashError && !hasSearchError) return;

    const params = hasSearchError ? searchParams! : hashParams!;
    const mapped = mapAuthCallbackError(
      params.get('error_code') || params.get('error'),
      params.get('error_description')
    );

    setError(mapped.message);
    setNeedsConfirmation(mapped.needsConfirm);

    // Strip OAuth/auth error parameters cleanly from the browser address bar.
    const cleanUrl = new URL(window.location.href);
    cleanUrl.hash = '';
    cleanUrl.searchParams.delete('error');
    cleanUrl.searchParams.delete('error_code');
    cleanUrl.searchParams.delete('error_description');
    window.history.replaceState(null, '', `${cleanUrl.pathname}${cleanUrl.search}`);
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading || oauthLoading || oauthInFlightRef.current) return;

    setError(null);
    setNotice(null);
    setNeedsConfirmation(false);

    if (!supabase) {
      setError('Supabase Auth is not configured in environment variables.');
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Please enter both your email address and password.');
      return;
    }
    if (mode === 'signup' && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'signin') {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (signInErr) {
          if (signInErr.message.toLowerCase().includes('email not confirmed')) {
            setNeedsConfirmation(true);
            setError(
              'Email not confirmed. Click the confirmation link sent to your inbox, or resend it below.'
            );
          } else {
            setError(signInErr.message);
          }
        }
      } else {
        const { data, error: signUpErr } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            emailRedirectTo: getAuthRedirectUrl(),
          },
        });
        if (signUpErr) {
          setError(signUpErr.message);
        } else if (!data.session) {
          setNeedsConfirmation(true);
          setNotice(
            'Account created! Please check your email inbox to confirm your address before signing in.'
          );
          setMode('signin');
        }
      }
    } catch {
      setError('Authentication failed due to a network error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (loading || oauthLoading || oauthInFlightRef.current) return;

    setError(null);
    setNotice(null);
    setNeedsConfirmation(false);

    if (!supabase) {
      setError('Supabase Auth is not configured in environment variables.');
      return;
    }

    oauthInFlightRef.current = true;
    setOauthLoading(true);
    try {
      const { error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: getAuthRedirectUrl(),
          queryParams: {
            prompt: 'select_account',
          },
        },
      });

      if (oauthErr) {
        setError(formatOAuthStartError(oauthErr.message));
        oauthInFlightRef.current = false;
        setOauthLoading(false);
      }
    } catch {
      setError('Network error while starting Google sign-in. Please check your connection and try again.');
      oauthInFlightRef.current = false;
      setOauthLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!supabase || !email.trim()) return;
    setResending(true);
    setError(null);
    try {
      const { error: resendErr } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: {
          emailRedirectTo: getAuthRedirectUrl(),
        },
      });
      if (resendErr) {
        setError(resendErr.message);
      } else {
        setNotice(`Confirmation email resent to ${email.trim()}. Check your inbox (and spam folder).`);
      }
    } catch {
      setError('Could not resend confirmation email. Please try again.');
    } finally {
      setResending(false);
    }
  };

  const anyBusy = loading || oauthLoading;

  return (
      <div className="relative min-h-dvh flex flex-col justify-center items-center pt-[max(2.5rem,calc(env(safe-area-inset-top)+1.5rem))] pb-[max(2.5rem,calc(env(safe-area-inset-bottom)+1.5rem))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] z-obsidian-backdrop text-[var(--z-text-primary)] overflow-x-hidden overflow-y-auto">
        <div aria-hidden="true" className="z-light-glass-orbs" />
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-ambient-grid opacity-65 dark:opacity-75" />
      <div className="fixed top-[max(1rem,env(safe-area-inset-top))] right-[max(1rem,env(safe-area-inset-right))] z-10">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="p-2.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border,var(--z-border))] bg-[var(--glass-bg-strong,var(--z-surface))] dark:bg-[var(--glass-bg,var(--z-surface))] hover:border-[var(--z-accent)]/40 dark:hover:border-[var(--glass-highlight,var(--z-border-strong))] hover:bg-[var(--glass-bg-hover,var(--z-surface-hover))] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)] text-[var(--z-accent)] transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      <div className="z-glass-elevated relative w-full max-w-[420px] rounded-3xl p-6 sm:p-8 z-fade-up motion-reduce:animate-none">
        <div className="flex flex-col items-center text-center gap-3 mb-6">
          <BrandMark size="md" glow />
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--z-text-primary)]">
              Z Chatbot
            </h1>
            <p className="text-xs sm:text-sm text-[var(--z-text-secondary)]">
              Private, web-grounded AI workspace
            </p>
          </div>
        </div>

        {!isSupabaseConfigured && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] p-3.5 text-sm text-[var(--z-text-primary)] flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-highlight)]" />
            <div>
              <p className="font-medium">Configuration needed</p>
              <p className="text-xs mt-0.5 text-[var(--z-text-secondary)]">
                Set <code className="font-mono">VITE_SUPABASE_URL</code> and{' '}
                <code className="font-mono">VITE_SUPABASE_ANON_KEY</code> in{' '}
                <code className="font-mono">.env</code> and restart the frontend.
              </p>
            </div>
          </div>
        )}

        <div
          role="tablist"
          aria-label="Authentication mode"
          className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg,var(--z-input-bg))] border border-[var(--z-border)] dark:border-[var(--glass-border,var(--z-border))] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)] mb-6"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            disabled={anyBusy}
            onClick={() => {
              setMode('signin');
              setError(null);
              setNeedsConfirmation(false);
            }}
            className={`py-2 text-sm font-medium rounded-xl transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
              mode === 'signin'
                ? 'bg-[var(--glass-bg-strong,var(--z-surface-elevated))] dark:bg-[var(--glass-bg-hover,var(--z-surface-hover))] text-[var(--z-text-primary)] border border-[var(--z-border-strong)] dark:border-[var(--glass-highlight,var(--z-border-strong))] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)]'
                : 'border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            disabled={anyBusy}
            onClick={() => {
              setMode('signup');
              setError(null);
              setNeedsConfirmation(false);
            }}
            className={`py-2 text-sm font-medium rounded-xl transition-all motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] ${
              mode === 'signup'
                ? 'bg-[var(--glass-bg-strong,var(--z-surface-elevated))] dark:bg-[var(--glass-bg-hover,var(--z-surface-hover))] text-[var(--z-text-primary)] border border-[var(--z-border-strong)] dark:border-[var(--glass-highlight,var(--z-border-strong))] shadow-[inset_0_1px_0_var(--z-glass-specular-soft)]'
                : 'border border-transparent text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)]'
            }`}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium uppercase tracking-wider mb-1.5 text-[var(--z-text-secondary)]">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              disabled={anyBusy}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border,var(--z-border))] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg,var(--z-input-bg))] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] hover:border-[var(--z-accent)]/40 dark:hover:border-[var(--glass-highlight,var(--z-border-strong))] focus:outline-none focus:bg-[var(--z-surface-solid,var(--z-input-bg))] dark:focus:bg-[var(--glass-bg-hover,var(--z-input-bg))] focus:border-[var(--z-accent)] dark:focus:border-[var(--glass-highlight,var(--z-border-strong))] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-60 transition-colors motion-reduce:transition-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium uppercase tracking-wider mb-1.5 text-[var(--z-text-secondary)]">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                required
                minLength={6}
                disabled={anyBusy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-[var(--z-border-strong)] dark:border-[var(--glass-border,var(--z-border))] bg-[var(--input-bg,var(--z-input-bg))] dark:bg-[var(--glass-bg,var(--z-input-bg))] text-sm text-[var(--z-text-primary)] placeholder:text-[var(--z-text-muted)] hover:border-[var(--z-accent)]/40 dark:hover:border-[var(--glass-highlight,var(--z-border-strong))] focus:outline-none focus:bg-[var(--z-surface-solid,var(--z-input-bg))] dark:focus:bg-[var(--glass-bg-hover,var(--z-input-bg))] focus:border-[var(--z-accent)] dark:focus:border-[var(--glass-highlight,var(--z-border-strong))] focus-visible:ring-2 focus-visible:ring-[var(--z-accent)] disabled:opacity-60 transition-colors motion-reduce:transition-none"
              />
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-[var(--z-text-muted)] hover:text-[var(--z-text-primary)] hover:bg-[var(--z-surface-hover)] disabled:opacity-50 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-highlight-soft)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-highlight)]" />
                <span>{error}</span>
              </div>
              {needsConfirmation && (
                <button
                  type="button"
                  disabled={resending || !email.trim()}
                  onClick={() => void handleResendConfirmation()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--glass-bg-strong,var(--z-surface-elevated))] border border-[var(--z-border-strong)] text-xs font-medium hover:bg-[var(--glass-bg-hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
                >
                  {resending ? <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none text-[var(--z-accent)]" /> : <Mail className="w-3.5 h-3.5 text-[var(--z-accent)]" />}
                  <span>Resend confirmation email</span>
                </button>
              )}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="rounded-xl border border-[var(--z-border-strong)] bg-[var(--z-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--z-text-primary)] flex items-start gap-2"
            >
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-[var(--z-accent)]" />
              <span>{notice}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={anyBusy || !isSupabaseConfigured}
            className="w-full py-2.5 px-4 rounded-xl bg-[var(--z-accent)] text-[var(--z-accent-contrast)] hover:bg-[var(--z-accent-hover)] active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed font-semibold text-sm shadow-[inset_0_1px_0_var(--z-glass-specular-soft)] transition-all duration-150 motion-reduce:transition-none motion-reduce:active:scale-100 flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" />}
            {mode === 'signin' ? 'Sign In' : 'Create Account'}
          </button>
        </form>

        {/* Google OAuth Divider & Button */}
        <div className="my-5 flex items-center gap-3">
          <div className="h-px flex-1 bg-[var(--z-border)] dark:bg-[var(--glass-border,var(--z-border))]" />
          <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--z-text-muted)]">
            or
          </span>
          <div className="h-px flex-1 bg-[var(--z-border)] dark:bg-[var(--glass-border,var(--z-border))]" />
        </div>

        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          disabled={anyBusy || !isSupabaseConfigured}
          className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-[var(--bg-secondary,#F1F3F6)] active:scale-[0.99] text-slate-900 border border-[var(--z-border-strong)] shadow-xs disabled:opacity-50 disabled:cursor-not-allowed font-medium text-sm transition-all duration-150 motion-reduce:transition-none motion-reduce:active:scale-100 flex items-center justify-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--z-accent)]"
        >
          {oauthLoading ? (
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none text-[#20232B]" />
          ) : (
            <GoogleLogo />
          )}
          <span>{oauthLoading ? 'Redirecting to Google...' : 'Continue with Google'}</span>
        </button>
      </div>
    </div>
  );
}
