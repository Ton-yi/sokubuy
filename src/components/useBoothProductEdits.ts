import { useEffect, useMemo, useRef, useState } from 'react';
import Dexie, { type Table } from 'dexie';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { saveBoothProductEdit } from '../lib/field-booth-purchase.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline, type FieldTaskState } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { blockedProductEdits, orderedProductEdits, projectedBoothProductEdits, type ProductEditEntry } from '../lib/field-booth-product-outbox.ts';

type Scope = { projectRef: string; teamId: string; eventId: string; userId: string };
const db = new Dexie('stallrun-field-product-edits');
db.version(1).stores({ edits:'operationId,scope' });
const editTable: Table<ProductEditEntry,string> = db.table('edits');
const offline = '商品修改已存本机，联网后自动同步。';
export const boothProductSaving = '正在保存商品修改…';
const retryMessage = '商品修改尚未同步，可重试。';
const storageMessage = '本机未能保存商品修改，请保持页面打开后重试。';
const readMessage = '暂时无法读取本机商品修改，请重试。';

const indexedDBDenials = new Set(['SecurityError', 'InvalidStateError', 'MissingAPIError', 'NotSupportedError']);
function isIndexedDBUnavailable(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== 'object' || seen.has(error)) return false;
  seen.add(error);
  return ('name' in error && typeof error.name === 'string' && indexedDBDenials.has(error.name))
    || ('inner' in error && isIndexedDBUnavailable(error.inner, seen))
    || ('cause' in error && isIndexedDBUnavailable(error.cause, seen));
}

