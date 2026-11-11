import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { executeFieldOperation, FieldWriteRejectedError, withFieldRequestDeadline, type FieldOperationReceipt } from '../lib/field-operations.ts';
import { createFieldPurchaseRecovery, type PurchaseAttempt, type PurchaseDraft } from '../lib/field-purchase-recovery.ts';

type RecoveredTask = { draft?: PurchaseDraft; pending?: PurchaseAttempt; rejected?: PurchaseAttempt };
type RecoveryView = { tasks: Map<string, RecoveredTask>; error: string };

export function useFieldPurchaseQueue(client: SupabaseClient, scope: {
  projectRef: string; userId: string; teamId: string; eventId: string;
}, active: boolean, handlers: {
  onConfirmed: (attempt: PurchaseAttempt, receipt: FieldOperationReceipt) => void;
  onRejected: () => void;
}) {
  const { projectRef, userId, teamId, eventId } = scope;
  const journal = useMemo(() => createFieldPurchaseRecovery({ projectRef, userId, teamId, eventId }), [projectRef, userId, teamId, eventId]);
  const [change, setChange] = useState(0);
  const [syncingTaskId, setSyncingTaskId] = useState<string>();
  const wake = useRef<() => void>(() => {});
  const callbacks = useRef(handlers);
  callbacks.current = handlers;
  const view = useMemo<RecoveryView>(() => {
    const tasks = new Map<string, RecoveredTask>();
    function entry(taskId: string) {
      const existing = tasks.get(taskId) ?? {};
      tasks.set(taskId, existing);
      return existing;
    }
    try {
      for (const draft of journal.drafts()) entry(draft.taskId).draft ??= draft;
      for (const attempt of journal.attempts()) {
        const task = entry(attempt.command.taskId);
        if (attempt.status === 'pending') task.pending ??= attempt;
        else task.rejected = attempt;
      }
      return { tasks, error: '' };
    } catch (cause) {
      return { tasks, error: cause instanceof Error ? cause.message : '本机购买记录暂时无法读取。' };
    }
  }, [journal, change]);

  useEffect(() => {
    setSyncingTaskId(undefined);
    let stopped = false;
    let running: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 2500;
    const usable = () => active && !stopped && navigator.onLine && !document.hidden;

    function schedule(delay: number) {
      if (!usable() || running || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; void replay(); }, delay);
    }

    async function replay() {
      if (!usable() || running) return;
      const request = new AbortController();
      running = request;
      let retry = false;
      try {
        if (!journal.attempts().some(attempt => attempt.status === 'pending')) return;
        const replayed = await journal.withReplayLock(async () => {
          for (const attempt of journal.attempts()) {
            if (!usable() || request.signal.aborted) break;
            if (attempt.status !== 'pending') continue;
            setSyncingTaskId(attempt.command.taskId);
            try {
              const receipt = await withFieldRequestDeadline(request.signal, signal =>
                executeFieldOperation(client, teamId, eventId, attempt.id, attempt.command, { expectedUserId: userId, signal }));
              if (request.signal.aborted) break;
              if (receipt.taskId !== attempt.command.taskId || !receipt.purchaseId || !receipt.taskVersion) return false;
              journal.confirm(attempt);
              callbacks.current.onConfirmed(attempt, receipt);
            } catch (cause) {
              if (request.signal.aborted) break;
              if (cause instanceof FieldWriteRejectedError) {
                journal.reject(attempt, cause.message);
                callbacks.current.onRejected();
              } else {
                return false;
              }
            }
          }
          return true;
        });
        retry = !replayed || journal.attempts().some(attempt => attempt.status === 'pending');
      } catch {
        retry = true;
        setChange(value => value + 1);
      } finally {
        running = undefined;
        if (!stopped) setSyncingTaskId(undefined);
        if (retry) {
          schedule(retryDelay);
          retryDelay = Math.min(retryDelay * 2, 30_000);
        } else retryDelay = 2500;
      }
    }

    function retryNow() {
      setChange(value => value + 1);
      clearTimeout(timer);
      timer = undefined;
      retryDelay = 2500;
      schedule(0);
    }
    function offline() {
      clearTimeout(timer);
      timer = undefined;
      running?.abort();
    }
    function visibility() { if (!document.hidden) retryNow(); }
    const unsubscribe = journal.subscribe(() => {
      setChange(value => value + 1);
      schedule(0);
    });
    wake.current = retryNow;
    window.addEventListener('online', retryNow);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visibility);
    retryNow();
    return () => {
      stopped = true;
      offline();
      unsubscribe();
      wake.current = () => {};
      window.removeEventListener('online', retryNow);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, client, eventId, journal, teamId, userId]);

  return { ...view, journal, syncingTaskId, retry: () => wake.current() };
}
