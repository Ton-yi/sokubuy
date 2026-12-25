import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { clearBoothPurchaseDraft } from '../lib/field-booth-purchase-draft.ts';
import { prepareBoothPurchasePayload, saveBoothPurchase, type BoothPurchaseDraft } from '../lib/field-booth-purchase.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline, type FieldTaskState } from '../lib/field-operations.ts';
import { executeFieldBoothAction } from '../lib/field-booth-actions.ts';
import { operationId } from '../lib/id.ts';
import {
  afterBoothCompletion, boothCompletionReflected, BoothOutboxConflict, completionAction, enqueueBoothCompletion, enqueueBoothPurchase,
  type BoothCompletionAttempt, type BoothOutboxEntry, type BoothPurchaseAttempt,
} from '../lib/field-booth-outbox.ts';

type Scope = { teamId: string; eventId: string; userId: string; projectRef: string };
const table = 'purchases';
const memory = new Map<string, BoothOutboxEntry>();
let storageMode: 'indexedDB' | 'memory' | undefined;
class EmptySlotWriteFailed extends Error {}

async function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('stallrun-booth-outbox', 1);
    request.onupgradeneeded = () => {
      const records = request.result.createObjectStore(table, { keyPath: 'key' });
      records.createIndex('scope', 'scope');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function connectStore() {
  if (storageMode === 'memory') return;
  try {
    if (typeof indexedDB === 'undefined') throw new DOMException('IndexedDB unavailable', 'NotSupportedError');
    const db = await openStore();
    storageMode = 'indexedDB';
    return db;
  } catch (cause) {
    // Never switch away from previously accessible durable data on a read,
    // quota or transaction error. Private contexts can deny IndexedDB entirely.
    if (storageMode === 'indexedDB' || !(cause instanceof DOMException)
      || !['SecurityError', 'InvalidStateError', 'NotSupportedError'].includes(cause.name)) throw cause;
    storageMode = 'memory';
  }
}

// Same exclusive group key, separate index scope: older app tabs must never try
// to send a completion row using the purchase RPC.
export function completionScope(scope: string) { return scope + '/completion'; }
export function purchaseCompletionScope(scope: string) { return scope + '/complete-purchase'; }

export function acknowledgeBoothCompletion(scope: string, entry: BoothCompletionAttempt, versions?: Record<string, string>): BoothCompletionAttempt {
  const next = afterBoothCompletion(entry, versions);
  if (next) return { ...next, scope: next.recordPurchase ? purchaseCompletionScope(scope) : completionScope(scope) };
  return { ...entry, acknowledged: true, confirmedVersions: versions, error: undefined };
}

async function records(scope: string): Promise<BoothOutboxEntry[]> {
  const db = await connectStore();
  const scopes = [scope, completionScope(scope), purchaseCompletionScope(scope)];
  if (!db) return [...memory.values()].filter(entry => scopes.includes(entry.scope));
  try {
    const index = db.transaction(table).objectStore(table).index('scope');
    const result = await Promise.all(scopes.map(value =>
      new Promise<BoothOutboxEntry[]>((resolve, reject) => {
        const query = index.getAll(value);
        query.onsuccess = () => resolve(query.result);
        query.onerror = () => reject(query.error);
      })));
    return result.flat();
  } finally { db.close(); }
}

async function update(key: string, change: (current?: BoothOutboxEntry) => BoothOutboxEntry | undefined, enqueue = false) {
  const db = await connectStore();
  if (!db) {
    const next = change(memory.get(key));
    if (enqueue && !navigator.onLine) throw new Error('设备无法保存离线记录，请恢复网络后重试。');
    if (next) memory.set(key, next); else memory.delete(key);
    return next;
  }
  try {
    return await new Promise<BoothOutboxEntry | undefined>((resolve, reject) => {
      const transaction = db.transaction(table, 'readwrite');
      const store = transaction.objectStore(table);
      const request = store.get(key);
      let next: BoothOutboxEntry | undefined;
      let knownEmpty = false;
      request.onsuccess = () => {
        try {
          const existing: BoothOutboxEntry | undefined = request.result;
          knownEmpty = !existing;
          next = change(existing);
          if (next === existing) return;
          if (next) store.put(next);
          else store.delete(key);
        } catch (cause) { reject(cause); transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(next);
      transaction.onabort = () => reject(knownEmpty && enqueue ? new EmptySlotWriteFailed() : transaction.error ?? new Error('本机暂时无法保存同步记录。'));
    });
  } finally { db.close(); }
}

export function useBoothPurchaseQueue(client: SupabaseClient, scope: Scope, active: boolean, retrySeconds: number,
  onChange: () => void | Promise<void>, serverStates: ReadonlyMap<string, FieldTaskState>, serverRevision?: string) {
  const { teamId, eventId, userId, projectRef } = scope;
  const key = JSON.stringify([projectRef, teamId, eventId, userId]);
  const [view, setView] = useState<{ key: string; entries: BoothOutboxEntry[] }>();
  const handlers = useRef({ onChange, serverStates, serverRevision });
  handlers.current = { onChange, serverStates, serverRevision };
  const current = useRef<{
    key: string; reload: () => Promise<BoothOutboxEntry[]>; pump: () => Promise<void>;
    notify: () => void; lifetime: AbortSignal;
  }>(undefined);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('stallrun-booth-outbox:' + key) : undefined;
    let sending = false;
    let dirty = false;
    let readGeneration = 0;
    const reload = async () => {
      const generation = ++readGeneration;
      const entries = await records(key);
      if (!signal.aborted && generation === readGeneration) setView({ key, entries });
      return entries;
    };
    const notify = () => channel?.postMessage('changed');
    const refreshSnapshot = () => Promise.resolve().then(() => handlers.current.onChange()).catch(() => undefined);
    async function pump() {
      if (sending) { dirty = true; return; }
      sending = true;
      try {
        do {
          dirty = false;
          const entries = await reload();
          if (signal.aborted) break;
          if (!navigator.onLine || document.hidden) break;
          for (const attempt of entries) {
            if (signal.aborted || attempt.rejected) continue;
            try {
              if (attempt.kind === 'completion') {
                if (attempt.acknowledged) {
                  if (boothCompletionReflected(attempt, handlers.current.serverStates, handlers.current.serverRevision)) {
                    await update(attempt.key, entry => entry?.id === attempt.id ? undefined : entry);
                    await reload();
                    notify();
                  }
                  continue;
                }
                const claimed = await update(attempt.key, entry =>
                  entry?.kind === 'completion' && entry.id === attempt.id && !entry.rejected && !entry.sent ? { ...entry, sent: true } : entry);
                if (claimed?.kind !== 'completion' || claimed.id !== attempt.id || claimed.acknowledged || claimed.rejected || signal.aborted) continue;
                const receipt = await withFieldRequestDeadline(signal, request =>
                  executeFieldBoothAction(client, { teamId, eventId, userId }, claimed.replayOperationId ?? claimed.id, claimed.rows, claimed.states,
                    completionAction(claimed), request));
                if (signal.aborted) break;
                const result = await update(attempt.key, entry => entry?.kind === 'completion' && entry.id === claimed.id
                  ? acknowledgeBoothCompletion(key, entry, receipt.taskVersions) : entry);
                await refreshSnapshot();
                if (signal.aborted) break;
                if (result?.kind === 'completion' && !result.rejected) dirty = true;
              } else {
                await saveBoothPurchase(client, { teamId, eventId, userId }, attempt.id, attempt.rows, attempt.states, attempt.draft, signal, attempt.preparedPayload);
                if (signal.aborted) break;
                await clearBoothPurchaseDraft(JSON.stringify([projectRef, teamId, eventId, userId, attempt.groupId]), attempt.id).catch(() => undefined);
                await update(attempt.key, entry => entry?.id === attempt.id ? undefined : entry);
              }
            } catch (cause) {
              if (signal.aborted) break;
              const error = cause instanceof Error ? cause.message : '发送结果未确认，等待重试。';
              const rejected = cause instanceof FieldWriteRejectedError;
              if (rejected && attempt.kind === 'completion') {
                await refreshSnapshot();
                if (signal.aborted) break;
              }
              await update(attempt.key, entry => {
                if (!entry || entry.id !== attempt.id || entry.rejected) return entry;
                return rejected ? { ...entry, rejected: error } : entry.error === error ? entry : { ...entry, error };
              });
              if (!rejected) { await reload(); continue; }
            }
            if (signal.aborted) break;
            if (attempt.kind === 'completion') channel?.postMessage('settled');
            else notify();
            await reload();
            if (attempt.kind !== 'completion') void refreshSnapshot();
          }
        } while (dirty && !signal.aborted);
      } catch { /* A blocked local database can still use online submission. */ }
      finally { sending = false; }
    }
    const wake = () => { void pump(); };
    if (channel) channel.onmessage = event => {
      if (event.data === 'settled') void refreshSnapshot().then(() => { if (!signal.aborted) wake(); });
      else wake();
    };
    current.current = { key, reload, pump, notify, lifetime: signal };
    const timer = window.setInterval(wake, retrySeconds * 1000);
    wake();
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      controller.abort();
      current.current = undefined;
      channel?.close();
      window.clearInterval(timer);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [active, client, eventId, key, projectRef, retrySeconds, teamId, userId]);

  const reflectedIds = view?.key === key ? view.entries.filter(entry =>
    entry.kind === 'completion' && entry.acknowledged && boothCompletionReflected(entry, serverStates, serverRevision)).map(entry => entry.id).join(',') : '';
  useEffect(() => {
    if (reflectedIds && navigator.onLine && !document.hidden) void current.current?.pump();
  }, [key, reflectedIds]);

  const submit = useCallback(async (group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>, draft: BoothPurchaseDraft,
    id: string, versions: Readonly<Record<string,string>>, replacing?: string) => {
    const session = current.current;
    if (!session || session.key !== key || session.lifetime.aborted) throw new Error('活动信息正在载入，请稍后再试。');
    const snapshot = new Map<string, FieldTaskState>();
    for (const row of group.rows) {
      const state = states.get(row.taskId);
      if (!state || !versions[row.taskId] || state.version !== versions[row.taskId]) throw new FieldWriteRejectedError('摊位有更新，请核对最新记录后重试。');
      snapshot.set(row.taskId, state);
    }
    const preparedPayload = prepareBoothPurchasePayload({ teamId, eventId, userId }, group.rows, snapshot, draft);
    const attempt: BoothPurchaseAttempt = { key: JSON.stringify([key,group.id]), scope: key, id, groupId: group.id, rows: group.rows, states: snapshot, draft, preparedPayload, queuedAt: Date.now() };
    try { await update(attempt.key, previous => enqueueBoothPurchase(previous, attempt, replacing), true); }
    catch (cause) {
      if (cause instanceof BoothOutboxConflict) throw cause;
      if (!navigator.onLine) throw new Error('设备无法保存离线记录，请恢复网络后重试。');
      if (!(cause instanceof EmptySlotWriteFailed)) throw new Error('暂时无法读取本机购买队列，请稍后重试。', { cause });
      await saveBoothPurchase(client, { teamId, eventId, userId }, id, group.rows, snapshot, draft, session.lifetime, preparedPayload);
      handlers.current.onChange();
      return;
    }
    if (session.lifetime.aborted) return;
    await session.reload();
    session.notify();
    void session.pump();
  }, [client, eventId, key, teamId, userId]);
  const submitCompletion = useCallback(async (group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>,
    completed: boolean, id: string = operationId(), replacing?: string) => {
    const session = current.current;
    if (!session || session.key !== key || session.lifetime.aborted) throw new Error('活动信息正在载入，请稍后再试。');
    const snapshot = new Map<string, FieldTaskState>();
    for (const row of group.rows) {
      const state = states.get(row.taskId);
      if (!state || !/^[1-9]\d*$/.test(state.version) || snapshot.has(row.taskId)) {
        throw new FieldWriteRejectedError('请先刷新并核对摊位的任务。');
      }
      snapshot.set(row.taskId, state);
    }
    if (!snapshot.size) throw new FieldWriteRejectedError('请重新打开摊位后核对。');
    const attempt: BoothCompletionAttempt = { key: JSON.stringify([key, group.id]), scope: completed ? purchaseCompletionScope(key) : completionScope(key), id, groupId: group.id,
      rows: group.rows, states: snapshot, kind: 'completion', completed, target: completed, recordPurchase: completed,
      baseRevision: handlers.current.serverRevision, queuedAt: Date.now() };
    try { await update(attempt.key, previous => enqueueBoothCompletion(previous, attempt, replacing), true); }
    catch (cause) {
      if (cause instanceof BoothOutboxConflict) throw cause;
      throw new Error('设备无法保存完成状态，请检查本机存储后重试。', { cause });
    }
    if (session.lifetime.aborted) return;
    await session.reload();
    session.notify();
    void session.pump();
  }, [key]);

  const discardCompletion = useCallback(async (groupId: string, rejectedId: string) => {
    const session = current.current;
    if (!session || session.key !== key || session.lifetime.aborted) throw new Error('活动信息正在载入，请稍后再试。');
    await update(JSON.stringify([key, groupId]), entry => {
      if (!entry) return;
      if (entry.kind !== 'completion' || !entry.rejected || entry.id !== rejectedId) throw new BoothOutboxConflict('完成状态已变化，请重新核对。');
      return undefined;
    });
    if (session.lifetime.aborted) return;
    await session.reload();
    session.notify();
  }, [key]);

  const { entries, completions } = useMemo(() => {
    const entries = new Map<string, BoothPurchaseAttempt>();
    const completions = new Map<string, BoothCompletionAttempt>();
    if (view?.key === key) for (const entry of view.entries) {
      if (entry.kind === 'completion') completions.set(entry.groupId, entry);
      else entries.set(entry.groupId, entry);
    }
    return { entries, completions };
  }, [view, key]);
  return { entries, completions, submit, submitCompletion, discardCompletion, retry: () => { void current.current?.pump(); } };
}
