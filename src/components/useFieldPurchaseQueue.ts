import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { executeFieldOperation, FieldWriteRejectedError, withFieldRequestDeadline, type FieldOperationReceipt } from '../lib/field-operations.ts';
import { createFieldPurchaseRecovery, type PurchaseAttempt, type PurchaseDraft } from '../lib/field-purchase-recovery.ts';

type RecoveredTask = { draft?: PurchaseDraft; pending?: PurchaseAttempt; rejected?: PurchaseAttempt };
type RecoveryView = { tasks: Map<string, RecoveredTask>; error: string };

export function useFieldPurchaseQueue(client: SupabaseClient, scope: {
  projectRef: string; userId: string; teamId: string; eventId: string;
}, active: boolean, purchaseSyncSeconds: number, handlers: {
  onConfirmed: (attempt: PurchaseAttempt, receipt: FieldOperationReceipt) => void;
  onRejected: () => void;
}) {
  const { projectRef, userId, teamId, eventId } = scope;
  const journal = useMemo(() => createFieldPurchaseRecovery({ projectRef, userId, teamId, eventId }), [projectRef, userId, teamId, eventId]);
  const [change, setChange] = useState(0);
  const [syncingTaskIds, setSyncingTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const wake = useRef<(force: boolean) => void>(() => {});
  const period = useRef(purchaseSyncSeconds);
  period.current = purchaseSyncSeconds;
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
    setSyncingTaskIds(new Set());
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const running = new Map<string, AbortController>();
    const lockRetry = new Map<string, number>();
    const forced = new Set<string>();
    const usable = () => active && !stopped && navigator.onLine && !document.hidden;

    function stopTimer() {
      clearTimeout(timer);
      timer = undefined;
    }

    function pump(force = false) {
      stopTimer();
      if (!usable()) return;
      let pending: PurchaseAttempt[];
      try { pending = journal.attempts().filter(attempt => attempt.status === 'pending'); }
      catch { return; }
      const now = Date.now();
      const present = new Set(pending.map(attempt => attempt.id));
      for (const id of lockRetry.keys()) {
        if (!present.has(id) || force) lockRetry.delete(id);
      }
      for (const id of forced) {
        if (!present.has(id)) forced.delete(id);
      }
      const seen = new Set<string>();
      let nextWake = Infinity;
      for (const attempt of pending) {
        const taskId = attempt.command.taskId;
        if (seen.has(taskId)) continue;
        seen.add(taskId);
        const inFlight = running.get(taskId);
        if (force && (!inFlight || inFlight.signal.aborted)) forced.add(attempt.id);
        if (inFlight) continue;
        const due = Math.max(lockRetry.get(attempt.id) ?? 0,
          forced.has(attempt.id) || attempt.failedAt === undefined ? 0 : attempt.failedAt + period.current * 1000);
        if (due <= now && running.size < 2) void replay(attempt);
        else nextWake = Math.min(nextWake, due);
      }
      if (running.size < 2 && Number.isFinite(nextWake)) timer = setTimeout(pump, Math.max(0, nextWake - now));
    }

    async function replay(attempt: PurchaseAttempt) {
      const taskId = attempt.command.taskId;
      const request = new AbortController();
      running.set(taskId, request);
      setSyncingTaskIds(new Set(running.keys()));
      try {
        const replayed = await journal.withReplayLock(async () => {
          const first = journal.attempts().find(candidate => candidate.status === 'pending' && candidate.command.taskId === taskId);
          if (!usable() || request.signal.aborted || first?.id !== attempt.id) return true;
          forced.delete(attempt.id);
          try {
            const receipt = await withFieldRequestDeadline(request.signal, signal =>
              executeFieldOperation(client, teamId, eventId, attempt.id, attempt.command, { expectedUserId: userId, signal }));
            if (request.signal.aborted) return true;
            journal.confirm(attempt);
            callbacks.current.onConfirmed(attempt, receipt);
          } catch (cause) {
            if (request.signal.aborted) return true;
            if (cause instanceof FieldWriteRejectedError) {
              journal.reject(attempt, cause.message);
              callbacks.current.onRejected();
            } else {
              const message = cause instanceof Error && !(cause instanceof TypeError) ? cause.message : '暂未收到服务器回执。';
              journal.fail(attempt, message);
            }
          }
          return true;
        }, taskId);
        if (replayed === undefined) lockRetry.set(attempt.id, Date.now() + 1000);
        else lockRetry.delete(attempt.id);
      } catch {
        if (stopped || request.signal.aborted) return;
        lockRetry.set(attempt.id, Date.now() + period.current * 1000);
        setChange(value => value + 1);
      } finally {
        running.delete(taskId);
        if (!stopped) {
          setSyncingTaskIds(new Set(running.keys()));
          pump();
        }
      }
    }

    function retryNow() {
      setChange(value => value + 1);
      pump(true);
    }
    function offline() {
      stopTimer();
      for (const request of running.values()) request.abort();
    }
    function visibility() { if (document.hidden) stopTimer(); else retryNow(); }
    const unsubscribe = journal.subscribe(change => {
      setChange(value => value + 1);
      if (change === 'queued') pump();
    });
    wake.current = force => { if (force) retryNow(); else pump(); };
    window.addEventListener('online', retryNow);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', retryNow);
    document.addEventListener('visibilitychange', visibility);
    retryNow();
    return () => {
      stopped = true;
      offline();
      unsubscribe();
      wake.current = () => {};
      window.removeEventListener('online', retryNow);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', retryNow);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, client, eventId, journal, teamId, userId]);

  useEffect(() => { wake.current(false); }, [purchaseSyncSeconds]);

  return { ...view, journal, syncingTaskIds, retry: () => wake.current(true) };
}
