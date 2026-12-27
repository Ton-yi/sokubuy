import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import {
  clearAiBulkHandoff,
  consumeAiBulkHandoff,
  matchesBulkHandoffScope,
  peekAiBulkHandoff,
  subscribeAiBulkHandoff,
  type AiBulkHandoffPayload,
} from '../../lib/ai-bulk-handoff.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import RouteErrorBoundary from '../RouteErrorBoundary.tsx';

const TaskBulkAiModal = lazy(() => import('./TaskBulkAiModal.tsx'));

export function useTaskBulkAiHost({
  scope,
  eventName,
  days,
  defaultDay,
  priorityMode,
  existingTasks,
  authorized,
  canAdd,
  scene,
  onCommittedNotice,
}: {
  scope: TaskManagementScope;
  eventName?: string;
  days?: readonly string[];
  defaultDay?: string | null;
  priorityMode?: EventPriorityMode;
  existingTasks: readonly ManagedTask[];
  authorized: boolean;
  canAdd: boolean;
  scene: 'crisp' | 'expressive';
  onCommittedNotice: (text: string) => void;
}) {
  const { t } = useTasksMessages();
  const [modalState, setModalState] = useState<{ open: boolean; handoff: AiBulkHandoffPayload | null }>({
    open: false,
    handoff: null,
  });
  // Only losing access closes an open modal. canAdd also drops when a refresh fails, and unmounting then
  // would discard unsaved drafts and images without the modal's own close confirmation.
  useEffect(() => {
    if (!authorized && modalState.open) setModalState({ open: false, handoff: null });
  }, [authorized, modalState.open]);

  // A handoff staged before this page was ready is picked up by the peek; one staged while it is open
  // arrives through the subscription. Until then the payload stays pending, so nothing is lost.
  useEffect(() => {
    if (!(authorized && canAdd && scope.teamId && scope.eventId)) return undefined;
    const acceptHandoff = (payload: AiBulkHandoffPayload) => {
      if (payload.userId && payload.userId !== scope.userId) { clearAiBulkHandoff(); return; }
      if (!matchesBulkHandoffScope(payload, { userId: scope.userId, teamId: scope.teamId, eventId: scope.eventId })) return;
      const consumed = consumeAiBulkHandoff(payload.id);
      if (consumed) setModalState({ open: true, handoff: consumed });
    };
    const pending = peekAiBulkHandoff();
    if (pending) acceptHandoff(pending);
    return subscribeAiBulkHandoff(acceptHandoff);
  }, [authorized, canAdd, scope.userId, scope.teamId, scope.eventId]);

  const openBulkAi = useCallback(() => {
    if (!authorized || !canAdd) return;
    setModalState({ open: true, handoff: null });
  }, [authorized, canAdd]);

  const modal = authorized && modalState.open ? (
    <RouteErrorBoundary variant="panel" resetKey={`bulk-ai-${scope.teamId}-${scope.eventId}`}>
      <Suspense fallback={null}>
        <TaskBulkAiModal
          open={modalState.open}
          onOpenChange={open => { if (!open) setModalState({ open: false, handoff: null }); }}
          scope={scope}
          eventName={eventName}
          days={days}
          defaultDay={defaultDay}
          priorityMode={priorityMode}
          existingTasks={existingTasks}
          initialHandoff={modalState.handoff}
          scene={scene}
          onCommitted={({ savedDraftCount, savedTaskCount, failedCount }) => {
            if (savedDraftCount > 0) {
              onCommittedNotice(failedCount > 0
                ? t('tbaHostCommitPartialNotice', { booths: savedDraftCount, tasks: savedTaskCount, failed: failedCount })
                : t('tbaHostCommitNotice', { booths: savedDraftCount, tasks: savedTaskCount }));
            }
          }}
        />
      </Suspense>
    </RouteErrorBoundary>
  ) : null;

  return { openBulkAi, modal };
}
