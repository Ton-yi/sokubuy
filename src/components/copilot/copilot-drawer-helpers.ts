import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceMessageKey } from '../../i18n/workspace.ts';
import {
  appendCopilotMessage,
  appendCopilotReply,
  appendCopilotReplyBatch,
  type CopilotAttachment,
  type CopilotInvokeResult,
  type CopilotMessage,
  type CopilotProposal,
} from '../../lib/ai-copilot.ts';
import { packProposalsForStorage } from '../../lib/ai-copilot-batch.ts';
import { isOptimisticCopilotMessage } from '../../lib/copilot-batch-runner.ts';
import { resolveReplySource } from '../../lib/copilot-replies.ts';

export const QUICK_ASKS = ['copilotQuickAsk1', 'copilotQuickAsk2', 'copilotQuickAsk3'] as const;
export const OTHER_OPEN_LAYERS = 'dialog[open], [role="dialog"][data-open], [role="menu"][data-open]';
export const CHAT_EXT_RE = /\.(?:txt|html?|json)$/i;
export const SEND_ERRORS: Readonly<Record<string, WorkspaceMessageKey>> = {
  JOIN_REQUIRED: 'copilotJoinRequired',
  TEAM_REQUIRED: 'copilotTeamRequired',
  RATE_LIMITED: 'copilotRateLimited',
  QUOTA_EXCEEDED: 'copilotErrQuota',
  REFUND_PENDING: 'copilotRefundPending',
  FORBIDDEN: 'copilotErrForbidden',
  UNAVAILABLE: 'copilotErrUnavailable',
  PAYLOAD_TOO_LARGE: 'copilotTooLarge',
  COPILOT_APPEND_FAILED: 'copilotSaveReplyFailed',
};

export const matchesMedia = (query: string) => typeof window !== 'undefined' && Boolean(window.matchMedia?.(query).matches);
export const isCompactViewport = () => matchesMedia('(max-width: 859.98px)');
export const hasFinePointer = () => matchesMedia('(hover: hover) and (pointer: fine)');
export const errorCode = (cause: unknown) => (cause instanceof Error ? cause.message : '');
export const NON_RETRYABLE_SEND_ERRORS = new Set(['JOIN_REQUIRED', 'TEAM_REQUIRED', 'REFUND_PENDING']);
export const isConflictError = (cause: unknown) =>
  (cause as { code?: unknown } | null)?.code === 'PT409'
  || (cause instanceof Error && cause.message === 'PROPOSAL_CONFLICT');
/** Matches an abort by name, directly or as the wrapped `cause`. It does not say who aborted: check the signal for that. */
export function isAbortError(cause: unknown): boolean {
  const rec = cause as { name?: unknown; cause?: unknown } | null | undefined;
  if (rec?.name === 'AbortError') return true;
  return (rec?.cause as { name?: unknown } | null | undefined)?.name === 'AbortError';
}
export const isProposalBlockedForBatch = (draft: CopilotProposal) => Boolean(
  draft.previewEventId
  || draft.targetEventAccess === 'unjoined_team_event'
  || draft.eventAccessStatus === 'unjoined_joinable'
  || draft.eventAccessStatus === 'unjoined_passphrase',
);
export function resolveAssignedAttachments(
  source: readonly CopilotAttachment[],
  indices?: readonly number[],
): readonly CopilotAttachment[] {
  return indices ? indices.flatMap(index => (source[index] ? [source[index]!] : [])) : source;
}

function isLegacyAttachmentLimitError(cause: unknown): boolean {
  const rec = cause as { code?: unknown; message?: unknown } | null;
  if (rec?.code === '23514' || rec?.code === '22023') return true;
  const msg = typeof rec?.message === 'string' ? rec.message : '';
  return /invalid copilot message payload|attachments|check constraint|too many|23514|22023/i.test(msg);
}

function isMissingReplyRpcError(cause: unknown): boolean {
  const root = (cause as { cause?: unknown } | null)?.cause ?? cause;
  const rec = root as { code?: unknown; message?: unknown } | null;
  if (rec?.code === 'PGRST202' || rec?.code === '42883') return true;
  const msg = typeof rec?.message === 'string' ? rec.message : '';
  return /ai_copilot_append_reply(?:_batch)?|could not find the function|does not exist/i.test(msg);
}

/**
 * Persist an assistant reply using `ai_copilot_append_reply` (one linked row per proposal, idempotent per turn),
 * falling back to legacy `ai_copilot_append_message` only on an un-migrated database.
 */
export async function appendCopilotReplyCompat(
  client: SupabaseClient,
  userId: string,
  threadId: string,
  sourceMessageId: string,
  answer: CopilotInvokeResult,
): Promise<CopilotMessage[]> {
  try {
    return await appendCopilotReply(client, userId, threadId, sourceMessageId, answer);
  } catch (cause) {
    if (!isMissingReplyRpcError(cause)) throw cause;
    const list = answer.proposals.length > 0 ? answer.proposals : (answer.proposal ? [answer.proposal] : []);
    const storedProposal = packProposalsForStorage(list);
    const saved = await appendCopilotMessage(client, userId, {
      threadId, role: 'assistant', content: answer.reply, navActions: answer.navActions,
      proposal: storedProposal, proposalStatus: storedProposal ? 'pending' : null,
    });
    return [{ ...saved, ...(list.length > 0 ? { proposals: list, proposal: list[0]! } : {}) }];
  }
}

/**
 * Persist one batch of a multi-batch reply using `ai_copilot_append_reply_batch`. On a database without that RPC,
 * batch 0 uses the single-reply path and later batches become plain assistant rows linked to the source locally.
 */
