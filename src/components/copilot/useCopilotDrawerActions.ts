import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { confirmCopilotProposalBatch, type BatchProposalEntryInput } from '../../lib/ai-copilot-batch.ts';
import { confirmCopilotBatchAtomically, confirmCopilotProposalAtomically } from '../../lib/ai-copilot-exec.ts';
import {
  claimCopilotProposalExecution,
  releaseCopilotProposalClaim,
  updateCopilotProposalStatus,
  type CopilotExecutedResult,
  type CopilotMessage,
  type CopilotProposal,
} from '../../lib/ai-copilot.ts';
import {
  isConflictError,
  isProposalBlockedForBatch,
  resolveProposalSourceContext,
} from './copilot-drawer-helpers.ts';
import type { DraftReader } from './CopilotProposalCard.tsx';

/** `confirmCopilotBatchAtomically` accepts 2–8 drafts, while a multi-batch reply can link more. */
const MAX_ATOMIC_BATCH = 8;

export type CopilotSourceCtx = { attachments: CopilotMessage['attachments']; files: File[] | undefined };

type Options = {
  client: SupabaseClient;
  userId: string;
  messages: CopilotMessage[];
  setMessages: Dispatch<SetStateAction<CopilotMessage[]>>;
  localFilesRef: MutableRefObject<Map<string, File[]>>;
  executedRef: MutableRefObject<Map<string, Partial<CopilotMessage>>>;
  sync: (preferred: string | null) => Promise<void>;
  setBanner: Dispatch<SetStateAction<{ text: string; retry?: () => void } | null>>;
  onTasksMutated?: (result: CopilotExecutedResult) => void;
  t: (key: WorkspaceMessageKey, params?: Record<string, string | number>) => string;
  proposalErrorText: (cause: unknown) => string;
};

