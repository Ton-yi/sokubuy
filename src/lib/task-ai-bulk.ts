import type { SupportedLocale } from '../i18n/index.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { ManagedTask, TaskManagementScope } from './task-management.ts';
import { invokeSokubuyCopilot, type CopilotInvokeResult, type CopilotProposal } from './ai-copilot.ts';
import { copilotCropBoxToTweetAiCropBox, validateCopilotProposal } from './ai-copilot-exec.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import { remapProposalImageIndices, stripCopilotTweetUrls } from './copilot-batch-runner.ts';
import { resolveProposalCatalogBooth } from './copilot-booth-lookup.ts';
import {
  COPILOT_IMAGE_HD_MAX_EDGE, COPILOT_IMAGE_HD_QUALITY, COPILOT_IMAGE_MAX_EDGE,
  COPILOT_IMAGE_TARGET_BYTES, COPILOT_UPLOAD_CONCURRENCY,
} from './copilot-images.ts';
import { priorityForMode } from './copilot-replies.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import {
  TASK_BULK_AI_BATCH_SIZE, TASK_BULK_AI_MAX_IMAGES, chunkLongChatForBulkAi, createTaskBulkAiDraft,
  sliceBulkAiImages, type TaskBulkAiDraft, type TaskBulkAiDraftStatus,
} from './task-ai-bulk-parse.ts';
import { prepareTaskEntryCommand, type TaskEntryCatalog, type TaskEntryDraft } from './task-entry.ts';
import { cropImageFileByBox, fileToManualTweetImageInput } from './tweet-ai-cropper.ts';
import { mapWithConcurrency } from './upload-concurrency.ts';

export * from './task-ai-bulk-parse.ts';

export type TaskBulkAiRunStage = 'encoding' | 'analyzing' | 'verifying' | 'done';

export type TaskBulkAiRunProgress = {
  stage: TaskBulkAiRunStage;
  percent: number;
  currentBatch: number;
  totalBatches: number;
  completedImages: number;
  totalImages: number;
  chunkIndex?: number;
  totalChunks?: number;
};

export type TaskBulkAiInlineImage = { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string };
export type TaskBulkAiEncodeOptions = { maxEdge: number; quality?: number; preferWebp: boolean; targetBytes: number };
export type TaskBulkAiInvokeBatchInput = {
  batchIndex: number; totalBatches: number; imageOffset: number; message: string;
  images: ReadonlyArray<TaskBulkAiInlineImage>; activeTeamId: string; activeEventId: string;
  locale: SupportedLocale; skipHallPrefixes: boolean; signal: AbortSignal;
};

export type RunTaskBulkAiParseOptions = TaskManagementScope & {
  eventName?: string | null;
  defaultDay?: string | null;
  priorityMode?: EventPriorityMode;
  locale: SupportedLocale;
  text: string;
  files: readonly File[];
  overrideCustomerName?: string | null;
  existingTasks?: readonly ManagedTask[];
  signal: AbortSignal;
  invokeBatch?: (input: TaskBulkAiInvokeBatchInput) => Promise<CopilotInvokeResult>;
  encodeFile?: (file: File, options: TaskBulkAiEncodeOptions, signal: AbortSignal) => Promise<TaskBulkAiInlineImage>;
  onProgress?: (event: TaskBulkAiRunProgress) => void;
  onBatchDrafts?: (drafts: TaskBulkAiDraft[]) => void;
};

export type TaskBulkAiParseResult = {
  drafts: TaskBulkAiDraft[]; completedBatches: number; totalBatches: number; aborted: boolean;
  failedBatches: Array<{ batchIndex: number; error: string }>; warnings?: string[];
};

type TouchedBooth = { wroteNote?: boolean; wroteName?: boolean; wroteUrl?: boolean };

