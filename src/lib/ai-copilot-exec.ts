import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryDraft, TaskEntryHall } from './task-entry.ts';
import { createTaskEntryWriter, loadTaskEntryCatalog, TaskEntryConflictError } from './task-entry.ts';
import { catalogLookupIndex, taskEntryBoothCandidates } from './task-entry-booth.ts';
import type { TaskManagementScope } from './task-management.ts';
import { cropImageFileByBox } from './tweet-ai-cropper.ts';
import type { TweetAiCropBox } from './tweet-ai-autofill.ts';
import {
  COPILOT_MAX_IMAGES, claimCopilotProposalExecution, createCopilotUuid, downloadCopilotAttachmentFile,
  releaseCopilotProposalClaim, updateCopilotProposalStatus,
  type CopilotAttachment, type CopilotCropBox, type CopilotExecutedResult,
  type CopilotProposal, type CopilotProposalStatus,
} from './ai-copilot.ts';

export type ResolvedProposalBooth = {
  hall: TaskEntryHall;
  booth: TaskEntryBooth;
  joinedPartner?: TaskEntryBooth;
  resolvedCode: string;
};

type CachedExecutionEntry = {
  writer: ReturnType<typeof createTaskEntryWriter>;
  sourceFilesByPath: Map<string, File>;
  croppedFiles: Map<string, File>;
};

const execCacheByClient = new WeakMap<SupabaseClient, Map<string, CachedExecutionEntry>>();

function getExecutionCache(scope: TaskManagementScope, writerKey?: string, fixedOperationId?: string): CachedExecutionEntry {
  if (!writerKey) {
    return { writer: createTaskEntryWriter(scope, { fixedOperationId }), sourceFilesByPath: new Map(), croppedFiles: new Map() };
  }
  let byKey = execCacheByClient.get(scope.client);
  if (!byKey) {
    byKey = new Map();
    execCacheByClient.set(scope.client, byKey);
  }
  const fullKey = `${scope.userId}:${scope.teamId}:${scope.eventId}:${writerKey}:${fixedOperationId ?? ''}`;
  let entry = byKey.get(fullKey);
  if (!entry) {
    entry = { writer: createTaskEntryWriter(scope, { fixedOperationId }), sourceFilesByPath: new Map(), croppedFiles: new Map() };
    byKey.set(fullKey, entry);
  }
  return entry;
}

export function copilotCropBoxToTweetAiCropBox(box: CopilotCropBox, imageIndex: number): TweetAiCropBox | null {
  if (!Number.isFinite(box.x) || !Number.isFinite(box.y) || !Number.isFinite(box.width) || !Number.isFinite(box.height)) {
    return null;
  }
  const xmin = Math.max(0, Math.min(990, Math.round(box.x * 1000)));
  const ymin = Math.max(0, Math.min(990, Math.round(box.y * 1000)));
  const xmax = Math.max(xmin + 10, Math.min(1000, Math.round((box.x + box.width) * 1000)));
  const ymax = Math.max(ymin + 10, Math.min(1000, Math.round((box.y + box.height) * 1000)));
  return { imageIndex, xmin, ymin, xmax, ymax };
}

export function validateCopilotProposal(proposal: CopilotProposal): string | null {
  if (!proposal.teamId || !proposal.eventId) return 'MISSING_EVENT';
  if (!proposal.boothCode || !proposal.boothCode.trim()) return 'MISSING_BOOTH';
  if (!proposal.customerName || !proposal.customerName.trim()) return 'MISSING_CUSTOMER';
  const validItems = proposal.items.filter(it => it.itemName.trim().length > 0 && Number.isInteger(it.quantity) && it.quantity >= 1);
  if (validItems.length === 0) return 'MISSING_ITEMS';
  return null;
}

