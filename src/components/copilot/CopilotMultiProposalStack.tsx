import { useEffect, useRef, useState, type Ref } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Layers } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CopilotExecutedResult, CopilotProposal, CopilotProposalStatus } from '../../lib/ai-copilot.ts';
import { combineBatchExecutedResults, type BatchProposalConfirmResult, type BatchProposalEntryInput } from '../../lib/ai-copilot-batch.ts';
import { Button } from '../../ui/index.ts';
import type {
  CopilotJoinEventOutcome,
  CopilotJoinEventRequest,
  CopilotPreviewEventInfo,
} from './CopilotJoinGuidance.tsx';
import {
  CopilotProposalCard, type CopilotEventOption, type CopilotProposalCardProps, type DraftReader,
} from './CopilotProposalCard.tsx';
import './copilot-enhancements.css';

export type CopilotMultiProposalStackProps = {
  readerRef?: Ref<DraftReader>;
  /** Passed through for the live booth check; the cards also work without them. */
  client?: SupabaseClient;
  userId?: string;
  /** For a single proposal that belongs to a reply split over several messages. */
  defaultExpanded?: boolean;
  indexLabel?: string;
  proposals: readonly CopilotProposal[];
  status: CopilotProposalStatus;
  executedResult: CopilotExecutedResult | null;
  events: readonly CopilotEventOption[];
  previewEvent?: CopilotPreviewEventInfo | null;
  externalJoinedEvent?: CopilotEventOption | null;
  onJoinedPropagate?: (event: CopilotEventOption) => void;
  hasSourceImages: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirmSingle: (edited: CopilotProposal, attachCatalogImages: boolean) => Promise<void>;
  onConfirmBatch: (
    entries: readonly BatchProposalEntryInput[],
    alreadyExecuted: readonly CopilotExecutedResult[],
    remainingPendingAfter: number,
  ) => Promise<BatchProposalConfirmResult>;
  onFinalizePartialBatch?: (result: CopilotExecutedResult) => Promise<void>;
  onDismissAll: () => Promise<void>;
  onJoinEvent?: (request: CopilotJoinEventRequest) => Promise<CopilotJoinEventOutcome>;
  onOpenDemandImport?: (teamId: string, eventId: string) => void;
  formatError: (cause: unknown) => string;
};

type CardSlotState = {
  status: CopilotProposalStatus;
  executedResult: CopilotExecutedResult | null;
  error: string | null;
};

