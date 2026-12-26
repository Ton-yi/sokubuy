import type { SupabaseClient } from '@supabase/supabase-js';
import {
  claimCopilotProposalExecution,
  downloadCopilotAttachmentFile,
  releaseCopilotProposalClaim,
  updateCopilotProposalStatus,
  type CopilotAttachment,
  type CopilotExecutedResult,
  type CopilotProposal,
} from './ai-copilot.ts';
import {
  confirmCopilotProposalAtomically,
  copilotCropBoxToTweetAiCropBox,
  findCatalogBoothForProposal,
  validateCopilotProposal,
} from './ai-copilot-exec.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import { priorityForMode } from './copilot-replies.ts';
import { createTaskEntryWriter, loadTaskEntryCatalog, type TaskEntryDraft } from './task-entry.ts';
import { cropImageFileByBox } from './tweet-ai-cropper.ts';

export function packProposalsForStorage(proposals: readonly CopilotProposal[]): CopilotProposal | null {
  if (proposals.length === 0) return null;
  const [first, ...rest] = proposals;
  const { extraProposals: _ignored, ...cleanFirst } = first!;
  return rest.length > 0 ? { ...cleanFirst, extraProposals: rest } : cleanFirst;
}

export function unpackCopilotProposals(rawProposal: unknown, rawList: unknown): { proposal: CopilotProposal | null; proposals: CopilotProposal[] } {
  const fromList = Array.isArray(rawList)
    ? (rawList as CopilotProposal[]).filter(p => p && typeof p === 'object' && Array.isArray(p.items))
    : [];
  if (fromList.length > 0) return { proposal: fromList[0]!, proposals: fromList };
  if (!rawProposal || typeof rawProposal !== 'object') return { proposal: null, proposals: [] };
  const primary = rawProposal as CopilotProposal & { proposals?: CopilotProposal[] };
  const nested = Array.isArray(primary.proposals)
    ? primary.proposals
    : Array.isArray(primary.extraProposals)
      ? primary.extraProposals
      : [];
  if (nested.length > 0 && Array.isArray(primary.proposals)) return { proposal: nested[0]!, proposals: nested };
  const { extraProposals: _ignored, ...cleanPrimary } = primary;
  return {
    proposal: cleanPrimary,
    proposals: [cleanPrimary, ...nested.filter(p => p && typeof p === 'object' && Array.isArray(p.items))],
  };
}

/**
 * Derive a deterministic RFC-4122-valid UUID for a sub-proposal inside a multi-booth message.
 * When `isBatchMessage` is true, even card 0 uses a derived slot (index + 1) so its `task_entry_add`
 * receipt `op_id` never collides with raw `messageId` (which `ai_copilot_reconcile_receipt` treats
 * as single-proposal completion).
 */
export function deriveBatchProposalOperationId(messageId: string, index: number, isBatchMessage = true): string {
  const clean = messageId.trim().toLowerCase();
  const salt = isBatchMessage ? index + 1 : index;
  if (salt <= 0 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean)) {
    return clean;
  }
  const tail = Number.parseInt(clean.slice(-8), 16);
  const nextTail = ((tail ^ ((salt * 0x9e3779b1) >>> 0)) >>> 0).toString(16).padStart(8, '0');
  return `${clean.slice(0, -8)}${nextTail}`;
}

export type BatchProposalEntryInput = {
  index: number;
  proposal: CopilotProposal;
  attachCatalogImages: boolean;
};

export type BatchProposalEntryOutcome =
  | { index: number; status: 'executed'; executedResult: CopilotExecutedResult }
  | { index: number; status: 'error'; error: unknown };

export type BatchProposalConfirmResult = {
  outcomes: BatchProposalEntryOutcome[];
  combinedResult: CopilotExecutedResult | null;
  allSucceeded: boolean;
  messageFinalized: boolean;
  inProgress?: boolean;
  statusSaveError?: unknown;
};

export function combineBatchExecutedResults(executedList: readonly CopilotExecutedResult[]): CopilotExecutedResult | null {
  if (executedList.length === 0) return null;
  return {
    taskIds: executedList.flatMap(r => r.taskIds),
    eventId: executedList[0]!.eventId,
    boothCode: executedList.map(r => r.boothCode).filter(Boolean).join('、'),
    itemCount: executedList.reduce((sum, r) => sum + r.itemCount, 0),
    customerName: [...new Set(executedList.map(r => r.customerName).filter(Boolean))].join('、'),
    executedAt: new Date().toISOString(),
    items: executedList.flatMap(r => r.items ?? []),
  };
}