export async function appendCopilotReplyBatchCompat(
  client: SupabaseClient,
  userId: string,
  threadId: string,
  sourceMessageId: string,
  batchIndex: number,
  totalBatches: number,
  answer: CopilotInvokeResult,
): Promise<CopilotMessage[]> {
  if (totalBatches <= 1) return appendCopilotReplyCompat(client, userId, threadId, sourceMessageId, answer);
  try {
    return await appendCopilotReplyBatch(client, userId, threadId, sourceMessageId, batchIndex, answer);
  } catch (cause) {
    if (!isMissingReplyRpcError(cause)) throw cause;
    if (batchIndex === 0) return appendCopilotReplyCompat(client, userId, threadId, sourceMessageId, answer);
    const list = answer.proposals.length > 0 ? answer.proposals : (answer.proposal ? [answer.proposal] : []);
    const storedProposal = packProposalsForStorage(list);
    const saved = await appendCopilotMessage(client, userId, {
      threadId, role: 'assistant', content: answer.reply, navActions: answer.navActions,
      proposal: storedProposal, proposalStatus: storedProposal ? 'pending' : null,
    });
    return [{ ...saved, sourceMessageId, ...(list.length > 0 ? { proposals: list, proposal: list[0]! } : {}) }];
  }
}

/** Replace a batch's optimistic rows with its saved rows in the same position, without duplicating rows a sync already loaded. */
export function swapOptimisticRows(
  current: readonly CopilotMessage[],
  optimisticIds: ReadonlySet<string>,
  persisted: readonly CopilotMessage[],
): CopilotMessage[] {
  const at = current.findIndex(row => optimisticIds.has(row.id));
  const loaded = new Map(current.map(row => [row.id, row] as const));
  if (at < 0) return [...current, ...persisted.filter(row => !loaded.has(row.id))];
  const savedIds = new Set(persisted.map(row => row.id));
  const keep = (row: CopilotMessage) => !optimisticIds.has(row.id) && !savedIds.has(row.id);
  return [
    ...current.slice(0, at).filter(keep),
    ...persisted.map(row => loaded.get(row.id) ?? row),
    ...current.slice(at).filter(keep),
  ];
}

/**
 * Confirming a card can sync the thread while later batches are still running. Keep unsaved optimistic rows, and during
 * a run also the newest rows the fetched snapshot predates.
 */
export function mergeSyncedRows(
  rows: CopilotMessage[],
  current: readonly CopilotMessage[],
  threadId: string | null,
  running: boolean,
): CopilotMessage[] {
  const ids = new Set(rows.map(row => row.id));
  const lastKnown = current.reduce((last, row, index) => (ids.has(row.id) ? index : last), -1);
  const carried = current.filter((row, index) => row.threadId === threadId && !ids.has(row.id)
    && (isOptimisticCopilotMessage(row) || (running && index > lastKnown)));
  return carried.length > 0 ? [...rows, ...carried] : rows;
}

/**
 * Persist a user message with up to 8 images, gracefully splitting into 2 rows ONLY when a pre-Wave-H
 * hosted DB rejects > 4 attachments with a CHECK/payload error.
 */
export async function appendCopilotUserMessageCompat(
  client: SupabaseClient,
  userId: string,
  input: { threadId: string; content: string; attachments: CopilotAttachment[] },
): Promise<CopilotMessage & { threadTitle?: string }> {
  try {
    return await appendCopilotMessage(client, userId, { ...input, role: 'user' });
  } catch (cause) {
    if (input.attachments.length <= 4 || !isLegacyAttachmentLimitError(cause)) throw cause;
    const first = await appendCopilotMessage(client, userId, {
      threadId: input.threadId,
      role: 'user',
      content: input.content,
      attachments: input.attachments.slice(0, 4),
    });
    try {
      const overflow = await appendCopilotMessage(client, userId, {
        threadId: input.threadId,
        role: 'user',
        content: '',
        attachments: input.attachments.slice(4),
      });
      return { ...first, attachments: [...first.attachments, ...overflow.attachments] };
    } catch {
      // First row is already persisted; avoid throwing so the caller never duplicates Row 1 on retry.
      return first;
    }
  }
}

/**
 * Resolve source attachments & local files for an assistant proposal message.
 * Prefers server-correlated `sourceMessageId` / `sourceAttachments`, falling back to merging consecutive
 * legacy user attachment continuation rows.
 */
export function resolveProposalSourceContext(
  messages: readonly CopilotMessage[],
  assistantIndex: number,
  localFilesByMessageId: ReadonlyMap<string, File[]>,
): { attachments: CopilotAttachment[]; files: File[] | undefined } {
  const msg = messages[assistantIndex];
  if (msg?.sourceMessageId) {
    const linked = resolveReplySource(messages, msg);
    const attachments = linked?.attachments.length ? linked.attachments : (msg.sourceAttachments ?? []);
    const files = localFilesByMessageId.get(msg.sourceMessageId);
    return { attachments, files: files && files.length > 0 ? files : undefined };
  }
  const userRun: CopilotMessage[] = [];
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const item = messages[i]!;
    if (item.role !== 'user') {
      if (userRun.length > 0) break;
      continue;
    }
    userRun.unshift(item);
    // Stop once we reach a user message with text (any empty-content rows after it were continuation attachments).
    if (item.content.trim().length > 0) break;
  }
  if (userRun.length === 0) return { attachments: msg?.sourceAttachments ?? [], files: undefined };
  const attachments = userRun.flatMap(m => m.attachments);
  const files = userRun.flatMap(m => localFilesByMessageId.get(m.id) ?? []);
  return { attachments, files: files.length > 0 ? files : undefined };
}