function normalizeJoinedResolution(
  index: ReturnType<typeof catalogLookupIndex>,
  hall: TaskEntryHall,
  booth: TaskEntryBooth,
  explicitPartnerId?: string | null,
): ResolvedProposalBooth {
  const jb = booth.joinedBooth;
  if (jb) {
    const left = index.byId.get(jb.boothIds[0])?.booth ?? booth;
    const right = index.byId.get(jb.boothIds[1])?.booth;
    return {
      hall,
      booth: left,
      ...(right && right.id !== left.id ? { joinedPartner: right } : {}),
      resolvedCode: jb.code,
    };
  }
  if (explicitPartnerId && explicitPartnerId !== booth.id) {
    const partner = index.byId.get(explicitPartnerId)?.booth;
    if (partner) {
      return { hall, booth, joinedPartner: partner, resolvedCode: booth.code };
    }
  }
  return { hall, booth, resolvedCode: booth.code };
}

export function findCatalogBoothForProposal(
  catalog: TaskEntryCatalog,
  proposal: Pick<CopilotProposal, 'boothCode' | 'hallName' | 'eventDay' | 'boothMatch'>,
): ResolvedProposalBooth | null {
  const index = catalogLookupIndex(catalog);
  const requestedDay = proposal.eventDay?.trim() || null;
  const directBoothId = proposal.boothMatch?.boothId ?? null;
  if (directBoothId) {
    const found = index.byId.get(directBoothId);
    if (found && (!requestedDay || found.hall.day === requestedDay)) {
      return normalizeJoinedResolution(index, found.hall, found.booth, proposal.boothMatch?.joinedBoothId);
    }
  }

  const rawCode = proposal.boothCode?.trim() ?? '';
  if (!rawCode) return null;

  const hallHint = (proposal.hallName ?? '').trim().toLowerCase();
  const eligibleHalls = catalog.halls.filter(
    h => h.boothsLoaded !== false && h.booths.length > 0 && (!requestedDay || h.day === requestedDay),
  );
  const preferredHalls = hallHint
    ? eligibleHalls.filter(h => h.name.toLowerCase().includes(hallHint) || h.venueName.toLowerCase().includes(hallHint))
    : [];
  const tiers = preferredHalls.length > 0 ? [preferredHalls, eligibleHalls] : [eligibleHalls];

  for (const halls of tiers) {
    const matches: ResolvedProposalBooth[] = [];
    const seenIds = new Set<string>();
    for (const hall of halls) {
      const candidates = taskEntryBoothCandidates(hall.booths, rawCode, hall.numbering);
      let resolved: ResolvedProposalBooth | null = null;
      if (candidates.joined) {
        resolved = {
          hall,
          booth: candidates.joined.left,
          joinedPartner: candidates.joined.right,
          resolvedCode: candidates.joined.code,
        };
      } else if (candidates.match) {
        resolved = normalizeJoinedResolution(index, hall, candidates.match);
      }
      if (resolved) {
        const key = `${resolved.booth.id}:${resolved.joinedPartner?.id ?? ''}`;
        if (!seenIds.has(key)) {
          seenIds.add(key);
          matches.push(resolved);
        }
      }
    }
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) return null; // Ambiguous across multiple halls/days: require user to specify day/code.
  }
  return null;
}

/** Keeps index alignment `(File | null)[]` so a single failed fetch never shifts cropBox imageIndex. */
async function resolveProposalSourceFiles(
  client: SupabaseClient, userId: string, cache: CachedExecutionEntry,
  options: { sourceFiles?: readonly File[]; sourceAttachments?: readonly CopilotAttachment[] }, signal: AbortSignal,
): Promise<Array<File | null>> {
  if (options.sourceFiles && options.sourceFiles.length > 0) return [...options.sourceFiles];
  if (!options.sourceAttachments || options.sourceAttachments.length === 0) return [];
  const files: Array<File | null> = [];
  for (const attachment of options.sourceAttachments.slice(0, COPILOT_MAX_IMAGES)) {
    const cached = cache.sourceFilesByPath.get(attachment.path);
    if (cached) { files.push(cached); continue; }
    try {
      const downloaded = await downloadCopilotAttachmentFile(client, userId, attachment, signal);
      cache.sourceFilesByPath.set(attachment.path, downloaded);
      files.push(downloaded);
    } catch { files.push(null); }
  }
  return files;
}