async function executeLegacyPackedSubProposal(input: {
  client: SupabaseClient;
  userId: string;
  proposal: CopilotProposal;
  operationId: string;
  sourceFiles?: readonly File[];
  sourceAttachments?: readonly CopilotAttachment[];
  attachCatalogImages: boolean;
  signal?: AbortSignal;
}): Promise<CopilotExecutedResult> {
  const { client, userId, proposal, operationId, sourceFiles, sourceAttachments, attachCatalogImages } = input;
  const signal = input.signal ?? new AbortController().signal;
  const teamId = proposal.teamId!;
  const eventId = proposal.eventId!;
  const scope = { client, userId, teamId, eventId };
  const activeDay = proposal.eventDay?.trim() || undefined;
  const catalog = await loadTaskEntryCatalog(scope, signal, { activeDay, loadAllDays: !activeDay });
  const resolved = findCatalogBoothForProposal(catalog, proposal);
  if (!resolved) throw new Error('BOOTH_NOT_FOUND');
  if (!catalog.canAdd || resolved.hall.canAdd === false) throw new Error('NO_PERMISSION');
  const meta = resolved.joinedPartner ? resolved.booth.joinedBooth : resolved.booth;
  const downloads = new Map<string, File>();
  async function readSourceFile(index: number): Promise<File> {
    const local = sourceFiles?.[index];
    if (local) return local;
    const att = sourceAttachments?.[index];
    if (!att) throw new Error('IMAGE_UNAVAILABLE');
    let file = downloads.get(att.path);
    if (!file) {
      file = await downloadCopilotAttachmentFile(client, userId, att, signal);
      downloads.set(att.path, file);
    }
    return file;
  }
  const files: File[] = [];
  if (attachCatalogImages && !meta?.catalogImages?.length) {
    const count = Math.max(sourceFiles?.length ?? 0, sourceAttachments?.length ?? 0);
    for (let i = 0; i < count; i += 1) files.push(await readSourceFile(i));
  }
  const items: TaskEntryDraft['items'] = [];
  for (const raw of proposal.items) {
    const name = raw.itemName.trim();
    const productImages: File[] = [];
    if (raw.cropBox) {
      const idx = raw.imageIndex ?? -1;
      const box = copilotCropBoxToTweetAiCropBox(raw.cropBox, idx);
      if (!box) throw new Error('IMAGE_UNAVAILABLE');
      const srcFile = await readSourceFile(idx);
      productImages.push(await cropImageFileByBox(srcFile, box, { outputName: name, signal }));
    }
    items.push({ name, quantity: raw.quantity, referenceUnitPriceMinor: raw.unitPriceMinor ?? null, maxUnitPriceMinor: raw.maxUnitPriceMinor ?? null, productImages });
  }
  const existingName = meta?.boothName ?? null;
  const nextName = proposal.boothName?.trim();
  const writeName = Boolean(nextName && nextName !== existingName);
  const url = !meta?.boothInfoUrl && !meta?.boothURL && proposal.boothInfoUrl ? normalizeBoothInfoUrl(proposal.boothInfoUrl) : null;
  const draft: TaskEntryDraft = {
    boothId: resolved.booth.id,
    ...(resolved.joinedPartner ? { joinedBoothId: resolved.joinedPartner.id } : {}),
    ...(writeName ? { boothName: nextName, expectedBoothName: existingName } : {}),
    ...(url ? { boothInfoUrl: url } : {}),
    ...(files.length ? { catalogImages: files, catalogImagesHd: true, ...(meta?.note ? { boothNote: { text: meta.note.text, version: meta.note.version ?? null } } : {}) } : {}),
    customerName: proposal.customerName!.trim(),
    priority: priorityForMode(proposal.priority ?? 'normal', proposal.priorityMode),
    ...(proposal.orderNote?.trim() ? { orderNote: { text: proposal.orderNote.trim(), images: [] } } : {}),
    items,
  };
  const taskIds = await createTaskEntryWriter(scope, { fixedOperationId: operationId })(draft, signal);
  return {
    taskIds,
    eventId,
    boothCode: resolved.resolvedCode,
    customerName: proposal.customerName!.trim(),
    itemCount: items.length,
    executedAt: new Date().toISOString(),
    items: proposal.items.map(({ itemName, quantity, unitPriceMinor }) => ({ itemName: itemName.trim(), quantity, unitPriceMinor })),
  };
}

/**
 * Execute one or multiple booth proposals sequentially with deterministic per-booth operationIds
 * and cross-device claim lease protection.
 */