export function CopilotMultiProposalStack({
  readerRef,
  client,
  userId,
  defaultExpanded,
  indexLabel,
  proposals,
  status,
  executedResult,
  events,
  previewEvent = null,
  externalJoinedEvent = null,
  onJoinedPropagate,
  hasSourceImages,
  busy = false,
  error = null,
  onConfirmSingle,
  onConfirmBatch,
  onFinalizePartialBatch,
  onDismissAll,
  onJoinEvent,
  onOpenDemandImport,
  formatError,
}: CopilotMultiProposalStackProps) {
  const { t } = useWorkspaceMessages();
  const [slots, setSlots] = useState<CardSlotState[]>(() =>
    proposals.map(() => ({ status, executedResult: null, error: null })),
  );
  const [sharedJoinedEvent, setSharedJoinedEvent] = useState<CopilotEventOption | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [cardBusyIndex, setCardBusyIndex] = useState<number | null>(null);
  const draftsRef = useRef<Array<{ proposal: CopilotProposal; attachCatalog: boolean }>>(
    proposals.map(p => ({ proposal: p, attachCatalog: true })),
  );

  // Sync terminal message-level transitions (e.g. cloud sync resolved on another device). The message result covers
  // every saved booth at once, so it is shown once above the cards and never as the result of a single card.
  useEffect(() => {
    if (status !== 'pending') {
      setSlots(prev => prev.map(slot => (slot.status === 'pending' ? { ...slot, status, executedResult: null } : slot)));
    }
  }, [status]);

  if (proposals.length === 0) return null;
  if (proposals.length === 1) {
    return (
      <CopilotProposalCard
        readerRef={readerRef}
        client={client}
        userId={userId}
        defaultExpanded={defaultExpanded}
        indexLabel={indexLabel}
        proposal={proposals[0]!}
        status={status}
        executedResult={executedResult}
        events={events}
        previewEvent={previewEvent}
        externalJoinedEvent={externalJoinedEvent}
        onJoinedPropagate={onJoinedPropagate}
        hasSourceImages={hasSourceImages}
        busy={busy}
        error={error}
        onConfirm={onConfirmSingle}
        onDismiss={onDismissAll}
        onJoinEvent={onJoinEvent}
        onOpenDemandImport={onOpenDemandImport}
      />
    );
  }

  const pendingIndices = slots.map((s, idx) => (s.status === 'pending' ? idx : -1)).filter(idx => idx >= 0);
  const executedResults = slots.map(s => s.executedResult).filter((r): r is CopilotExecutedResult => r !== null);
  const totalItems = proposals.reduce((sum, p) => sum + p.items.length, 0);
  const anyBusy = busy || batchBusy || cardBusyIndex !== null;

  async function runBatchConfirm(indices: readonly number[]) {
    if (anyBusy || indices.length === 0) return;
    const isWhole = indices.length > 1;
    if (isWhole) setBatchBusy(true);
    else setCardBusyIndex(indices[0]!);

    setSlots(prev => prev.map((s, idx) => (indices.includes(idx) ? { ...s, error: null } : s)));
    const entries: BatchProposalEntryInput[] = indices.map(idx => {
      const current = draftsRef.current[idx] ?? { proposal: proposals[idx]!, attachCatalog: true };
      return { index: idx, proposal: current.proposal, attachCatalogImages: hasSourceImages && current.attachCatalog };
    });

    try {
      const remainingAfter = pendingIndices.filter(idx => !indices.includes(idx)).length;
      const result = await onConfirmBatch(entries, executedResults, remainingAfter);
      setSlots(prev => prev.map((slot, idx) => {
        const hit = result.outcomes.find(o => o.index === idx);
        if (!hit) return slot;
        if (hit.status === 'executed') {
          return { status: 'executed', executedResult: hit.executedResult, error: null };
        }
        return { ...slot, error: formatError(hit.error) };
      }));
    } finally {
      setBatchBusy(false);
      setCardBusyIndex(null);
    }
  }

  async function dismissOne(index: number) {
    if (anyBusy) return;
    const prevSlots = slots;
    const remainingAfter = pendingIndices.filter(idx => idx !== index);
    setSlots(prev => prev.map((slot, idx) => (idx === index ? { ...slot, status: 'dismissed', error: null } : slot)));
    if (remainingAfter.length === 0) {
      try {
        if (executedResults.length === 0) {
          await onDismissAll();
        } else {
          const combined = combineBatchExecutedResults(executedResults);
          if (combined && onFinalizePartialBatch) await onFinalizePartialBatch(combined);
        }
      } catch (cause) {
        setSlots(prevSlots);
        throw cause;
      }
    }
  }

  return (
    <div className="copilot-batch-wrap">
      <div className="copilot-batch-head">
        <span className="copilot-batch-head__meta ui-num">
          <Layers size={14} aria-hidden="true" />
          {t('copilotBatchHeader', { booths: proposals.length, items: totalItems })}
        </span>
        {pendingIndices.length > 0 && (
          <Button
            variant="primary"
            size="sm"
            scene="crisp"
            loading={batchBusy}
            disabled={anyBusy}
            onClick={() => void runBatchConfirm(pendingIndices)}
          >
            {t(batchBusy ? 'copilotBatchConfirmingAll' : 'copilotBatchConfirmAll', { count: pendingIndices.length })}
          </Button>
        )}
      </div>
      {status === 'executed' && executedResult && executedResults.length === 0 && (
        <p className="copilot-batch-note ui-num">
          {t('copilotProposalDoneSummary', { customer: executedResult.customerName, count: executedResult.itemCount, booth: executedResult.boothCode })}
        </p>
      )}

      <div className="copilot-batch-stack">
        {proposals.map((item, idx) => {
          const slot = slots[idx] ?? { status, executedResult: null, error: null };
          const card: CopilotProposalCardProps = {
            client,
            userId,
            indexLabel: t('copilotBatchBoothLabel', { index: idx + 1 }),
            proposal: item,
            status: slot.status,
            executedResult: slot.executedResult,
            events,
            previewEvent,
            externalJoinedEvent: sharedJoinedEvent,
            hasSourceImages,
            busy: batchBusy || busy || cardBusyIndex === idx,
            error: slot.error ?? (idx === 0 ? error : null),
            onDraftChange: (edited, attach) => { draftsRef.current[idx] = { proposal: edited, attachCatalog: attach }; },
            onJoinedPropagate: setSharedJoinedEvent,
            onConfirm: async (edited, attach) => {
              draftsRef.current[idx] = { proposal: edited, attachCatalog: attach };
              await runBatchConfirm([idx]);
            },
            onDismiss: () => dismissOne(idx),
            onJoinEvent,
            onOpenDemandImport,
          };
          // Only the first draft starts open. Resolved cards keep their own compact default.
          return slot.status === 'pending'
            ? <CopilotProposalCard key={idx} {...card} defaultExpanded={idx === 0} />
            : <CopilotProposalCard key={idx} {...card} />;
        })}
      </div>
    </div>
  );
}
