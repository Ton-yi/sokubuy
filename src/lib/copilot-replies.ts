import type { CopilotMessage, CopilotProposal } from './ai-copilot.ts';
import type { DemandPriority, EventPriorityMode } from '../domain/priority.ts';

/** Keep a paid answer while retrying its independent, idempotent database write. */
export function createReplyAttempt<T, R>(infer: () => Promise<T>, save: (answer: T) => Promise<R>) {
  let answer: Promise<T> | undefined;
  let pending: Promise<R> | undefined;
  return function submit(): Promise<R> {
    answer ??= infer().catch(error => { answer = undefined; throw error; });
    pending ??= answer.then(save).catch(error => { pending = undefined; throw error; });
    return pending;
  };
}

export function resolveReplySource(rows: readonly CopilotMessage[], message: CopilotMessage) {
  if (message.sourceMessageId) {
    return rows.find(row => row.threadId === message.threadId && row.role === 'user' && row.id === message.sourceMessageId);
  }
  // Pre-migration histories have no correlation IDs. Only infer a single unambiguous pair.
  const index = rows.indexOf(message);
  if (index !== 1 || rows[0]?.role !== 'user' || rows[0].threadId !== message.threadId) return undefined;
  return rows.length === 2 ? rows[0] : undefined;
}

export function pendingReplyGroup(rows: readonly CopilotMessage[], message: CopilotMessage) {
  return message.sourceMessageId ? rows.filter(row => row.threadId === message.threadId
    && row.sourceMessageId === message.sourceMessageId && row.role === 'assistant'
    && row.proposal && row.proposalStatus === 'pending') : [];
}

export function priorityForMode(priority: DemandPriority, mode?: EventPriorityMode): DemandPriority {
  if (mode === 'off') return 'normal';
  if (mode === 'three_tier') {
    if (priority === 'must') return 'high';
    if (priority === 'casual') return 'low';
  }
  return priority;
}

/** A fresh workspace role takes precedence over the snapshot on a saved card. */
export function proposalTarget(draft: CopilotProposal, events: readonly {
  id: string; teamId: string; canManage?: boolean; priorityMode?: EventPriorityMode;
}[]) {
  const id = draft.eventId ?? draft.previewEventId;
  const event = events.find(item => item.id === id && item.teamId === draft.teamId);
  const join = Boolean(!event && draft.previewEventId && draft.canJoinToWrite
    && draft.targetEventAccess === 'unjoined_team_event');
  const writable = Boolean(id && (event ? event.canManage === true :
    draft.eventId && draft.canManageEvent === true && draft.targetEventAccess !== 'readonly_member'
    && draft.targetEventAccess !== 'unjoined_team_event'));
  return { id, join, writable, priorityMode: event?.priorityMode ?? draft.priorityMode };
}