export type CommitTaskBulkAiDraftOptions = TaskManagementScope & {
  draft: TaskBulkAiDraft;
  sourceFiles?: readonly File[];
  priorityMode?: EventPriorityMode;
  touched?: Map<string, TouchedBooth>;
  catalogs?: Map<string, TaskEntryCatalog>;
  signal?: AbortSignal;
};

export type TaskBulkAiCommitReceipt = {
  taskIds: string[]; boothCode: string; itemCount: number; customerName: string;
};

export type TaskBulkAiCommitOutcome =
  | { draftId: string; status: 'saved'; receipt: TaskBulkAiCommitReceipt }
  | { draftId: string; status: 'error'; error: string };

const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

// Let an already-resolving paid batch settle before abort wins, while still cancelling hung providers.
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cancel = () => queueMicrotask(() => queueMicrotask(() => { if (!settled) reject(signal.reason); }));
    work.then(
      value => { settled = true; resolve(value); },
      cause => { settled = true; reject(cause); },
    ).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}

async function encodeImages(options: RunTaskBulkAiParseOptions, progress: (count: number) => void) {
  const { files, signal, encodeFile } = options;
  const encodeOptions: TaskBulkAiEncodeOptions = {
    preferWebp: true, targetBytes: COPILOT_IMAGE_TARGET_BYTES,
    ...(files.length <= 2 ? { maxEdge: COPILOT_IMAGE_HD_MAX_EDGE, quality: COPILOT_IMAGE_HD_QUALITY }
      : { maxEdge: COPILOT_IMAGE_MAX_EDGE }),
  };
  let count = 0;
  return mapWithConcurrency(files, COPILOT_UPLOAD_CONCURRENCY, async file => {
    try {
      const { mimeType, dataBase64 } = encodeFile ? await encodeFile(file, encodeOptions, signal)
        : await fileToManualTweetImageInput(file, signal, 1.25 * 1024 * 1024, encodeOptions);
      return { mimeType, dataBase64 };
    } catch (cause) {
      signal.throwIfAborted();
      // Preserve positions so a bad file fails only its own slice.
      return new Error(errorMessage(cause));
    } finally {
      if (!signal.aborted) progress(++count);
    }
  }, signal);
}

