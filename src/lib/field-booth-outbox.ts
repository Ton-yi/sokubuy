import type { FieldBoothTodo } from './field-booth-todos.ts';
import type { BoothPurchaseDraft } from './field-booth-purchase.ts';
import type { FieldTaskState } from './field-operations.ts';
import { operationId } from './id.ts';

type BoothAttempt = {
  key: string; scope: string; id: string; groupId: string; rows: FieldBoothTodo['rows'];
  states: Map<string, FieldTaskState>; rejected?: string; error?: string;
};

// Purchases already on devices have no kind field.
export type BoothPurchaseAttempt = BoothAttempt & { kind?: 'purchase'; draft: BoothPurchaseDraft };
export type BoothCompletionAttempt = BoothAttempt & {
  kind: 'completion';
  target: boolean;     // Immutable RPC input once a worker can have started sending it.
  completed: boolean;  // The latest explicit user choice, including while that RPC is in flight.
  sent?: boolean;
  acknowledged?: boolean; // Keep projecting this result until the read model catches up.
  baseRevision?: string;
};
export type BoothOutboxEntry = BoothCompletionAttempt | BoothPurchaseAttempt;
export class BoothOutboxConflict extends Error {}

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
    if ([...states.values()].every(row => (row.executionStatus === 'done') === next.completed)) {
      return previous.target === next.completed ? previous : undefined;
    }
    return { ...next, rows: newerRoster ? next.rows : previous.rows, states, sent: false, acknowledged: false };
  }
  if (previous.completed === next.completed) return previous;
  if (previous.sent) return { ...previous, completed: next.completed };

  // Before the first send we can cancel a round trip only if every original
  // row is already in the requested state. Mixed booths still need an update.
  if ([...previous.states.values()].every(state => (state.executionStatus === 'done') === next.completed)) return undefined;
  return { ...previous, id: next.id, target: next.completed, completed: next.completed };
}

function statesAfterCompletion(previous: BoothCompletionAttempt) {
  const states = new Map(previous.states);
  for (const [id, state] of states) {
    if ((state.executionStatus === 'done') !== previous.target) {
      states.set(id, { ...state, version: (BigInt(state.version) + 1n).toString(), executionStatus: previous.target ? 'done' : 'assigned' });
    }
  }
  return states;
}

export function afterBoothCompletion(previous: BoothCompletionAttempt): BoothCompletionAttempt | undefined {
  if (previous.target === previous.completed) return undefined;
  // The server checks the *whole* roster and advances precisely the rows changed.
  const states = statesAfterCompletion(previous);
  return { ...previous, id: operationId(), states, target: previous.completed, sent: false, acknowledged: false, error: undefined };
}

export function boothCompletionMemberReflected(attempt: Pick<BoothCompletionAttempt, 'target' | 'states'>, current: FieldTaskState) {
  const before = attempt.states.get(current.taskId);
  if (!before || !/^[1-9]\d*$/.test(current.version)) return false;
  const advanced = (before.executionStatus === 'done') !== attempt.target;
  const expected = BigInt(before.version) + (advanced ? 1n : 0n);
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
