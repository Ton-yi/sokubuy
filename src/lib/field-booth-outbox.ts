import type { FieldBoothTodo } from './field-booth-todos.ts';
import type { BoothPurchaseDraft, BoothPurchasePreparedPayload } from './field-booth-purchase.ts';
import type { FieldTaskState } from './field-operations.ts';
import { operationId } from './id.ts';

type BoothAttempt = {
  key: string; scope: string; id: string; groupId: string; rows: FieldBoothTodo['rows'];
  states: Map<string, FieldTaskState>; rejected?: string; error?: string;
  /** Local wall-clock ms when this unsynced attempt first entered the outbox. */
  queuedAt?: number;
};

// Purchases already on devices have no kind field.
export type BoothPurchaseAttempt = BoothAttempt & { kind?: 'purchase'; draft: BoothPurchaseDraft; preparedPayload?: BoothPurchasePreparedPayload };
export type BoothCompletionAttempt = BoothAttempt & {
  kind: 'completion';
  target: boolean;     // Immutable RPC input once a worker can have started sending it.
  recordPurchase?: boolean; // Missing on older offline commands that only toggled progress.
  nextRecordPurchase?: boolean; // Intent of the follow-up while the immutable target is in flight.
  replayOperationId?: string; // Original RPC when an in-flight legacy row moves out of reach of older workers.
  completed: boolean;  // The latest explicit user choice, including while that RPC is in flight.
  sent?: boolean;
  acknowledged?: boolean; // Keep projecting this result until the read model catches up.
  confirmedVersions?: Record<string, string>;
  baseRevision?: string;
};
export type BoothOutboxEntry = BoothCompletionAttempt | BoothPurchaseAttempt;
export class BoothOutboxConflict extends Error {}

export function completionAction(attempt: Pick<BoothCompletionAttempt, 'target' | 'recordPurchase'>) {
  return attempt.target && attempt.recordPurchase === true
    ? { type: 'complete_purchase' as const, completed: true as const }
    : { type: 'completion' as const, completed: attempt.target };
}

export function hasCompletedPurchase(state?: FieldTaskState) {
  return state?.executionStatus === 'done' && Boolean(state.purchase || state.boothPurchase?.pendingAllocation);
}

export async function checkBoothPurchaseDraft(rows: readonly { taskId: string }[], taskQueue: ReadonlyMap<string, unknown>,
  readDraft: () => Promise<unknown>) {
  if (rows.some(row => taskQueue.has(row.taskId))) throw new Error('请先核对该摊位已有的购买草稿或待同步记录。');
  let draft: unknown;
  try { draft = await readDraft(); }
  catch (cause) { throw new Error('无法核对本机购买草稿，请先打开购买区确认。', { cause }); }
  if (draft) throw new Error('这个摊位有未提交的购买草稿，请先在购买区核对后保存。');
}

function alreadyAtTarget(state: FieldTaskState, next: BoothCompletionAttempt) {
  return next.completed && next.recordPurchase ? hasCompletedPurchase(state) : (state.executionStatus === 'done') === next.completed;
}

export function enqueueBoothPurchase(previous: BoothOutboxEntry | undefined, next: BoothPurchaseAttempt, replacing?: string) {
  if (previous?.kind === 'completion') throw new BoothOutboxConflict('请先等待这个摊位的完成状态同步，或核对已退回的状态。');
  if (previous?.id === next.id) return previous;
  if (previous && (!previous.rejected || previous.id !== replacing)) {
    throw new BoothOutboxConflict('这个摊位已有待同步或待核对的购买记录。');
  }
  return next;
}