export async function runTaskBulkAiParse(options: RunTaskBulkAiParseOptions): Promise<TaskBulkAiParseResult> {
  const { client, userId, teamId, eventId, locale, signal, text, files, existingTasks } = options;
  const totalImages = files.length;
  const slices = sliceBulkAiImages(files, TASK_BULK_AI_BATCH_SIZE);
  const textChunks = chunkLongChatForBulkAi(text, 6400);
  const extraChunks = totalImages ? textChunks.slice(1) : [];
  const totalBatches = totalImages ? slices.length + extraChunks.length : textChunks.length;
  const result: TaskBulkAiParseResult = { drafts: [], completedBatches: 0, totalBatches, aborted: false, failedBatches: [] };
  const aborted = () => ({ ...result, aborted: true });
  const customer = options.overrideCustomerName?.trim();
  const instruction = customer ? `\n\nSet customerName=${JSON.stringify(customer)} for every order. Ignore confirmation replies.` : '';
  const sharedContext = totalImages && textChunks.length === 1 ? stripCopilotTweetUrls(textChunks[0]).slice(0, 1200) : '';
  const start = totalImages ? 25 : 0;
  let lastPercent = 0;
  function emit(stage: TaskBulkAiRunStage, percent: number, currentBatch: number, completedImages: number) {
    lastPercent = Math.min(100, Math.max(lastPercent, Math.round(percent)));
    options.onProgress?.({
      stage, percent: lastPercent, currentBatch, totalBatches, completedImages, totalImages,
      ...(!totalImages || extraChunks.length ? { chunkIndex: Math.max(0, currentBatch - 1), totalChunks: totalBatches } : {}),
    });
  }

  if (signal.aborted) return aborted();
  if (!totalBatches) return result;
  let encoded: (TaskBulkAiInlineImage | Error)[] = [];
  if (totalImages) {
    emit('encoding', 0, 1, 0);
    try {
      encoded = await abortable(encodeImages(options, count => emit('encoding', start * count / totalImages, 1, count)), signal);
    } catch (cause) {
      if (signal.aborted) return aborted();
      throw cause;
    }
  }

  const invoke = options.invokeBatch ?? (input => invokeSokubuyCopilot(client, userId, input, signal));
  for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
    if (signal.aborted) return aborted();
    const slice = slices[batchIndex];
    const imageOffset = slice?.imageOffset ?? 0, length = slice?.files.length ?? 0;
    emit('analyzing', start + (90 - start) * batchIndex / totalBatches, batchIndex + 1, slice ? imageOffset : totalImages);
    if (signal.aborted) return aborted();
    const cont = `Continuation batch ${batchIndex + 1}/${totalBatches}. Draft only booths and items in these images.`;
    const prompt = !totalImages ? textChunks[batchIndex]!
      : !slice ? extraChunks[batchIndex - slices.length]!
      : batchIndex === 0 ? textChunks[0] ?? 'Draft task proposals for all booths and items in the attached images.'
      : sharedContext ? `${sharedContext}\n\n${cont}` : cont;
    let batchDrafts: TaskBulkAiDraft[];
    try {
      const images = slice ? encoded.slice(imageOffset, imageOffset + length).map(image => {
        if (image instanceof Error) throw image;
        return image;
      }) : [];
      const raw = await abortable(invoke({
        batchIndex, totalBatches, imageOffset, message: prompt + instruction, images,
        activeTeamId: teamId, activeEventId: eventId, locale, skipHallPrefixes: false, signal,
      }), signal);
      if (raw.proposals.length >= 8 && raw.reply?.trim()) (result.warnings ??= []).push(raw.reply.trim());
      const proposals = slice ? remapProposalImageIndices(raw.proposals, imageOffset, length) : raw.proposals;
      batchDrafts = proposals.map(proposal => {
        const foreign = Boolean((proposal.teamId && proposal.teamId !== teamId) || (proposal.eventId && proposal.eventId !== eventId));
        return createTaskBulkAiDraft({
          ...proposal, teamId, eventId, eventName: options.eventName ?? proposal.eventName ?? null,
          eventDay: (foreign ? null : proposal.eventDay) || options.defaultDay || null,
          ...(foreign ? { hallName: null, boothMatch: null, boothCandidates: [] } : {}),
          priorityMode: options.priorityMode ?? proposal.priorityMode, customerName: customer || proposal.customerName,
        }, { existingTasks, sourceKind: slice ? 'ai_batch' : 'chat', hasSourceImages: Boolean(slice) });
      });
    } catch (cause) {
      if (signal.aborted) return aborted();
      result.failedBatches.push({ batchIndex, error: errorMessage(cause) });
      continue;
    }
    result.drafts.push(...batchDrafts);
    result.completedBatches++;
    options.onBatchDrafts?.(batchDrafts);
    if (signal.aborted) return aborted();
  }
  if (signal.aborted) return aborted();
  emit('verifying', 95, totalBatches, totalImages);
  if (signal.aborted) return aborted();
  emit('done', 100, totalBatches, totalImages);
  return result;
}

