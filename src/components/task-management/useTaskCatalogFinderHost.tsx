import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import {
  BoothManagementConflictError,
  createBoothManagementWriter,
  type BoothManagementDraft,
} from '../../lib/booth-management.ts';
import { collectMissingCatalogBooths } from '../../lib/booth-catalog-finder.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { Button } from '../../ui/index.ts';
import RouteErrorBoundary from '../RouteErrorBoundary.tsx';

const BatchCatalogFinderModal = lazy(() => import('./BatchCatalogFinderModal.tsx'));

export function useTaskCatalogFinderHost({
  scope,
  eventName,
  eventSearchKeywords,
  onEventSearchKeywordsSaved,
  tasks,
  lockedDays,
  revision,
  writable,
  authorized,
  scene,
  onRefreshTasks,
  onBatchSavedNotice,
}: {
  scope: TaskManagementScope;
  eventName?: string;
  eventSearchKeywords?: string | null;
  onEventSearchKeywordsSaved?: (next: string | null) => void;
  tasks: readonly ManagedTask[];
  lockedDays?: readonly (string | null)[];
  revision?: string;
  writable: boolean;
  authorized: boolean;
  scene: 'crisp' | 'expressive';
  onRefreshTasks: () => Promise<void> | void;
  onBatchSavedNotice: (text: string) => void;
}) {
  const { t } = useTasksMessages();
  const [modalState, setModalState] = useState<{ open: boolean; initialBoothId: string | null }>({
    open: false,
    initialBoothId: null,
  });
  const [showPostImportCta, setShowPostImportCta] = useState(false);
  useEffect(() => {
    if (!writable && modalState.open) setModalState({ open: false, initialBoothId: null });
  }, [writable, modalState.open]);

  const missingBooths = useMemo(
    () => collectMissingCatalogBooths(tasks, { lockedDays }),
    [tasks, lockedDays],
  );
  const missingBoothIds = useMemo(
    () => new Set(missingBooths.map(b => b.boothId)),
    [missingBooths],
  );
  const writer = useMemo(
    () => createBoothManagementWriter({
      client: scope.client,
      teamId: scope.teamId,
      eventId: scope.eventId,
      userId: scope.userId,
    }),
    [scope.client, scope.teamId, scope.eventId, scope.userId],
  );
  const saveBooth = useCallback(async (
    draft: BoothManagementDraft,
    physicalBoothId: string,
    signal: AbortSignal,
  ): Promise<string> => {
    try {
      return await writer(draft, physicalBoothId, signal);
    } catch (cause) {
      if (cause instanceof BoothManagementConflictError) {
        void Promise.resolve(onRefreshTasks()).catch(() => {});
      }
      throw cause;
    }
  }, [writer, onRefreshTasks]);

  const openBatch = useCallback(() => {
    if (!writable || !missingBooths.length) return;
    setShowPostImportCta(false);
    setModalState({ open: true, initialBoothId: null });
  }, [writable, missingBooths.length]);

  const openSingle = useCallback((boothId: string) => {
    if (!writable || !missingBoothIds.has(boothId)) return;
    setModalState({ open: true, initialBoothId: boothId });
  }, [writable, missingBoothIds]);

  const markPostImportReady = useCallback(() => setShowPostImportCta(true), []);

  const postImportButton = showPostImportCta && writable && missingBooths.length > 0 ? (
    <Button type="button" variant="tonal" size="sm" scene={scene} onClick={openBatch}>
      <Sparkles size={13} aria-hidden="true" />
      {t('cfBatchImportBannerBtn', { count: missingBooths.length })}
    </Button>
  ) : null;

  const modal = authorized && writable && modalState.open && revision ? (
    <RouteErrorBoundary variant="panel" resetKey={`catalog-finder-${modalState.initialBoothId ?? 'batch'}`}>
      <Suspense fallback={null}>
        <BatchCatalogFinderModal
          open={modalState.open}
          onOpenChange={open => { if (!open) setModalState({ open: false, initialBoothId: null }); }}
          scope={scope}
          eventName={eventName}
          eventSearchKeywords={eventSearchKeywords}
          onEventSearchKeywordsSaved={onEventSearchKeywordsSaved}
          booths={missingBooths}
          initialBoothId={modalState.initialBoothId}
          revision={revision}
          scene={scene}
          onSaveBooth={saveBooth}
          onBatchSaved={({ savedCount, failedCount }) => {
            if (savedCount > 0) {
              setShowPostImportCta(false);
              onBatchSavedNotice(failedCount > 0
                ? t('cfBatchSavePartial', { saved: savedCount, failed: failedCount })
                : t('cfBatchSaveDone', { saved: savedCount }));
            }
          }}
        />
      </Suspense>
    </RouteErrorBoundary>
  ) : null;

  return {
    missingCount: missingBooths.length,
    openBatch,
    openSingle: writable ? openSingle : undefined,
    markPostImportReady,
    postImportButton,
    modal,
  };
}