/** One session per account, activity and active field page. Each RPC payload is immutable once staged. */
export function createBoothProductEditSession(key: string, client: SupabaseClient, scope: Scope, refresh: () => void, render: () => void, edits = editTable) {
  const lifetime = new AbortController();
  const pending = new Map<string,ProductEditEntry>();
  const acknowledged = new Map<string,ProductEditEntry>();
  const staging = new Set<string>();
  const memoryOnly = new Set<string>();
  const errors = new Map<string,string>();
  const flights = new Map<string, Promise<void>>();
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('stallrun-product-edits-' + key);
  let writes = Promise.resolve();
  let readingFailed = false;
  let durableSeen = false;
  let loaded = false;
  let sequence = 0;

  function changed() { if (!lifetime.signal.aborted) render(); }
  function informPeers() { if (!lifetime.signal.aborted) channel?.postMessage(true); }
  function groupEntries(groupId: string) { return [...pending.values()].filter(entry => entry.groupId === groupId); }
  async function read() {
    try {
      const rows = await edits.where('scope').equals(key).toArray();
      if (lifetime.signal.aborted) return;
      durableSeen = true;
      const stored = new Set(rows.map(entry => entry.operationId));
      // A peer may have already discarded a conflict after reviewing the latest shared data.
      const previouslyBlocked = blockedProductEdits([...pending.values()]);
      for (const id of previouslyBlocked) {
        if (!stored.has(id) && !staging.has(id) && !memoryOnly.has(id)) {
          const groupId = pending.get(id)?.groupId;
          pending.delete(id);
          if (groupId && !groupEntries(groupId).some(entry => entry.rejected)) errors.delete(groupId);
        }
      }
      for (const entry of rows) {
        // A stale disk row cannot undo a definitive server rejection in this session.
        if (!acknowledged.has(entry.operationId) && !pending.get(entry.operationId)?.rejected) pending.set(entry.operationId, entry);
      }
      readingFailed = false;
    } catch (cause) {
      // Private browsing can entirely deny IndexedDB. Online writes can still get a server receipt.
      readingFailed = durableSeen || !isIndexedDBUnavailable(cause);
    }
    if (!readingFailed) {
      loaded = true;
      for (const [groupId, message] of errors) {
        if (message === readMessage) errors.delete(groupId);
      }
    }
  }

  // Merge-only disk reads avoid losing an edit staged in this tab during startup or peer refresh.
  // A duplicate send from another tab replays the same UUID and compare-and-swap revision.
  const ready = read().then(changed);

  function flushGroup(groupId: string): Promise<void> {
    const previousFlight = flights.get(groupId);
    if (previousFlight) return previousFlight;
    const run = (async () => {
      await ready;
      await writes;
      await read();
      let sent = false;
      try {
        while (!lifetime.signal.aborted) {
          await writes;
          const entries = orderedProductEdits(groupEntries(groupId));
          const blocked = blockedProductEdits(entries);
          const next = entries.find(entry => !blocked.has(entry.operationId));
          if (!next) {
            const rejection = entries.find(entry => entry.rejected)?.rejected;
            if (rejection) throw new Error(rejection);
            if (readingFailed) throw new Error(readMessage);
            errors.delete(groupId);
            return;
          }
          if (!navigator.onLine) throw new Error(memoryOnly.has(next.operationId) ? storageMessage : offline);
          try {
            await withFieldRequestDeadline(lifetime.signal, signal => saveBoothProductEdit(client, scope, next, signal));
          } catch (cause) {
            if (lifetime.signal.aborted) throw cause;
            if (cause instanceof FieldWriteRejectedError) {
              const rejected = { ...next, rejected: cause.message + ' 请重新读取现场值后修改。' };
              pending.set(next.operationId, rejected);
              if (!memoryOnly.has(next.operationId)) {
                try { await edits.update(next.operationId, { rejected: rejected.rejected }); }
                catch { /* Retain the rejection in memory until the user discards it. */ }
              }
              informPeers();
              refresh();
              continue;
            }
            throw new Error(memoryOnly.has(next.operationId) ? storageMessage : retryMessage);
          }
          acknowledged.set(next.operationId, next);
          pending.delete(next.operationId);
          if (!memoryOnly.delete(next.operationId)) {
            try { await edits.delete(next.operationId); }
            catch { /* Replay is idempotent if the local acknowledgement is lost. */ }
          }
          sent = true;
          changed();
        }
        throw new Error('活动或登录账号已切换。');
      } catch (cause) {
        errors.set(groupId, cause instanceof Error ? cause.message : retryMessage);
        throw cause;
      } finally {
        if (sent && !lifetime.signal.aborted) { refresh(); informPeers(); }
        changed();
      }
    })().finally(() => { flights.delete(groupId); });
    flights.set(groupId,run);
    return run;
  }

  async function flush(groupId: string) {
    do {
      await flushGroup(groupId);
    } while (groupEntries(groupId).length > 0);
  }

  function pump() {
    if (lifetime.signal.aborted) return;
    for (const groupId of new Set([...pending.values()].map(entry => entry.groupId))) {
      if (blockedProductEdits(groupEntries(groupId)).size === groupEntries(groupId).length) continue;
      void flush(groupId).catch(() => {});
    }
  }

  function save(group: FieldBoothTodo, versions: Record<string,string>, product: string, field: ProductEditEntry['field'],
    value: number | null, expectedRevision: string | null) {
    if (!loaded) throw new Error('正在读取本机商品修改，请稍候。');
    const entry: ProductEditEntry = { operationId:operationId(), scope:key, groupId:group.id, anchorTaskId:group.task.taskId,
      versions:{ ...versions }, key:product, field, value, expectedRevision, created:Math.max(Date.now(), sequence + 1) };
    sequence = entry.created;
    pending.set(entry.operationId, entry);
    staging.add(entry.operationId);
    errors.delete(group.id);
    changed();
    writes = writes.then(async () => {
      try { await edits.add(entry); informPeers(); }
      catch { memoryOnly.add(entry.operationId); errors.set(group.id,storageMessage); changed(); }
      finally { staging.delete(entry.operationId); }
    });
    void writes.then(() => flush(group.id)).catch(() => {});
    return entry.operationId;
  }

  async function retry(group: FieldBoothTodo) {
    await ready;
    await writes;
    const wasReadingFailed = readingFailed;
    await read();
    if (wasReadingFailed || readingFailed) {
      if (readingFailed) errors.set(group.id, readMessage);
      else pump();
      changed();
      return;
    }
    const blocked = blockedProductEdits(groupEntries(group.id));
    // The original compare-and-swap failed. Discard that obsolete field chain; a fresh edit
    // must use the current shared revision. Other fields remain independently sendable.
    if (blocked.size) {
      const stored = [...blocked].filter(id => !memoryOnly.has(id));
      try { if (stored.length) await edits.bulkDelete(stored); }
      catch { errors.set(group.id,storageMessage); changed(); return; }
      for (const id of blocked) { pending.delete(id); memoryOnly.delete(id); }
      errors.delete(group.id);
      changed();
      refresh();
      informPeers();
    }
    void flush(group.id).catch(() => {});
  }

  function forGroup(group: FieldBoothTodo, states: ReadonlyMap<string,FieldTaskState>) {
    // Once a purchase/roster update has returned a higher task version, callers can only
    // commit against that new version. The old acknowledgements no longer have to be retained.
    for (const entry of acknowledged.values()) {
      if (entry.groupId === group.id && group.rows.some(row => {
        const version = states.get(row.taskId)?.version, prior = entry.versions[row.taskId];
        return prior && version && BigInt(version) > BigInt(prior);
      })) acknowledged.delete(entry.operationId);
    }
    return projectedBoothProductEdits(group, states, [...acknowledged.values(), ...pending.values()]);
  }

  async function wake() { await read(); if (!lifetime.signal.aborted) { changed(); pump(); } }
  if (channel) channel.onmessage = () => void wake();
  window.addEventListener('online',wake);
  document.addEventListener('visibilitychange',wake);
  const interval = window.setInterval(() => { if (navigator.onLine && !document.hidden) pump(); }, 30_000);
  void ready.then(pump);
  return {
    key, save, retry, forGroup,
    hasPendingEdit: (operationId: string) => pending.has(operationId),
    getEntries: (): readonly ProductEditEntry[] => orderedProductEdits([...pending.values()]),
    retryAll() { void wake(); },
    get ready() { return loaded; },
    flush: (group:FieldBoothTodo) => flush(group.id),
    status(group: FieldBoothTodo) {
      if (!loaded && readingFailed) return readMessage;
      const entries = groupEntries(group.id);
      return errors.get(group.id) ?? entries.find(entry => entry.rejected)?.rejected ??
        (entries.length ? navigator.onLine ? boothProductSaving : offline : undefined);
    },
    close() {
      lifetime.abort(); channel?.close(); window.removeEventListener('online',wake);
      document.removeEventListener('visibilitychange',wake); window.clearInterval(interval);
    },
  };
}

