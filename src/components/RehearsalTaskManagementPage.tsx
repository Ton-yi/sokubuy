import { useState } from 'react';
import { createRehearsalSupabaseClient } from '../lib/rehearsal-field-client.ts';
import TaskManagementPage from './TaskManagementPage.tsx';

export default function RehearsalTaskManagementPage({ onBack }: { onBack: () => void }) {
  const [sandbox] = useState(() => createRehearsalSupabaseClient({ reset: false }));
  return (
    <main style={{ padding: '16px clamp(12px, 2.4vw, 28px) 32px', minHeight: '100dvh', backgroundColor: 'var(--ui-surface-base)' }}>
      <TaskManagementPage
        client={sandbox.client}
        teamId={sandbox.teamId}
        teamName="ソクバイ演练团"
        eventId={sandbox.eventId}
        userId={sandbox.userId}
        eventName="Comiket 本机演练 · 即売会オーダーメイド"
        onBack={onBack}
      />
    </main>
  );
}