export function useCopilotDrawerActions({
  client, userId, messages, setMessages, localFilesRef, executedRef,
  sync, setBanner, onTasksMutated, t, proposalErrorText,
}: Options) {
  const [busyCards, setBusyCards] = useState<readonly string[]>([]);
  const [cardErrors, setCardErrors] = useState<Readonly<Record<string, string | null>>>({});
  const busyCardsRef = useRef(new Set<string>());
  const readersRef = useRef(new Map<string, DraftReader>());

  const patchMessage = (id: string, patch: Partial<CopilotMessage>) =>
    setMessages(prev => prev.map(item => (item.id === id ? { ...item, ...patch } : item)));

  async function runCardAction(msg: CopilotMessage, action: () => Promise<void>) {
    if (busyCardsRef.current.size > 0) return;
    busyCardsRef.current.add(msg.id);
    setBusyCards([msg.id]);
    setCardErrors(prev => ({ ...prev, [msg.id]: null }));
    try {
      await action();
    } catch (cause) {
      const conflict = isConflictError(cause);
      setCardErrors(prev => ({ ...prev, [msg.id]: proposalErrorText(conflict ? new Error('PROPOSAL_CONFLICT') : cause) }));
      if (conflict) void sync(msg.threadId);
    } finally {
      busyCardsRef.current.clear();
      setBusyCards([]);
    }
  }

  async function saveExecuted(id: string, thread: string, result: CopilotExecutedResult) {
    let claimToken: string | null = null;
    try {
      // Legacy packed multi-booth messages require an active claim lease for receipt-less finalization.
      const claim = await claimCopilotProposalExecution(client, userId, id, undefined, 90, { eventId: result.eventId });
      if (!claim.claimed) {
        if (claim.reason === 'already_resolved') {
          const patch: Partial<CopilotMessage> = { proposalStatus: claim.proposalStatus, executedResult: claim.executedResult };
          executedRef.current.set(id, patch);
          patchMessage(id, patch);
        } else {
          void sync(thread);
        }
        return;
      }
      claimToken = claim.claimToken;
      await updateCopilotProposalStatus(client, userId, id, 'executed', result);
      const patch: Partial<CopilotMessage> = { proposalStatus: 'executed', executedResult: result };
      executedRef.current.set(id, patch);
      patchMessage(id, patch);
    } catch (cause) {
      if (claimToken) await releaseCopilotProposalClaim(client, userId, id, claimToken);
      if (isConflictError(cause)) { void sync(thread); return; }
      setBanner({ text: t('copilotErrGeneric'), retry: () => void saveExecuted(id, thread, result) });
    }
  }

  const confirmCard = (msg: CopilotMessage, src: CopilotSourceCtx, edited: CopilotProposal, attachCatalogImages: boolean) =>
    runCardAction(msg, async () => {
      const outcome = await confirmCopilotProposalAtomically({
        client, userId, messageId: msg.id, proposal: edited,
        sourceFiles: src.files, sourceAttachments: src.attachments, attachCatalogImages,
      });
      if (outcome.status === 'already_resolved') {
        patchMessage(msg.id, { proposalStatus: outcome.proposalStatus, executedResult: outcome.executedResult });
        return;
      }
      if (outcome.status === 'in_progress') throw new Error('PROPOSAL_CONFLICT');
      const patch: Partial<CopilotMessage> = { proposal: edited, proposalStatus: 'executed', executedResult: outcome.executedResult };
      executedRef.current.set(msg.id, patch);
      patchMessage(msg.id, patch);
      onTasksMutated?.(outcome.executedResult);
    });

  const confirmLinkedGroup = (group: CopilotMessage[]) => runCardAction(group[group.length - 1]!, async () => {
    const drafts = group.map(row => readersRef.current.get(row.id)?.());
    if (drafts.some(draft => !draft)) return;
    if (drafts.some(draft => isProposalBlockedForBatch(draft!.proposal))) throw new Error('BATCH_JOIN_REQUIRED');
    const inputs = group.map((row, idx) => {
      const src = resolveProposalSourceContext(messages, messages.indexOf(row), localFilesRef.current);
      return {
        client, userId, messageId: row.id, proposal: drafts[idx]!.proposal,
        sourceFiles: src.files, sourceAttachments: src.attachments, attachCatalogImages: drafts[idx]!.attachCatalogImages,
      };
    });
    // Each slice is recorded as soon as it commits, so a later failure leaves only the unsaved cards pending.
    for (let offset = 0; offset < inputs.length; offset += MAX_ATOMIC_BATCH) {
      const slice = inputs.slice(offset, offset + MAX_ATOMIC_BATCH);
      if (slice.length === 1) await confirmGroupRemainder(slice[0]!);
      else await confirmGroupSlice(slice);
    }
  });

  async function confirmGroupSlice(slice: Parameters<typeof confirmCopilotBatchAtomically>[0]) {
    const results = await confirmCopilotBatchAtomically(slice);
    const affected = new Map<string, CopilotExecutedResult>();
    const byId = new Map(results.map(({ id, executedResult }) => [id, executedResult]));
    for (const [id, executedResult] of byId) {
      executedRef.current.set(id, { proposalStatus: 'executed', executedResult });
      affected.set(executedResult.eventId, executedResult);
    }
    setMessages(prev => prev.map(row => (byId.has(row.id) ? { ...row, proposalStatus: 'executed', executedResult: byId.get(row.id)! } : row)));
    affected.forEach(result => onTasksMutated?.(result));
  }

  /** The atomic batch needs at least two drafts, so a lone last one goes through the single-card path. */
  async function confirmGroupRemainder(input: Parameters<typeof confirmCopilotProposalAtomically>[0]) {
    const outcome = await confirmCopilotProposalAtomically(input);
    if (outcome.status === 'in_progress') throw new Error('PROPOSAL_CONFLICT');
    const patch: Partial<CopilotMessage> = outcome.status === 'already_resolved'
      ? { proposalStatus: outcome.proposalStatus, executedResult: outcome.executedResult }
      : { proposalStatus: 'executed', executedResult: outcome.executedResult };
    executedRef.current.set(input.messageId, patch);
    patchMessage(input.messageId, patch);
    if (outcome.status !== 'already_resolved') onTasksMutated?.(outcome.executedResult);
  }

  const confirmBatch = async (
    msg: CopilotMessage,
    src: CopilotSourceCtx,
    totalProposalCount: number,
    entries: readonly BatchProposalEntryInput[],
    alreadyExecuted: readonly CopilotExecutedResult[],
    remainingPendingAfter: number,
  ) => {
    const res = await confirmCopilotProposalBatch({
      client, userId, messageId: msg.id, totalProposalCount, remainingPendingAfter, entries,
      alreadyExecuted, sourceFiles: src.files, sourceAttachments: src.attachments,
    });
    if (res.inProgress) { setBanner({ text: t('copilotSyncing') }); void sync(msg.threadId); return res; }
    if (res.combinedResult) {
      if (res.messageFinalized) {
        const patch: Partial<CopilotMessage> = { proposalStatus: 'executed', executedResult: res.combinedResult };
        executedRef.current.set(msg.id, patch);
        patchMessage(msg.id, patch);
      }
      if (res.statusSaveError) setBanner({ text: t('copilotErrGeneric'), retry: () => void saveExecuted(msg.id, msg.threadId, res.combinedResult!) });
      onTasksMutated?.(res.combinedResult);
    }
    return res;
  };

  const dismissCard = (msg: CopilotMessage) => runCardAction(msg, async () => {
    const updated = await updateCopilotProposalStatus(client, userId, msg.id, 'dismissed', null);
    patchMessage(msg.id, { proposalStatus: updated.proposalStatus, executedResult: updated.executedResult });
  });

  return {
    busyCards,
    cardErrors,
    readersRef,
    saveExecuted,
    confirmCard,
    confirmLinkedGroup,
    confirmBatch,
    dismissCard,
  };
}