export function enqueueBoothCompletion(previous: BoothOutboxEntry | undefined, next: BoothCompletionAttempt, replacing?: string) {
  if (replacing && (!previous?.rejected || previous.id !== replacing)) throw new BoothOutboxConflict('完成状态已在其他页面更新，请重新核对。');
  if (!previous) return next;
  if (previous.kind !== 'completion') throw new BoothOutboxConflict('请先等待这个摊位的购买记录同步，或核对已退回的记录。');
  if (previous.rejected) {
    if (previous.id !== replacing || next.id === previous.id) throw new BoothOutboxConflict('这个摊位的完成状态有更新，请先核对。');
    return next;
  }
  if (previous.acknowledged) {
    const confirmed = statesAfterCompletion(previous);
    const newerRoster = next.baseRevision && previous.baseRevision && BigInt(next.baseRevision) > BigInt(previous.baseRevision);
    const states = newerRoster ? new Map(next.states) : confirmed;
    for (const [id, observed] of next.states) {
      const expected = confirmed.get(id);
      if (!expected && !newerRoster) continue;
      states.set(id, expected && BigInt(expected.version) >= BigInt(observed.version) ? expected : observed);
    }
    if ([...states.values()].every(row => alreadyAtTarget(row, next))) {
      return previous.target === next.completed ? previous : undefined;
    }
    return { ...next, rows: newerRoster ? next.rows : previous.rows, states, sent: false, acknowledged: false };
  }
  const addsPurchaseIntent = next.completed && next.recordPurchase && !(previous.nextRecordPurchase ?? previous.recordPurchase);
  if (previous.completed === next.completed && !addsPurchaseIntent) return previous;
  const queuedAt = previous.queuedAt ?? next.queuedAt;
  if (previous.sent) {
    // Fence an older worker's pending acknowledge by changing the local ID, while
    // preserving the operation ID for idempotent replay of its actual RPC.
    const move = next.recordPurchase && previous.scope !== next.scope;
    return { ...previous, ...(move && { scope: next.scope, id: next.id, replayOperationId: previous.replayOperationId ?? previous.id }),
      completed: next.completed, nextRecordPurchase: next.recordPurchase, queuedAt };
  }

  // Before the first send we can cancel a round trip only if every original
  // row is already in the requested state. Mixed booths still need an update.
  if ([...previous.states.values()].every(state => alreadyAtTarget(state, next))) return undefined;
  return { ...previous, id: next.id, scope: next.scope, target: next.completed, completed: next.completed, recordPurchase: next.recordPurchase, queuedAt };
}

function completionVersion(before: FieldTaskState, target: boolean, confirmed?: string) {
  if (typeof confirmed === 'string' && /^[1-9]\d*$/.test(confirmed)) return confirmed;
  return (before.executionStatus === 'done') === target ? before.version : (BigInt(before.version) + 1n).toString();
}

function statesAfterCompletion(previous: BoothCompletionAttempt, confirmedVersions = previous.confirmedVersions) {
  const states = new Map(previous.states);
  for (const [id, state] of states) {
    const version = completionVersion(state, previous.target, confirmedVersions?.[id]);
    const changed = (state.executionStatus === 'done') !== previous.target;
    if (changed || version !== state.version) {
      const executionStatus = changed ? (previous.target ? 'done' : 'assigned') : state.executionStatus;
      states.set(id, { ...state, version, executionStatus });
    }
  }
  return states;
}

export function afterBoothCompletion(previous: BoothCompletionAttempt, confirmedVersions?: Record<string, string>): BoothCompletionAttempt | undefined {
  if (previous.target === previous.completed && !(previous.completed && previous.nextRecordPurchase && !previous.recordPurchase)) return undefined;
  const states = statesAfterCompletion(previous, confirmedVersions);
  return { ...previous, id: operationId(), replayOperationId: undefined, states, target: previous.completed, recordPurchase: previous.nextRecordPurchase,
    nextRecordPurchase: undefined, sent: false, acknowledged: false, confirmedVersions: undefined, error: undefined };
}

export function boothCompletionMemberReflected(attempt: Pick<BoothCompletionAttempt, 'target' | 'states' | 'confirmedVersions'>, current: FieldTaskState) {
  const before = attempt.states.get(current.taskId);
  if (!before || !/^[1-9]\d*$/.test(current.version)) return false;
  const expected = BigInt(completionVersion(before, attempt.target, attempt.confirmedVersions?.[current.taskId]));
  const version = BigInt(current.version);
  return version > expected || (version === expected && (current.executionStatus === 'done') === attempt.target);
}

export function boothCompletionReflected(attempt: BoothCompletionAttempt, observed: ReadonlyMap<string, FieldTaskState>, revision?: string) {
  return [...attempt.states.keys()].every(id => {
    const current = observed.get(id);
    if (current) return boothCompletionMemberReflected(attempt, current);
    return !!attempt.baseRevision && !!revision && /^\d+$/.test(revision) && BigInt(revision) > BigInt(attempt.baseRevision);
  });
}
