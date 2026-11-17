import type { FieldOperation } from './field-operations.ts';
import { operationId } from './id.ts';

export type PurchaseRecordCommand = Extract<FieldOperation, { type: 'record' }>;
export type PurchaseDraftInput = { version: string; quantity: string; price: string; note: string; cancelled: boolean };
export type PurchaseDraft = PurchaseDraftInput & {
  taskId: string;
  id: string;
  stamp: string;
  updatedAt: number;
};
type SubmittedPurchase = { id: string; command: PurchaseRecordCommand; draft: PurchaseDraft; createdAt: number };
export type PurchaseAttempt = SubmittedPurchase & { status: 'pending' | 'rejected'; error?: string; failedAt?: number };

type Scope = { projectRef: string; userId: string; teamId: string; eventId: string };
type RecoveryStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
type JournalChange = 'queued' | 'updated';
type ReplayFailure = { message: string; failedAt: number };
const versionPattern = /^(0|[1-9]\d*)$/;
const purchaseResults = new Set(['purchased', 'partial', 'unavailable', 'cancelled']);
const localReplay = new Set<string>();

export class FieldPurchaseStorageError extends Error {
  constructor() { super('此设备暂时无法保存或读取本机购买记录。'); }
}

export class FieldPurchasePendingError extends Error {
  constructor() { super('这项任务已有一笔购买等待同步，请先核对原提交。'); }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && versionPattern.test(value);
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isDraft(value: unknown): value is PurchaseDraft {
  return isRecord(value) && isText(value.taskId) && isText(value.id) && isText(value.stamp) && isTime(value.updatedAt)
    && isVersion(value.version) && typeof value.quantity === 'string' && typeof value.price === 'string'
    && typeof value.note === 'string' && typeof value.cancelled === 'boolean';
}

function isCommand(value: unknown): value is PurchaseRecordCommand {
  return isRecord(value) && value.type === 'record' && isText(value.taskId) && isVersion(value.version)
    && isTime(value.quantity) && value.quantity <= 1_000_000
    && (value.unitPriceMinor === null || isTime(value.unitPriceMinor))
    && typeof value.note === 'string' && typeof value.resultStatus === 'string' && purchaseResults.has(value.resultStatus);
}

function isSubmitted(value: unknown): value is SubmittedPurchase {
  return isRecord(value) && isText(value.id) && isTime(value.createdAt) && isCommand(value.command)
    && isDraft(value.draft) && value.command.taskId === value.draft.taskId;
}

function decode(value: string | null): unknown {
  try { return value === null ? null : JSON.parse(value); }
  catch { return null; }
}

function sameCommand(first: PurchaseRecordCommand, second: PurchaseRecordCommand): boolean {
  return first.taskId === second.taskId && first.version === second.version && first.quantity === second.quantity
    && first.unitPriceMinor === second.unitPriceMinor && first.note === second.note && first.resultStatus === second.resultStatus;
}

function draftInteger(raw: string) {
  const text = raw.normalize('NFKC').trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}

function draftMatchesCommand(draft: PurchaseDraft, command: PurchaseRecordCommand): boolean {
  return draft.taskId === command.taskId && draft.version === command.version
    && draftInteger(draft.quantity) === command.quantity && draft.note === command.note
    && (command.unitPriceMinor === null ? !draft.price.trim() : draftInteger(draft.price) === command.unitPriceMinor)
    && draft.cancelled === (command.resultStatus === 'cancelled');
}

function draftFromCommand(command: PurchaseRecordCommand, id: string, updatedAt: number): PurchaseDraft {
  return { id, stamp: id, taskId: command.taskId, updatedAt, version: command.version, quantity: String(command.quantity),
    price: command.unitPriceMinor === null ? '' : String(command.unitPriceMinor), note: command.note,
    cancelled: command.resultStatus === 'cancelled' };
}

/** Each edit and submit has its own key. Finishing a request can remove its draft without touching a later edit in another tab. */
export function createFieldPurchaseRecovery(scope: Scope, storage?: RecoveryStorage | null) {
  const prefix = 'stallrun:purchase-recovery:v1:' + encodeURIComponent(JSON.stringify([
    scope.projectRef, scope.userId, scope.teamId, scope.eventId,
  ])) + ':';
  const listeners = new Set<(change: JournalChange) => void>();
  const keyFor = (kind: 'attempt' | 'rejected' | 'failure' | 'draft', id: string) => prefix + kind + ':' + encodeURIComponent(id);
  const draftKey = (draft: PurchaseDraft) => keyFor('draft', draft.stamp);

  function useStorage<T>(work: (value: RecoveryStorage) => T): T {
    try {
      const current = storage === undefined ? window.localStorage : storage;
      if (!current) throw new FieldPurchaseStorageError();
      return work(current);
    } catch (error) {
      if (error instanceof FieldPurchasePendingError || error instanceof FieldPurchaseStorageError) throw error;
      throw new FieldPurchaseStorageError();
    }
  }

  function changed(change: JournalChange = 'updated') { for (const listener of listeners) listener(change); }

  function entries(current: RecoveryStorage, kind: 'attempt' | 'draft') {
    const matched: { key: string; value: unknown }[] = [];
    const start = prefix + kind + ':';
    for (let index = 0; index < current.length; index++) {
      const key = current.key(index);
      if (key?.startsWith(start)) matched.push({ key, value: decode(current.getItem(key)) });
    }
    return matched;
  }

  function readAttempts(current: RecoveryStorage): PurchaseAttempt[] {
    return entries(current, 'attempt').flatMap(({ key, value: row }): PurchaseAttempt[] => {
      if (!isSubmitted(row) || key !== keyFor('attempt', row.id)) return [];
      const rejection = current.getItem(keyFor('rejected', row.id));
      if (rejection !== null) return [{ ...row, status: 'rejected', error: rejection }];
      const failure = decode(current.getItem(keyFor('failure', row.id)));
      return [{ ...row, status: 'pending', ...(isRecord(failure) && isText(failure.message) && isTime(failure.failedAt)
        ? { error: failure.message, failedAt: failure.failedAt } : {}) }];
    }).sort((first, second) => first.createdAt - second.createdAt || first.id.localeCompare(second.id));
  }

  function attempts() { return useStorage(readAttempts); }

  function drafts(taskId?: string): PurchaseDraft[] {
    return useStorage(current => {
      const saved = entries(current, 'draft').flatMap(({ key, value: draft }) =>
        isDraft(draft) && key === draftKey(draft) && (taskId === undefined || draft.taskId === taskId) ? [draft] : []);
      const savedStamps = new Set(saved.map(draft => draft.stamp));
      const submittedTasks = new Set<string>();
      for (const attempt of readAttempts(current).reverse()) {
        const draft = attempt.draft;
        if ((taskId !== undefined && draft.taskId !== taskId) || submittedTasks.has(draft.taskId)) continue;
        submittedTasks.add(draft.taskId);
        if (!savedStamps.has(draft.stamp)) saved.push(draft);
      }
      return saved.sort((first, second) => second.updatedAt - first.updatedAt || second.stamp.localeCompare(first.stamp));
    });
  }

  function saveDraft(taskId: string, draftId: string, input: PurchaseDraftInput, previous?: PurchaseDraft): PurchaseDraft {
    const draft = { ...input, taskId, id: draftId, stamp: operationId(),
      updatedAt: Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1) };
    useStorage(current => {
      current.setItem(draftKey(draft), JSON.stringify(draft));
      if (previous?.taskId === taskId) current.removeItem(draftKey(previous));
    });
    changed();
    return draft;
  }