export function useBoothProductEdits(client: SupabaseClient, scope: Scope, enabled:boolean, onRefresh:() => void) {
  const { projectRef,teamId,eventId,userId } = scope;
  const key = JSON.stringify([projectRef,teamId,eventId,userId]);
  const active = useRef<ReturnType<typeof createBoothProductEditSession> | undefined>(undefined);
  const callbacks = useRef(onRefresh);
  callbacks.current = onRefresh;
  const [updateTick, setUpdate] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const session = createBoothProductEditSession(key,client,{ projectRef,teamId,eventId,userId },
      () => callbacks.current(), () => setUpdate(version => version + 1));
    active.current = session;
    return () => { session.close(); if (active.current === session) active.current = undefined; };
  },[enabled,key,client,projectRef,teamId,eventId,userId]);

  const entries = useMemo<readonly ProductEditEntry[]>(() => {
    if (!enabled || active.current?.key !== key) return [];
    return active.current.getEntries();
  }, [enabled, key, updateTick]);
  const pendingCount = useMemo(() => entries.filter(entry => !entry.rejected).length, [entries]);
  const rejectedCount = useMemo(() => entries.filter(entry => Boolean(entry.rejected)).length, [entries]);

  return useMemo(() => {
    const current = () => enabled && active.current?.key === key ? active.current : undefined;
    return {
      get ready() { return current()?.ready ?? false; },
      entries,
      pendingCount,
      rejectedCount,
      hasPendingEdit: (operationId: string) => current()?.hasPendingEdit(operationId) ?? false,
      forGroup: (group:FieldBoothTodo,states:ReadonlyMap<string,FieldTaskState>) =>
        current()?.forGroup(group,states) ?? projectedBoothProductEdits(group, states, []),
      save: (group:FieldBoothTodo,versions:Record<string,string>,product:string,field:ProductEditEntry['field'],value:number|null,expected:string|null) => {
        const session = current();
        if (!session) throw new Error('活动或账号已切换，请重新打开摊位。');
        return session.save(group,versions,product,field,value,expected);
      },
      flush: async (group:FieldBoothTodo) => {
        const session = current();
        if (!session) throw new Error('活动或账号已切换，请重新打开摊位。');
        await session.flush(group);
      },
      status: (group:FieldBoothTodo) => current()?.status(group),
      retry: (group:FieldBoothTodo) => { void current()?.retry(group); },
      retryAll: () => { current()?.retryAll(); },
    };
  },[enabled, key, entries, pendingCount, rejectedCount]);
}