export async function executeCopilotTaskProposal(
  client: SupabaseClient, userId: string, proposal: CopilotProposal,
  options: {
    writerKey?: string; operationId?: string; sourceFiles?: readonly File[];
    sourceAttachments?: readonly CopilotAttachment[]; attachCatalogImages?: boolean; signal?: AbortSignal;
  } = {},
): Promise<CopilotExecutedResult> {
  const errCode = validateCopilotProposal(proposal);
  if (errCode) throw new Error(errCode);
  const active = options.signal ?? new AbortController().signal;
  const scope: TaskManagementScope = { client, userId, teamId: proposal.teamId!, eventId: proposal.eventId! };
  const cache = getExecutionCache(scope, options.writerKey, options.operationId);
  const requestedDay = proposal.eventDay?.trim() || null;
  const catalog = await loadTaskEntryCatalog(scope, active, { activeDay: requestedDay ?? undefined, loadAllDays: !requestedDay });
  const resolved = findCatalogBoothForProposal(catalog, proposal);
  if (!resolved) throw new Error('BOOTH_NOT_FOUND');

  const sourceFiles = await resolveProposalSourceFiles(client, userId, cache, options, active);
  const items: TaskEntryDraft['items'] = [];
  const persistedItems: Array<{ itemName: string; quantity: number; unitPriceMinor: number | null }> = [];
  for (let idx = 0; idx < proposal.items.length; idx += 1) {
    const raw = proposal.items[idx]!;
    const name = raw.itemName.trim();
    if (!name || !Number.isInteger(raw.quantity) || raw.quantity < 1) continue;
    const productImages: File[] = [];
    const srcFile = typeof raw.imageIndex === 'number' && raw.imageIndex >= 0 && raw.imageIndex < sourceFiles.length
      ? sourceFiles[raw.imageIndex]
      : null;
    if (raw.cropBox && srcFile) {
      const box = copilotCropBoxToTweetAiCropBox(raw.cropBox, raw.imageIndex!);
      if (box) {
        const cropKey = `${idx}:${box.imageIndex}:${box.xmin},${box.ymin},${box.xmax},${box.ymax}`;
        const cachedCrop = cache.croppedFiles.get(cropKey);
        if (cachedCrop) {
          productImages.push(cachedCrop);
        } else {
          try {
            const cropped = await cropImageFileByBox(srcFile, box, { outputName: name, signal: active });
            cache.croppedFiles.set(cropKey, cropped);
            productImages.push(cropped);
          } catch { /* Headless/decode fallback: skip cropped product thumbnail. */ }
        }
      }
    }
    items.push({
      name,
      quantity: raw.quantity,
      referenceUnitPriceMinor: raw.unitPriceMinor ?? null,
      maxUnitPriceMinor: raw.maxUnitPriceMinor ?? null,
      productImages,
    });
    persistedItems.push({ itemName: name, quantity: raw.quantity, unitPriceMinor: raw.unitPriceMinor ?? null });
  }
  if (items.length === 0) throw new Error('MISSING_ITEMS');

  // Joined booths store metadata, notes, and catalog images on `booth.joinedBooth`.
  const existingMeta = resolved.joinedPartner ? resolved.booth.joinedBooth : resolved.booth;
  const existingName = existingMeta?.boothName ?? null;
  const nextBoothName = proposal.boothName?.trim() || undefined;
  const existingUrl = existingMeta?.boothInfoUrl ?? existingMeta?.boothURL ?? null;
  const normalizedUrl = !existingUrl && proposal.boothInfoUrl ? normalizeBoothInfoUrl(proposal.boothInfoUrl) : null;
  const existingCatalogPaths = (existingMeta?.catalogImages ?? []).map(img => img.path).filter(Boolean);
  const existingNote = existingMeta?.note;
  const referencedFiles = [...new Set(proposal.items.map(it => it.imageIndex).filter((i): i is number => typeof i === 'number' && i >= 0 && i < sourceFiles.length))]
    .map(i => sourceFiles[i]).filter((file): file is File => file !== null);
  const catalogSourceFiles = referencedFiles.length > 0 ? referencedFiles : sourceFiles.filter((file): file is File => file !== null);
  const attachCatalog = options.attachCatalogImages !== false && catalogSourceFiles.length > 0 && existingCatalogPaths.length === 0;

  const draft: TaskEntryDraft = {
    boothId: resolved.booth.id,
    ...(resolved.joinedPartner ? { joinedBoothId: resolved.joinedPartner.id } : {}),
    ...(nextBoothName && nextBoothName !== existingName ? { boothName: nextBoothName, expectedBoothName: existingName } : {}),
    ...(normalizedUrl ? { boothInfoUrl: normalizedUrl } : {}),
    ...(attachCatalog ? {
      catalogImages: catalogSourceFiles.slice(0, 3),
      catalogImagesHd: true,
      ...(existingNote ? { boothNote: { text: existingNote.text, version: existingNote.version ?? null } } : {}),
    } : {}),
    customerName: proposal.customerName!.trim(),
    priority: proposal.priority ?? 'normal',
    ...(proposal.orderNote?.trim() ? { orderNote: { text: proposal.orderNote.trim(), images: [] } } : {}),
    items,
  };

  const taskIds = await cache.writer(draft, active);
  return {
    taskIds, eventId: scope.eventId, boothCode: resolved.resolvedCode, itemCount: items.length,
    customerName: draft.customerName, executedAt: new Date().toISOString(), items: persistedItems,
  };
}

