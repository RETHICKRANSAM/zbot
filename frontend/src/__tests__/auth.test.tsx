import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSignInWithOAuth = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockSignUp = vi.fn();

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      signInWithOAuth: (...args: unknown[]) => mockSignInWithOAuth(...args),
      signInWithPassword: (...args: unknown[]) => mockSignInWithPassword(...args),
      signUp: (...args: unknown[]) => mockSignUp(...args),
      resend: vi.fn(),
    },
  },
}));

import { AuthScreen } from '../components/AuthScreen';
import { Sidebar } from '../components/Sidebar';

describe('AuthScreen Google OAuth & Email Auth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('renders Sign In, Continue with Google, and Create Account while preserving email auth', async () => {
    mockSignInWithOAuth.mockResolvedValue({ data: { provider: 'google', url: 'https://accounts.google.com' }, error: null });

    render(<AuthScreen theme="light" isDark={false} onToggleTheme={() => {}} />);

    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Create Account' })).toBeInTheDocument();

    const googleBtn = screen.getByRole('button', { name: /continue with google/i });
    expect(googleBtn).toBeInTheDocument();
    expect(googleBtn.className).toContain('bg-white');
    expect(googleBtn.className).toContain('text-slate-900');

    // Click Continue with Google twice quickly — duplicate request prevented
    fireEvent.click(googleBtn);
    fireEvent.click(googleBtn);

    await waitFor(() => {
      expect(mockSignInWithOAuth).toHaveBeenCalledTimes(1);
    });
    expect(mockSignInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
        queryParams: {
          prompt: 'select_account',
        },
      },
    });
  });

  it('handles user cancelling Google login from OAuth callback query params', () => {
    window.history.replaceState(
      null,
      '',
      '/?error=access_denied&error_description=User+denied+access'
    );

    render(<AuthScreen theme="light" isDark={false} onToggleTheme={() => {}} />);

    expect(
      screen.getByText(/google sign-in was cancelled/i)
    ).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('handles OAuth start errors and displays expired session notices', async () => {
    mockSignInWithOAuth.mockResolvedValue({
      data: { provider: 'google', url: null },
      error: { message: 'Unsupported provider: provider is not enabled' },
    });

    render(
      <AuthScreen
        theme="dark"
        isDark={true}
        onToggleTheme={() => {}}
        sessionNotice="Your session has expired. Please sign in again."
      />
    );

    expect(
      screen.getByText('Your session has expired. Please sign in again.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /continue with google/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/google sign-in is not enabled yet in supabase/i)
      ).toBeInTheDocument();
    });
  });

  it('renders user Google profile picture and full name in Sidebar', () => {
    render(
      <Sidebar
        isOpen={false}
        desktopOpen={true}
        onCloseMobile={() => {}}
        conversations={[]}
        activeConversationId={null}
        loading={false}
        error={null}
        searchQuery=""
        onSearchChange={() => {}}
        onRetryLoad={() => {}}
        onNewChat={() => {}}
        onSelectConversation={() => {}}
        onRenameConversation={async () => {}}
        onDeleteConversation={async () => {}}
        userEmail="alice@gmail.com"
        displayName="Alice Cooper"
        avatarUrl="https://lh3.googleusercontent.com/a/avatar123"
        isDark={false}
        onToggleTheme={() => {}}
        onOpenSettings={() => {}}
        onSignOut={() => {}}
      />
    );

    expect(screen.getByText('Alice Cooper')).toBeInTheDocument();
    expect(screen.getByText('alice@gmail.com')).toBeInTheDocument();
    const img = screen.getByRole('img', { name: 'Alice Cooper' });
    expect(img).toHaveAttribute('src', 'https://lh3.googleusercontent.com/a/avatar123');
  });
});
