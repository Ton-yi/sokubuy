import { useCallback, useEffect, useRef, useState } from 'react';
import { loadDesktopLedger, resolveDesktopLedgerSelection, type DesktopLedgerData } from '../lib/desktop-reconciliation.ts';
import { FormalSettlementError, submitFormalSettlement, type FormalCommand,
  type FormalSettlementScope } from '../lib/field-formal-settlement.ts';
import { FieldWriteRejectedError, executeFieldOperation, withFieldRequestDeadline,
  type FieldOperation } from '../lib/field-operations.ts';
import { ReconciliationError, saveReconciliation, type ReconciliationCommand, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import { operationId } from '../lib/id.ts';
import { getLocale } from '../i18n/index.ts';
import { getTasksTranslator, type TasksMessageKey } from '../i18n/tasks.ts';

type PurchaseCommand = Extract<FieldOperation, { type: 'record' }>;
type LedgerMutation =
  | { source: 'draft'; command: ReconciliationCommand }
  | { source: 'purchase'; command: PurchaseCommand }
  | { source: 'formal'; command: FormalCommand };

type Options = FormalSettlementScope & {
  day: string | null | undefined;
  versionId?: string | null;
  revision?: string;
  active?: boolean;
  refreshKey?: number;
  onRevision?: (revision: string) => void;
};

type ReadState = {
  key: string;
  loading: boolean;
  data?: DesktopLedgerData;
  error?: string;
};

export type DesktopLedgerFeedback = { text: string; error?: boolean; taskId?: string; revision?: string };

const emptyLines: readonly ReconciliationLine[] = [];
const formalMessageKeys: Record<FormalCommand['type'], TasksMessageKey> = {
  freeze: 'fsrDaySettledToast',
  approve: 'fsrCorrectionApprovedToast',
  reject: 'fsrCorrectionRejectedToast',
  propose: 'fsrCorrectionRequestedToast',
  propose_transfer: 'recTransferProposedToast',
};

function feedbackText(mutation: LedgerMutation) {
  const t = getTasksTranslator(getLocale());
  if (mutation.source === 'formal') return t(formalMessageKeys[mutation.command.type]);
  if (mutation.source === 'purchase') return t('recPurchaseRecordedToast');
  return mutation.command.type === 'confirm' ? t('fsrRecordConfirmed') : t('fsrCorrectionSubmitted');
}

function needsReload(error: unknown) {
  return error instanceof FieldWriteRejectedError ||
    ((error instanceof ReconciliationError || error instanceof FormalSettlementError) && error.reload);
}

export function useDesktopReconciliation({ client, userId, teamId, eventId, day, versionId = null, revision,
  active = true, refreshKey, onRevision }: Options) {
  const scopeKey = JSON.stringify([userId, teamId, eventId]);
  const key = JSON.stringify([scopeKey, day === undefined ? 'all' : day, versionId]);
  const [read, setRead] = useState<ReadState>();
  const [feedback, setFeedback] = useState<DesktopLedgerFeedback>();
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const write = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const writeRevision = useRef<string | undefined>(undefined);
  const reload = useCallback(() => setAttempt(value => value + 1), []);
  const current = read?.key === key ? read : undefined;
  const data = current?.data;
  const error = current?.error;
  const stale = Boolean(data && revision && BigInt(data.report.revision) < BigInt(revision));
  const loading = !current || current.loading || (!error && stale);

  useEffect(() => {
    writeRevision.current = undefined;
    retry.current = undefined;
    setFeedback(undefined);
    setSaving(false);
    return () => { write.current?.abort(); write.current = undefined; };
  }, [client, scopeKey]);

  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    const accepted = writeRevision.current;
    const minimum = accepted && (!revision || BigInt(accepted) > BigInt(revision)) ? accepted : revision;
    setRead(previous => ({ key, loading: true, data: previous?.key === key ? previous.data : undefined }));
    void withFieldRequestDeadline(request.signal, signal =>
      loadDesktopLedger({ client, userId, teamId, eventId }, day, versionId, minimum, signal),
    ).then(result => {
      if (!request.signal.aborted) setRead({ key, data: result, loading: false });
    }).catch(cause => {
      if (!request.signal.aborted) setRead({ key, loading: false,
        error: cause instanceof Error ? cause.message : getTasksTranslator(getLocale())('recLoadError') });
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, key, day, versionId, revision, active, refreshKey, attempt]);

  async function mutate(mutation: LedgerMutation): Promise<boolean> {
    if (write.current || !active || !data || loading || error ||
      (writeRevision.current && BigInt(data.report.revision) < BigInt(writeRevision.current))) return false;
    const request = new AbortController();
    const scope = { client, userId, teamId, eventId };
    const payload = JSON.stringify(mutation);
    const id = retry.current?.payload === payload ? retry.current.id : operationId();
    retry.current = { payload, id };
    write.current = request;
    setSaving(true);
    setFeedback(undefined);
    const taskId = 'taskId' in mutation.command ? mutation.command.taskId : undefined;
    try {
      const accepted = await withFieldRequestDeadline(request.signal, async signal => {
        if (mutation.source === 'draft') return saveReconciliation(scope, mutation.command, id, signal);
        if (mutation.source === 'purchase') {
          return (await executeFieldOperation(client, teamId, eventId, id, mutation.command, {
            expectedUserId: userId, signal,
          })).revision;
        }
        return (await submitFormalSettlement(scope, mutation.command, id, signal)).revision;
      });
      if (request.signal.aborted) return false;
      retry.current = undefined;
      writeRevision.current = accepted;
      setFeedback({ text: feedbackText(mutation), taskId, revision: accepted });
      reload();
      onRevision?.(accepted);
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFeedback({ text: cause instanceof Error ? cause.message : getTasksTranslator(getLocale())('fsrLedgerSaveError'), error: true, taskId });
      if (needsReload(cause)) {
        retry.current = undefined;
        reload();
      }
      return false;
    } finally {
      if (write.current === request) {
        write.current = undefined;
        setSaving(false);
      }
    }
  }

  return {
    report: data?.report,
    lines: data?.lines ?? emptyLines,
    loading,
    error,
    reload,
    busy: saving,
    feedback,
    formalForDay: (date: string | null) => data?.dayReports.get(date),
    saveDraft: (command: ReconciliationCommand) => mutate({ source: 'draft', command }),
    savePurchase: (command: PurchaseCommand) => mutate({ source: 'purchase', command }),
    submitFormal: (command: FormalCommand) => mutate({ source: 'formal', command }),
  };
}

export function useDesktopLedgerSelection({ rows, selectedTaskId, onSelectTask }: {
  rows: readonly ReconciliationLine[];
  selectedTaskId: string | null;
  onSelectTask: (id: string | null) => void;
}) {
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const selectedIndex = useRef(0);
  // Keep the request's task identity even when a filter temporarily hides its row.
  const requestTaskId = useRef<string | null>(null);
  const { current, index, previous, next, directMatched } =
    resolveDesktopLedgerSelection(rows, selectedRequestId, selectedTaskId, selectedIndex.current);

  useEffect(() => {
    if (directMatched && index >= 0) selectedIndex.current = index;
  }, [directMatched, index]);

  useEffect(() => {
    if (requestTaskId.current !== selectedTaskId) setSelectedRequestId(null);
  }, [selectedTaskId]);

  function chooseLine(line: ReconciliationLine, index?: number) {
    selectedIndex.current = index ?? rows.indexOf(line);
    requestTaskId.current = line.taskId;
    setSelectedRequestId(line.requestId);
    onSelectTask(line.taskId);
  }

  return {
    current, currentIndex: index, previous, next,
    position: index >= 0 ? { current: index + 1, total: rows.length } : undefined,
    chooseLine,
    stepPrevious() { if (previous) chooseLine(previous, index - 1); },
    stepNext() { if (next) chooseLine(next, index + 1); },
    resetIndex() { selectedIndex.current = 0; },
  };
}
