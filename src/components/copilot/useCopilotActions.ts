import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  updateCopilotProposalStatus, type CopilotMessage, type CopilotExecutedResult, type CopilotProposal,
} from '../../lib/ai-copilot.ts';
import { confirmCopilotBatchAtomically, confirmCopilotProposalAtomically } from '../../lib/ai-copilot-exec.ts';
import { resolveReplySource } from '../../lib/copilot-replies.ts';
import { joinCopilotTarget } from '../../lib/copilot-join.ts';
import type { DraftReader } from './CopilotProposalCard.tsx';

type Options = {
  client: SupabaseClient;
  userId: string;
  messages: CopilotMessage[];
  setMessages: Dispatch<SetStateAction<CopilotMessage[]>>;
  sync: (threadId: string) => Promise<void>;
  onTasksMutated?: (result: CopilotExecutedResult) => void;
  proposalErrorText: (cause: unknown) => string;
};

export function useCopilotActions({ client, userId, messages, setMessages, sync, onTasksMutated, proposalErrorText }: Options) {
  const readers = useRef(new Map<string, DraftReader>());
  const committing = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  function attachments(row: CopilotMessage) {
    return resolveReplySource(messages, row)?.attachments ?? row.sourceAttachments ?? [];
  }
  function input(row: CopilotMessage, proposal: CopilotProposal, attachCatalogImages: boolean) {
    return { client, userId, messageId: row.id, sourceAttachments: attachments(row), proposal, attachCatalogImages };
  }
  function patch(id: string, proposalStatus: CopilotMessage['proposalStatus'], executedResult: CopilotExecutedResult | null) {
    setMessages(prev => prev.map(row => row.id === id ? { ...row, proposalStatus, executedResult } : row));
  }
  async function run(row: CopilotMessage, action: () => Promise<void>) {
    if (committing.current) return;
    committing.current = true;
    setBusyId(row.id);
    setError(null);
    try {
      await action();
    } catch (cause) {
      const conflict = (cause as { code?: string })?.code === 'PT409'
        || (cause instanceof Error && cause.message === 'PROPOSAL_CONFLICT');
      setError({ id: row.id, text: proposalErrorText(conflict ? new Error('PROPOSAL_CONFLICT') : cause) });
      if (conflict) await sync(row.threadId);
    } finally {
      committing.current = false;
      setBusyId(null);
    }
  }

  const confirm = (row: CopilotMessage, edited: CopilotProposal, attach: boolean) => run(row, async () => {
    const proposal = edited.previewEventId ? await joinCopilotTarget(client, userId, edited) : edited;
    const outcome = await confirmCopilotProposalAtomically(input(row, proposal, attach));
    if (outcome.status === 'in_progress') throw new Error('PROPOSAL_CONFLICT');
    patch(row.id, outcome.status === 'already_resolved' ? outcome.proposalStatus : 'executed', outcome.executedResult);
    if (outcome.executedResult) onTasksMutated?.(outcome.executedResult);
  });
  const confirmBatch = (rows: CopilotMessage[]) => run(rows[rows.length - 1], async () => {
    const drafts = rows.map(row => readers.current.get(row.id)?.());
    if (drafts.some(draft => !draft)) return;
    if (drafts.some(draft => draft?.proposal.previewEventId)) throw new Error('BATCH_JOIN_REQUIRED');
    const results = await confirmCopilotBatchAtomically(rows.map((row, i) =>
      input(row, drafts[i]!.proposal, drafts[i]!.attachCatalogImages)));
    const affected = new Map<string, CopilotExecutedResult>();
    for (const { id, executedResult } of results) {
      patch(id, 'executed', executedResult);
      affected.set(executedResult.eventId, executedResult);
    }
    affected.forEach(result => onTasksMutated?.(result));
  });
  const dismiss = (row: CopilotMessage) => run(row, async () => {
    const result = await updateCopilotProposalStatus(client, userId, row.id, 'dismissed', null);
    patch(row.id, result.proposalStatus, result.executedResult);
  });
  return { readers, busyId, committing, error, attachments, confirm, confirmBatch, dismiss };
}
