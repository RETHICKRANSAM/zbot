import { MessageSquare } from 'lucide-react-native';

import { PhasePlaceholder } from '@/components/PhasePlaceholder';

export default function AppWorkspaceStubScreen() {
  return (
    <PhasePlaceholder
      badge="Phase 2+ Stub"
      title="Chat Workspace"
      routePath="mobile/app/(app)/index.tsx"
      description="Placeholder route for the authenticated monochrome conversation workspace."
      plannedItems={[
        'Conversation drawer, search, create, rename & delete flows',
        'Incremental XMLHttpRequest SSE chat streaming & stop control',
        'Web search citations, Gemini Image Studio & ElevenLabs voice controls',
      ]}
      icon={MessageSquare}
    />
  );
}
