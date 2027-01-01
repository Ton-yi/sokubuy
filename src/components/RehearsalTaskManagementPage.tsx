import { useState } from 'react';
import { createRehearsalSupabaseClient } from '../lib/rehearsal-field-client.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import { useFieldBoothHyphenation } from './useFieldBoothHyphenation.ts';
import TaskManagementPage from './TaskManagementPage.tsx';

export default function RehearsalTaskManagementPage({ onBack }: { onBack: () => void }) {
  const { t } = useTasksMessages();
  const [sandbox] = useState(() => createRehearsalSupabaseClient({ reset: false }));
  // Task management already reads field_snapshot through loadFieldOperations.
  const mapBoothHyphenated = useFieldBoothHyphenation(sandbox.teamId, sandbox.eventId);
  return (
    <main style={{ padding: '16px clamp(12px, 2.4vw, 28px) 32px', minHeight: '100dvh', backgroundColor: 'var(--ui-surface-base)' }}>
      <TaskManagementPage
        client={sandbox.client}
        mapBoothHyphenated={mapBoothHyphenated}
        teamId={sandbox.teamId}
        teamName={t('tmRehTeamName')}
        eventId={sandbox.eventId}
        userId={sandbox.userId}
        eventName={t('tmRehEventName')}
        onBack={onBack}
      />
    </main>
  );
}