export type AtomicProposalConfirmOutcome =
  | { status: 'executed'; executedResult: CopilotExecutedResult; statusSaveError?: unknown }
  | { status: 'already_resolved'; proposalStatus: CopilotProposalStatus; executedResult: CopilotExecutedResult | null }
  | { status: 'in_progress' };

function isDefinitePreCommitFailure(cause: unknown): boolean {
  if (cause instanceof TaskEntryConflictError) return true;
  const msg = cause instanceof Error ? cause.message : '';
  return /^(?:MISSING_EVENT|MISSING_BOOTH|MISSING_CUSTOMER|MISSING_ITEMS|BOOTH_NOT_FOUND)$/.test(msg)
    || msg.startsWith('当前账号无法') || msg.startsWith('活动或该活动日当前无法接收新任务')
    || msg.startsWith('有图片尚未保存成功') || msg.startsWith('请核对摊位')
    || msg.startsWith('暂时无法读取活动摊位');
}

/** Atomically claims a cloud-synced proposal lease before writing tasks with a proposal-keyed operationId. */
export async function confirmCopilotProposalAtomically(input: {
  client: SupabaseClient; userId: string; messageId: string; proposal: CopilotProposal;
  sourceFiles?: readonly File[]; sourceAttachments?: readonly CopilotAttachment[]; attachCatalogImages?: boolean; signal?: AbortSignal;
}): Promise<AtomicProposalConfirmOutcome> {
  const preErr = validateCopilotProposal(input.proposal);
  if (preErr) throw new Error(preErr);
  const claimToken = createCopilotUuid();
  const claim = await claimCopilotProposalExecution(
    input.client, input.userId, input.messageId, claimToken, 90,
    { teamId: input.proposal.teamId, eventId: input.proposal.eventId }, input.signal,
  );
  if (!claim.claimed) {
    return claim.reason === 'already_resolved'
      ? { status: 'already_resolved', proposalStatus: claim.proposalStatus, executedResult: claim.executedResult }
      : { status: 'in_progress' };
  }
  let executedResult: CopilotExecutedResult;
  try {
    executedResult = await executeCopilotTaskProposal(input.client, input.userId, input.proposal, {
      writerKey: input.messageId, operationId: claim.operationId, sourceFiles: input.sourceFiles,
      sourceAttachments: input.sourceAttachments, attachCatalogImages: input.attachCatalogImages, signal: input.signal,
    });
  } catch (cause) {
    // Only release on definite pre-commit rejections; uncertain timeouts keep the lease until expiry or receipt reconciliation.
    if (isDefinitePreCommitFailure(cause)) {
      await releaseCopilotProposalClaim(input.client, input.userId, input.messageId, claim.claimToken);
    }
    throw cause;
  }
  try {
    await updateCopilotProposalStatus(input.client, input.userId, input.messageId, 'executed', executedResult, input.signal);
    return { status: 'executed', executedResult };
  } catch (statusSaveError) {
    return { status: 'executed', executedResult, statusSaveError };
  }
}
