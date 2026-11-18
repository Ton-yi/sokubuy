import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { clearBoothPurchaseDraft } from '../lib/field-booth-purchase-draft.ts';
import { saveBoothPurchase, type BoothPurchaseDraft } from '../lib/field-booth-purchase.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline, type FieldTaskState } from '../lib/field-operations.ts';

type Scope = { teamId: string; eventId: string; userId: string; projectRef: string };
type Attempt = {
  key: string; scope: string; id: string; groupId: string; rows: FieldBoothTodo['rows'];
  states: Map<string, FieldTaskState>; draft: BoothPurchaseDraft; rejected?: string; error?: string;
};
const table = 'purchases';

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

async function records(scope: string): Promise<Attempt[]> {
  const db = await openStore();
  try {
    return await new Promise<Attempt[]>((resolve, reject) => {
      const query = db.transaction(table).objectStore(table).index('scope').getAll(scope);
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
  } finally { db.close(); }
}

async function update(attempt: Attempt, mode: 'enqueue' | 'confirm' | 'status', replacing?: string) {
  const db = await openStore();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(table, 'readwrite');
      const store = transaction.objectStore(table);
      const previous = store.get(attempt.key);
      previous.onsuccess = () => {
        const entry: Attempt | undefined = previous.result;
        if (mode === 'enqueue') {
          if (entry?.id === attempt.id) return;
          if (entry && (!entry.rejected || entry.id !== replacing)) {
            reject(new Error('这个摊位已有待同步或待核对的购买记录。'));
            transaction.abort();
          } else store.put(attempt);
        } else if (entry?.id === attempt.id) {
          if (mode === 'confirm') store.delete(attempt.key);
          else if (!entry.rejected) store.put(attempt);
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('本机暂时无法保存购买记录。'));
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export function useBoothPurchaseQueue(client: SupabaseClient, scope: Scope, active: boolean, retrySeconds: number, onChange: () => void) {
  const { teamId, eventId, userId, projectRef } = scope;
  const key = JSON.stringify([projectRef, teamId, eventId, userId]);
  const [view, setView] = useState<{ key: string; entries: Attempt[] }>();
  const handlers = useRef({ onChange });
  handlers.current = { onChange };
  const current = useRef<{
    key: string; reload: () => Promise<void>; pump: () => Promise<void>;
    notify: () => void; lifetime: AbortSignal;
  }>(undefined);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('stallrun-booth-outbox:' + key) : undefined;
    let sending = false;
    let dirty = false;
    const reload = async () => {
      const entries = await records(key);
      if (!signal.aborted) setView({ key, entries });
    };
    const notify = () => channel?.postMessage('changed');
    async function pump() {
      if (sending) { dirty = true; return; }
      sending = true;
      try {
        do {
          dirty = false;
          const entries = await records(key);
          if (signal.aborted) break;
          setView({ key, entries });
          if (!navigator.onLine || document.hidden) break;
          for (const attempt of entries) {
            if (signal.aborted || attempt.rejected) continue;
            try {
              await withFieldRequestDeadline(signal, request =>
                saveBoothPurchase(client, { teamId, eventId, userId }, attempt.id, attempt.rows, attempt.states, attempt.draft, request), 90_000);
              if (signal.aborted) break;
              await clearBoothPurchaseDraft(JSON.stringify([projectRef, teamId, eventId, userId, attempt.groupId]), attempt.id).catch(() => undefined);
              await update(attempt, 'confirm');
            } catch (cause) {
              if (signal.aborted) break;
              if (!(cause instanceof FieldWriteRejectedError)) {
                const error = cause instanceof Error ? cause.message : '发送结果未确认，等待重试。';
                if (attempt.error !== error) {
                  await update({ ...attempt, error }, 'status');
                  await reload();
                }
                continue;
              }
              await update({ ...attempt, rejected: cause.message }, 'status');
            }
            if (signal.aborted) break;
            notify();
            await reload();
            handlers.current.onChange();
          }
        } while (dirty && !signal.aborted);
      } catch { /* A blocked local database can still use online submission. */ }
      finally { sending = false; }
    }
    const wake = () => { void pump(); };
    if (channel) channel.onmessage = wake;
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
    const attempt: Attempt = { key: JSON.stringify([key,group.id]), scope: key, id, groupId: group.id, rows: group.rows, states: snapshot, draft };
    try { await update(attempt, 'enqueue', replacing); }
    catch (cause) {
      if (cause instanceof Error && cause.message.includes('已有待同步')) throw cause;
      if (!navigator.onLine) throw new Error('设备无法保存离线记录，请恢复网络后重试。');
      await withFieldRequestDeadline(session.lifetime, signal =>
        saveBoothPurchase(client, { teamId,eventId,userId }, id, group.rows, snapshot, draft, signal), 90_000);
      handlers.current.onChange();
      return;
    }
    if (session.lifetime.aborted) return;
    await session.reload();
    session.notify();
    void session.pump();
  }, [client, eventId, key, teamId, userId]);
  const entries = useMemo(() => new Map((view?.key === key ? view.entries : []).map(entry => [entry.groupId, entry])), [view, key]);
  return { entries, submit, retry: () => { void current.current?.pump(); } };
}
