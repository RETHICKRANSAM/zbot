import { LogIn } from 'lucide-react-native';

import { PhasePlaceholder } from '@/components/PhasePlaceholder';

export default function AuthStubScreen() {
  return (
    <PhasePlaceholder
      badge="Phase 2 Stub"
      title="Authentication"
      routePath="mobile/app/(auth)/index.tsx"
      description="Placeholder route for native Supabase PKCE authentication and session restoration."
      plannedItems={[
        'Email & password sign-in / sign-up with Supabase Auth',
        'Google OAuth flow via expo-web-browser and zchatbot://auth/callback',
        'Chunked expo-secure-store token persistence via useAuthSession()',
      ]}
      icon={LogIn}
    />
  );
}