async function prepareBulkImages(proposal: CopilotProposal, files: readonly File[], attach: boolean, signal: AbortSignal) {
  const read = (idx: number) => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= TASK_BULK_AI_MAX_IMAGES || !files[idx]) throw new Error('IMAGE_UNAVAILABLE');
    return files[idx];
  };
  const itemIndices = proposal.items.flatMap(item => item.imageIndex == null ? [] : [item.imageIndex]);
  const indices = proposal.imageIndices?.length ? proposal.imageIndices
    : itemIndices.length ? itemIndices
      : proposal.imageIndices === undefined ? files.slice(0, TASK_BULK_AI_MAX_IMAGES).map((_, i) => i) : [];
  const catalogImages = attach ? [...new Set(indices)].map(read) : [];
  const items: TaskEntryDraft['items'] = [];
  for (const item of proposal.items) {
    signal.throwIfAborted();
    const name = item.itemName.trim();
    const productImages: File[] = [];
    if (item.cropBox) {
      const index = item.imageIndex ?? -1;
      const box = copilotCropBoxToTweetAiCropBox(item.cropBox, index);
      if (!box) throw new Error('IMAGE_UNAVAILABLE');
      try {
        productImages.push(await cropImageFileByBox(read(index), box, { outputName: name, signal }));
      } catch (cause) {
        signal.throwIfAborted();
        throw new Error('IMAGE_UNAVAILABLE', { cause });
      }
    }
    items.push({ name, quantity: item.quantity, referenceUnitPriceMinor: item.unitPriceMinor ?? null,
      maxUnitPriceMinor: item.maxUnitPriceMinor ?? null, productImages });
  }
  return { catalogImages, items };
}

// Receipts compare the entire command. Reuse uploaded paths across cloned-proposal retries if an ack was lost.
const preparedByOp = new Map<string, {
  signature: string; files: readonly File[]; command: Awaited<ReturnType<typeof prepareTaskEntryCommand>>;
}>();

export async function commitTaskBulkAiDraft(options: CommitTaskBulkAiDraftOptions): Promise<TaskBulkAiCommitReceipt> {
  const { client, userId, teamId, eventId, draft, catalogs, touched, sourceFiles = [] } = options;
  const activeSignal = options.signal ?? new AbortController().signal;
  activeSignal.throwIfAborted();
  const scope = { client, userId, teamId, eventId };
  const proposal = { ...draft.proposal, teamId, eventId, priorityMode: options.priorityMode ?? draft.proposal.priorityMode };
  const issue = validateCopilotProposal(proposal);
  if (issue) throw new Error(issue);
  const { catalog, resolved } = await resolveProposalCatalogBooth(scope, proposal, activeSignal, catalogs);
  if (!resolved) throw new Error('BOOTH_NOT_FOUND');
  if (!catalog.canAdd || resolved.hall.canAdd === false) throw new Error('NO_PERMISSION');

  const { booth, joinedPartner } = resolved;
  const meta = joinedPartner ? booth.joinedBooth : booth;
  const key = JSON.stringify([teamId, eventId, booth.id, joinedPartner?.id]);
  const prior = touched?.get(key);
  const customerName = proposal.customerName!.trim();
  const opKey = JSON.stringify([userId, teamId, eventId, draft.operationId]);
  const signature = JSON.stringify([key, draft.attachCatalogImages, proposal]);
  const cached = preparedByOp.get(opKey);
  let prepared = cached?.signature === signature && cached.files.length === sourceFiles.length
    && cached.files.every((file, i) => file === sourceFiles[i]) ? cached.command : undefined;
  if (!prepared) {
    const circle = proposal.boothName === '' ? '' : (proposal.boothName?.trim() || proposal.circleName?.trim() || '');
    const name = !prior?.wroteName && !meta?.boothName?.trim() && circle;
    const url = !prior?.wroteUrl && !meta?.boothInfoUrl && !meta?.boothURL && normalizeBoothInfoUrl(proposal.boothInfoUrl);
    const attach = draft.attachCatalogImages && !prior?.wroteNote && !meta?.catalogImages?.length;
    const { catalogImages, items } = await prepareBulkImages(proposal, sourceFiles, attach, activeSignal);
    const taskEntryDraft: TaskEntryDraft = {
      boothId: booth.id, ...(joinedPartner ? { joinedBoothId: joinedPartner.id } : {}),
      ...(name ? { boothName: name, expectedBoothName: meta?.boothName ?? null } : {}),
      ...(url ? { boothInfoUrl: url } : {}),
      ...(catalogImages.length ? {
        catalogImages, catalogImagesHd: true,
        ...(meta?.note ? { boothNote: { text: meta.note.text, version: meta.note.version ?? null } } : {}),
      } : {}),
      customerName, priority: priorityForMode(proposal.priority ?? 'normal', proposal.priorityMode),
      ...(proposal.orderNote?.trim() ? { orderNote: { text: proposal.orderNote.trim(), images: [] } } : {}),
      items,
    };
    prepared = await prepareTaskEntryCommand(scope, draft.operationId, taskEntryDraft, activeSignal);
    if (preparedByOp.size >= 64) preparedByOp.delete(preparedByOp.keys().next().value!);
    preparedByOp.set(opKey, { signature, files: [...sourceFiles], command: prepared });
  }
  const { data, error, status } = await withFieldRequestDeadline(activeSignal, deadline => rpcAsMember(
    client, userId, 'task_entry_add', {
      p_team_id: teamId, p_event_id: eventId, p_operation_id: draft.operationId, p_command: prepared,
    }, deadline,
  ));
  await mapRequestBearer(client, userId, activeSignal);
  if (error) {
    if (status >= 400 && status < 500) preparedByOp.delete(opKey);
    if (error.code === '42501') throw new Error('NO_PERMISSION');
    if (error.code === 'PT409') throw new Error('PROPOSAL_CONFLICT');
    if (error.code === '23503') throw new Error('IMAGE_UNAVAILABLE');
    throw new MemberRpcFailure('COPILOT_COMMIT_FAILED', error.code, status);
  }
  const taskIds: unknown = data?.taskIds;
  if (!Array.isArray(taskIds) || taskIds.length !== proposal.items.length || !taskIds.every(id => typeof id === 'string')) {
    throw new Error('COPILOT_COMMIT_FAILED');
  }
  preparedByOp.delete(opKey);
  touched?.set(key, {
    wroteName: Boolean(prior?.wroteName || prepared.boothName), wroteUrl: Boolean(prior?.wroteUrl || prepared.boothInfoUrl),
    wroteNote: Boolean(prior?.wroteNote || prepared.boothNote?.images.length),
  });
  return { taskIds, boothCode: resolved.resolvedCode, itemCount: proposal.items.length, customerName };
}