export async function confirmCopilotProposalBatch(input: {
  client: SupabaseClient;
  userId: string;
  messageId: string;
  totalProposalCount?: number;
  remainingPendingAfter?: number;
  entries: readonly BatchProposalEntryInput[];
  alreadyExecuted?: readonly CopilotExecutedResult[];
  sourceFiles?: readonly File[];
  sourceAttachments?: readonly CopilotAttachment[];
  signal?: AbortSignal;
}): Promise<BatchProposalConfirmResult> {
  const isSingleProposalMessage = (input.totalProposalCount ?? input.entries.length) <= 1
    && input.entries.length === 1
    && (!input.alreadyExecuted || input.alreadyExecuted.length === 0)
    && (input.remainingPendingAfter ?? 0) === 0;

  if (isSingleProposalMessage) {
    const only = input.entries[0]!;
    try {
      const res = await confirmCopilotProposalAtomically({
        client: input.client,
        userId: input.userId,
        messageId: input.messageId,
        proposal: only.proposal,
        sourceFiles: input.sourceFiles,
        sourceAttachments: input.sourceAttachments,
        attachCatalogImages: only.attachCatalogImages,
        signal: input.signal,
      });
      if (res.status === 'executed') {
        return {
          outcomes: [{ index: only.index, status: 'executed', executedResult: res.executedResult }],
          combinedResult: res.executedResult,
          allSucceeded: true,
          messageFinalized: true,
        };
      }
      const fallbackResult = res.status === 'already_resolved' ? res.executedResult : null;
      return {
        outcomes: fallbackResult ? [{ index: only.index, status: 'executed', executedResult: fallbackResult }] : [],
        combinedResult: fallbackResult,
        allSucceeded: res.status === 'already_resolved',
        messageFinalized: res.status === 'already_resolved',
        ...(res.status === 'in_progress' ? { inProgress: true } : {}),
      };
    } catch (error) {
      return { outcomes: [{ index: only.index, status: 'error', error }], combinedResult: null, allSucceeded: false, messageFinalized: false };
    }
  }

  // Pre-validate every entry before acquiring lease or mutating any booth so users see all errors upfront.
  const preErrors: BatchProposalEntryOutcome[] = [];
  for (const entry of input.entries) {
    const code = validateCopilotProposal(entry.proposal);
    if (code) preErrors.push({ index: entry.index, status: 'error', error: new Error(code) });
  }
  if (preErrors.length > 0) {
    return { outcomes: preErrors, combinedResult: null, allSucceeded: false, messageFinalized: false };
  }

  // Acquire the message execution claim lease to guard against concurrent cross-tab/cross-device confirms.
  let claimToken: string | null = null;
  try {
    const firstScope = input.entries[0]?.proposal;
    const claim = await claimCopilotProposalExecution(
      input.client,
      input.userId,
      input.messageId,
      undefined,
      300,
      firstScope ? { teamId: firstScope.teamId, eventId: firstScope.eventId } : undefined,
      input.signal,
    );
    if (!claim.claimed) {
      if (claim.reason === 'already_resolved') {
        return {
          outcomes: claim.executedResult
            ? input.entries.map(e => ({ index: e.index, status: 'executed' as const, executedResult: claim.executedResult! }))
            : [],
          combinedResult: claim.executedResult,
          allSucceeded: claim.proposalStatus === 'executed',
          messageFinalized: true,
        };
      }
      return { outcomes: [], combinedResult: null, allSucceeded: false, messageFinalized: false, inProgress: true };
    }
    claimToken = claim.claimToken;
  } catch (error) {
    return { outcomes: input.entries.map(e => ({ index: e.index, status: 'error', error })), combinedResult: null, allSucceeded: false, messageFinalized: false };
  }

  const outcomes: BatchProposalEntryOutcome[] = [];
  const executedList: CopilotExecutedResult[] = [...(input.alreadyExecuted ?? [])];

  for (const entry of input.entries) {
    try {
      const opId = deriveBatchProposalOperationId(input.messageId, entry.index, true);
      const executedResult = await executeLegacyPackedSubProposal({
        client: input.client,
        userId: input.userId,
        proposal: entry.proposal,
        operationId: opId,
        sourceFiles: input.sourceFiles,
        sourceAttachments: input.sourceAttachments,
        attachCatalogImages: entry.attachCatalogImages,
        signal: input.signal,
      });
      outcomes.push({ index: entry.index, status: 'executed', executedResult });
      executedList.push(executedResult);
    } catch (error) {
      outcomes.push({ index: entry.index, status: 'error', error });
    }
  }

  const allSucceeded = outcomes.every(item => item.status === 'executed');
  const shouldFinalizeMessage = allSucceeded && (input.remainingPendingAfter ?? 0) === 0;
  const combinedResult = combineBatchExecutedResults(executedList);

  let statusSaveError: unknown;
  if (shouldFinalizeMessage && combinedResult) {
    try {
      await updateCopilotProposalStatus(input.client, input.userId, input.messageId, 'executed', combinedResult, input.signal);
    } catch (err) {
      statusSaveError = err;
    }
  } else if (claimToken) {
    await releaseCopilotProposalClaim(input.client, input.userId, input.messageId, claimToken, input.signal);
  }
  return {
    outcomes,
    combinedResult,
    allSucceeded,
    messageFinalized: shouldFinalizeMessage,
    ...(statusSaveError ? { statusSaveError } : {}),
  };
}