  function discardDraft(draft: PurchaseDraft) {
    useStorage(current => current.removeItem(draftKey(draft)));
    changed();
  }

  function queue(command: PurchaseRecordCommand, draft?: PurchaseDraft, preferredId?: string): PurchaseAttempt {
    const attempt = useStorage(current => {
      const existing = readAttempts(current).find(row => row.status === 'pending' && row.command.taskId === command.taskId);
      if (existing) {
        if (sameCommand(existing.command, command)) return existing;
        throw new FieldPurchasePendingError();
      }
      const id = preferredId ?? operationId();
      const createdAt = Math.max(Date.now(), (draft?.updatedAt ?? 0) + 1);
      if (current.getItem(keyFor('attempt', id)) !== null) throw new FieldPurchasePendingError();
      const row = { id, createdAt, command: structuredClone(command),
        draft: draft && draftMatchesCommand(draft, command) ? { ...draft } : draftFromCommand(command, id, createdAt) };
      current.setItem(keyFor('attempt', id), JSON.stringify(row));
      return { ...row, status: 'pending' as const };
    });
    changed('queued');
    return attempt;
  }

  function confirm(attempt: PurchaseAttempt) {
    useStorage(current => {
      const key = keyFor('attempt', attempt.id);
      const saved = decode(current.getItem(key));
      if (!isSubmitted(saved) || !sameCommand(saved.command, attempt.command)) return;
      current.removeItem(draftKey(saved.draft));
      current.removeItem(key);
      current.removeItem(keyFor('rejected', saved.id));
      current.removeItem(keyFor('failure', saved.id));
    });
    changed();
  }

  function reject(attempt: PurchaseAttempt, message: string) {
    useStorage(current => {
      const saved = decode(current.getItem(keyFor('attempt', attempt.id)));
      if (!isSubmitted(saved) || !sameCommand(saved.command, attempt.command)) return;
      current.setItem(keyFor('rejected', saved.id), message);
      current.removeItem(keyFor('failure', saved.id));
    });
    changed();
  }

  function fail(attempt: PurchaseAttempt, message: string) {
    useStorage(current => {
      const saved = decode(current.getItem(keyFor('attempt', attempt.id)));
      if (!isSubmitted(saved) || !sameCommand(saved.command, attempt.command)
        || current.getItem(keyFor('rejected', saved.id)) !== null) return;
      const failure: ReplayFailure = { message, failedAt: Date.now() };
      current.setItem(keyFor('failure', saved.id), JSON.stringify(failure));
    });
    changed();
  }

  function discardRejected(attempt: PurchaseAttempt) {
    useStorage(current => {
      const rejected = keyFor('rejected', attempt.id);
      if (current.getItem(rejected) === null) return;
      current.removeItem(keyFor('attempt', attempt.id));
      current.removeItem(rejected);
      current.removeItem(keyFor('failure', attempt.id));
    });
    changed();
  }

  function subscribe(listener: (change: JournalChange) => void) {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) {
        listener(event.key?.startsWith(prefix + 'attempt:') && event.newValue !== null ? 'queued' : 'updated');
      }
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  }

  async function withReplayLock<T>(work: () => Promise<T>, taskId?: string): Promise<T | undefined> {
    const key = prefix + 'replay' + (taskId === undefined ? '' : ':' + encodeURIComponent(taskId));
    if (localReplay.has(key)) return;
    localReplay.add(key);
    try {
      const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
      if (locks) return await locks.request(key, { ifAvailable: true }, lock => lock ? work() : undefined);
      return await work();
    } finally { localReplay.delete(key); }
  }

  return { drafts, attempts, saveDraft, discardDraft, queue, confirm, reject, fail, discardRejected, subscribe, withReplayLock };
}

export type FieldPurchaseRecovery = ReturnType<typeof createFieldPurchaseRecovery>;