export async function commitTaskBulkAiDrafts(options: Omit<CommitTaskBulkAiDraftOptions, 'draft' | 'catalogs' | 'touched'> & {
  drafts: readonly TaskBulkAiDraft[];
  onDraftStatus?: (draftId: string, status: TaskBulkAiDraftStatus, detail?: { receipt?: TaskBulkAiCommitReceipt; error?: string }) => void;
}): Promise<TaskBulkAiCommitOutcome[]> {
  const catalogs = new Map<string, TaskEntryCatalog>();
  const touched = new Map<string, TouchedBooth>();
  const outcomes: TaskBulkAiCommitOutcome[] = [];
  const { drafts, signal, onDraftStatus, ...scope } = options;
  for (const draft of drafts) {
    if (signal?.aborted) break;
    if (draft.status === 'saved' || draft.status === 'dismissed') continue;
    onDraftStatus?.(draft.id, 'saving');
    let receipt: TaskBulkAiCommitReceipt;
    try {
      receipt = await commitTaskBulkAiDraft({ ...scope, draft, signal, catalogs, touched });
    } catch (cause) {
      if (signal?.aborted) break;
      const error = errorMessage(cause);
      outcomes.push({ draftId: draft.id, status: 'error', error });
      onDraftStatus?.(draft.id, 'error', { error });
      continue;
    }
    outcomes.push({ draftId: draft.id, status: 'saved', receipt });
    onDraftStatus?.(draft.id, 'saved', { receipt });
  }
  return outcomes;
}
