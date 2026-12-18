import { Settings } from 'lucide-react-native';

import { PhasePlaceholder } from '@/components/PhasePlaceholder';

export default function SettingsStubScreen() {
  return (
    <PhasePlaceholder
      badge="Phase 2+ Stub"
      title="Settings"
      routePath="mobile/app/settings.tsx"
      description="Placeholder route for synced FastAPI /api/settings profile and model preferences."
      plannedItems={[
        'Display name, provider, model, temperature & max_tokens controls',
        'System prompt editor and web search toggle persisted via PATCH /api/settings',
        'Account session inspection and sign-out action',
      ]}
      icon={Settings}
    />
  );
}
