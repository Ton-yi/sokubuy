import type { SupabaseClient } from '@supabase/supabase-js';
import type { TaskManagementScope } from './task-management.ts';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import {
  ensureDayBoothDictionariesLoaded, loadTaskEntryBoothMeta, loadTaskEntryCatalog, prepareTaskEntryCommand,
  type TaskEntryBooth, type TaskEntryCatalog, type TaskEntryDraft, type TaskEntryHall,
} from './task-entry.ts';
import { catalogLookupIndex, cleanTaskEntryBoothLookup, formatJoinedBoothCode, taskEntryBoothCandidates } from './task-entry-booth.ts';
import { priorityForMode } from './copilot-replies.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { rpcAsMember, MemberRpcFailure } from './member-operations.ts';
import { cropImageFileByBox } from './tweet-ai-cropper.ts';
import type { TweetAiCropBox } from './tweet-ai-autofill.ts';
import {
  claimCopilotProposalExecution, createCopilotUuid, downloadCopilotAttachmentFile, releaseCopilotProposalClaim, COPILOT_MAX_IMAGES,
  type CopilotAttachment, type CopilotBoothCandidate, type CopilotBoothMatch, type CopilotCropBox,
  type CopilotExecutedResult, type CopilotProposal, type CopilotProposalStatus,
} from './ai-copilot.ts';

export type ResolvedProposalBooth = { hall: TaskEntryHall; booth: TaskEntryBooth; joinedPartner?: TaskEntryBooth; resolvedCode: string };

export type CopilotRealtimeBoothLookupInput = {
  teamId: string;
  eventId: string;
  eventDay?: string | null;
  hallName?: string | null;
  boothCode: string;
  boothName?: string | null;
};

export type CopilotRealtimeBoothLookupResult = {
  match: CopilotBoothMatch | null;
  candidates: CopilotBoothCandidate[];
};

function readBoothCandidate(value: unknown): CopilotBoothCandidate | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string' ? row[key].trim() || null : null;
  const boothId = text('boothId'), boothCode = text('boothCode');
  if (!boothId || !boothCode) return null;
  const reason = text('reason');
  return {
    boothId, boothCode, joinedBoothId: text('joinedBoothId'), hallId: text('hallId'),
    hallName: text('hallName'), eventDay: text('eventDay'), existingBoothName: text('existingBoothName'),
    ...(reason === 'exact' || reason === 'tolerant' || reason === 'hall_stripped' || reason === 'homoglyph'
      || reason === 'circle_lookup' || reason === 'nearby' ? { reason } : {}),
  };
}

export async function lookupCopilotBoothRealtime(
  client: SupabaseClient,
  userId: string,
  input: CopilotRealtimeBoothLookupInput,
  signal?: AbortSignal,
): Promise<CopilotRealtimeBoothLookupResult> {
  const empty: CopilotRealtimeBoothLookupResult = { match: null, candidates: [] };
  signal?.throwIfAborted();
  if (!input.teamId?.trim() || !input.eventId?.trim() || (!input.boothCode?.trim() && !input.boothName?.trim())) return empty;
  try {
    const { data, error } = await rpcAsMember(client, userId, 'ai_copilot_lookup_booth', {
      p_team_id: input.teamId, p_event_id: input.eventId, p_event_day: input.eventDay?.trim() || null,
      p_hall_name: input.hallName?.trim() || null, p_booth_code: input.boothCode?.trim() || null,
      p_circle_name: input.boothName?.trim() || null,
    }, signal);
    signal?.throwIfAborted();
    if (error || !data || typeof data !== 'object') return empty;
    const hit = data.matched === true && data.match?.matched !== false && readBoothCandidate(data.match);
    if (hit) return { match: { ...hit, matched: true }, candidates: [] };
    const candidates: CopilotBoothCandidate[] = [];
    for (const row of Array.isArray(data.candidates) ? data.candidates : []) {
      const item = readBoothCandidate(row);
      if (item && !candidates.some(c => c.boothId === item.boothId && c.joinedBoothId === item.joinedBoothId)) candidates.push(item);
      if (candidates.length === 3) break;
    }
    return { match: null, candidates };
  } catch {
    signal?.throwIfAborted();
    return empty;
  }
}

export function copilotCropBoxToTweetAiCropBox(box: CopilotCropBox, imageIndex: number): TweetAiCropBox | null {
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return null;
  const start = (v: number) => Math.max(0, Math.min(990, Math.round(v * 1000)));
  const end = (min: number, v: number) => Math.max(min + 10, Math.min(1000, Math.round(v * 1000)));
  const xmin = start(box.x), ymin = start(box.y);
  const xmax = end(xmin, box.x + box.width), ymax = end(ymin, box.y + box.height);
  return { imageIndex, xmin, ymin, xmax, ymax };
}

export function validateCopilotProposal(proposal: CopilotProposal): string | null {
  if (!proposal.teamId || !proposal.eventId) return 'MISSING_EVENT';
  if (!proposal.boothCode || !proposal.boothCode.trim()) return 'MISSING_BOOTH';
  if (!proposal.customerName || !proposal.customerName.trim()) return 'MISSING_CUSTOMER';
  if (proposal.canManageEvent === false || ['readonly_member', 'unjoined_team_event'].includes(proposal.targetEventAccess ?? '')
    || ['runner_only', 'unjoined_joinable', 'unjoined_passphrase'].includes(proposal.eventAccessStatus ?? '')) return 'NO_PERMISSION';
  if (!proposal.items.length || proposal.items.some(it => !it.itemName.trim() || !Number.isInteger(it.quantity) || it.quantity < 1)) return 'MISSING_ITEMS';
  return null;
}

function normalizeJoinedResolution(
  index: ReturnType<typeof catalogLookupIndex>, hall: TaskEntryHall, booth: TaskEntryBooth, explicitPartnerId?: string | null,
): ResolvedProposalBooth {
  const jb = booth.joinedBooth;
  if (jb) {
    const left = index.byId.get(jb.boothIds[0])?.booth ?? booth;
    const right = index.byId.get(jb.boothIds[1])?.booth;
    return { hall, booth: left, joinedPartner: right?.id !== left.id ? right : undefined, resolvedCode: jb.code };
  }
  if (explicitPartnerId && explicitPartnerId !== booth.id) {
    const partner = index.byId.get(explicitPartnerId);
    if (partner?.hall === hall && partner.booth.cellId === booth.cellId) {
      return { hall, booth, joinedPartner: partner.booth, resolvedCode: formatJoinedBoothCode(booth, partner.booth) };
    }
  }
  return { hall, booth, resolvedCode: booth.code };
}

export function findCatalogBoothForProposal(
  catalog: TaskEntryCatalog, proposal: Pick<CopilotProposal, 'boothCode' | 'hallName' | 'eventDay' | 'boothMatch'>,
): ResolvedProposalBooth | null {
  const index = catalogLookupIndex(catalog);
  const requestedDay = proposal.eventDay?.trim() || null;
  const found = proposal.boothMatch?.boothId && index.byId.get(proposal.boothMatch.boothId);
  if (found && (!requestedDay || found.hall.day === requestedDay)) {
    return normalizeJoinedResolution(index, found.hall, found.booth, proposal.boothMatch?.joinedBoothId);
  }
  const rawCode = proposal.boothCode?.trim() ?? '';
  if (!rawCode) return null;
  const lookup = cleanTaskEntryBoothLookup(rawCode);
  const hallHint = proposal.hallName?.trim() || lookup.hallHint;
  const eligibleHalls = catalog.halls.filter(h => h.boothsLoaded !== false && h.booths.length && (!requestedDay || h.day === requestedDay));
  const preferred = hallHint ? eligibleHalls.filter(h => matchesHall(h, hallHint)) : [];
  for (const code of new Set([rawCode, lookup.cleanedCode, lookup.strippedCode])) {
    if (!code) continue;
    const matches = matchHalls(index, code === lookup.strippedCode && preferred.length ? preferred : eligibleHalls, code);
    if (!matches.size) continue;
    const hits = [...matches.values()];
    if (hits.length === 1) return hits[0];
    const narrowed = hits.filter(hit => preferred.includes(hit.hall));
    return narrowed.length === 1 ? narrowed[0] : null;
  }
  return null;
}

function matchesHall(h: TaskEntryHall, hint: string) {
  const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/东/g, '東').replace(/ホール|[館馆\s]/gu, '');
  const target = key(hint);
  if (!target) return false;
  const name = key(h.name);
  if (name.includes(target)) return true;
  if (/^[東西南][1-8]$/u.test(target) && name.includes(target[0]) && name.includes(target[1])) return true;
  // 東京ビッグサイト is shared by west and south halls as well.
  return !/^[東西南]\d?$/u.test(target) && key(h.venueName).includes(target);
}
function matchHalls(index: ReturnType<typeof catalogLookupIndex>, halls: readonly TaskEntryHall[], rawCode: string) {
  const matches = new Map<string, ResolvedProposalBooth>();
  for (const hall of halls) {
    const { joined, match } = taskEntryBoothCandidates(hall.booths, rawCode, hall.numbering);
    const resolved = joined ? { hall, booth: joined.left, joinedPartner: joined.right, resolvedCode: joined.code }
      : match ? normalizeJoinedResolution(index, hall, match) : null;
    if (resolved) matches.set(resolved.booth.id, resolved);
  }
  return matches;
}

export async function resolveProposalCatalogBooth(
  scope: TaskManagementScope, proposal: CopilotProposal, signal: AbortSignal, catalogs?: Map<string, TaskEntryCatalog>,
) {
  const resolvedDay = proposal.eventDay?.trim() || proposal.boothMatch?.eventDay?.trim() || undefined;
  if (!resolvedDay && proposal.boothMatch?.boothId) {
    const meta = await loadTaskEntryBoothMeta(scope, proposal.boothMatch.boothId, signal);
    if (meta?.mapId) {
      const catalog = await loadTaskEntryCatalog(scope, signal, { activeDay: meta.day ?? undefined, mapIds: new Set([meta.mapId]), loadAllDays: false });
      const resolved = findCatalogBoothForProposal(catalog, { ...proposal, eventDay: proposal.eventDay ?? meta.day });
      if (resolved) return { catalog, resolved };
    }
  }
  const key = JSON.stringify([scope.teamId, scope.eventId, resolvedDay]);
  let catalog = catalogs?.get(key) ?? await loadTaskEntryCatalog(scope, signal, { ...(resolvedDay ? { activeDay: resolvedDay } : {}), loadAllDays: false });
  catalogs?.set(key, catalog);
  if (resolvedDay) return { catalog, resolved: findCatalogBoothForProposal(catalog, { ...proposal, eventDay: resolvedDay }) };
  const hydrate = async (halls: readonly TaskEntryHall[]) => {
    for (const day of new Set(halls.filter(h => h.boothsLoaded === false).map(h => h.day))) {
      catalog = await ensureDayBoothDictionariesLoaded(catalog, scope, day, signal);
      catalogs?.set(key, catalog);
    }
  };
  const rawCode = proposal.boothCode?.trim() ?? '';
  const lookup = cleanTaskEntryBoothLookup(rawCode);
  const hint = proposal.hallName?.trim() || lookup.hallHint;
  const hintHalls = hint ? catalog.halls.filter(h => matchesHall(h, hint)) : [];
  await hydrate(hintHalls);
  if (hint && hintHalls.length) {
    const halls = catalog.halls.filter(h => h.boothsLoaded !== false && h.booths.length && matchesHall(h, hint));
    for (const code of new Set([rawCode, lookup.cleanedCode])) {
      const matches = matchHalls(catalogLookupIndex(catalog), halls, code);
      if (matches.size) return { catalog, resolved: matches.size === 1 ? [...matches.values()][0] : null };
    }
    // A numbered hall cannot be a literal booth prefix. Bare 東/西/南 can.
    if (lookup.strippedCode && /\d$/.test(lookup.hallHint ?? '')) {
      const matches = matchHalls(catalogLookupIndex(catalog), halls, lookup.strippedCode);
      return { catalog, resolved: matches.size === 1 ? [...matches.values()][0] : null };
    }
  }
  await hydrate(catalog.halls);
  return { catalog, resolved: findCatalogBoothForProposal(catalog, proposal) };
}

type ProposalInput = {
  client: SupabaseClient; userId: string; messageId: string; proposal: CopilotProposal;
  sourceFiles?: readonly File[]; sourceAttachments?: readonly CopilotAttachment[]; attachCatalogImages?: boolean; signal?: AbortSignal;
};
type TouchedBooth = { wroteNote?: boolean; wroteName?: boolean; wroteUrl?: boolean };
type ExecutionCache = { catalogs: Map<string, TaskEntryCatalog>; downloads: Map<string, File>; touched: Map<string, TouchedBooth> };
type Claimed = { input: ProposalInput; claimToken: string; operationId: string };
type Completed = { id: string; executedResult: CopilotExecutedResult };
export type AtomicProposalConfirmOutcome =
  | { status: 'executed'; executedResult: CopilotExecutedResult }
  | { status: 'already_resolved'; proposalStatus: CopilotProposalStatus; executedResult: CopilotExecutedResult | null }
  | { status: 'in_progress' };

/** Indices always refer to the original question, even when a booth uses only one of eight images. */
async function prepareImages(
  input: ProposalInput, attach: boolean, batch: boolean, cache: ExecutionCache, signal: AbortSignal,
) {
  const { proposal, sourceFiles, sourceAttachments, client, userId } = input;
  const count = Math.max(sourceFiles?.length ?? 0, sourceAttachments?.length ?? 0);
  const allowed = new Set(proposal.imageIndices ?? (batch
    ? proposal.items.flatMap(it => it.imageIndex == null ? [] : [it.imageIndex])
    : Array.from({ length: count }, (_, i) => i)));
  async function read(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= COPILOT_MAX_IMAGES || !allowed.has(index)) throw new Error('IMAGE_UNAVAILABLE');
    const attachment = sourceAttachments?.[index];
    let file = sourceFiles?.[index];
    if (!file && attachment) {
      file = cache.downloads.get(attachment.path) ?? await downloadCopilotAttachmentFile(client, userId, attachment, signal);
      cache.downloads.set(attachment.path, file);
    }
    if (!file) throw new Error('IMAGE_UNAVAILABLE');
    return file;
  }
  const catalogImages: File[] = [];
  const items: TaskEntryDraft['items'] = [];
  try {
    if (attach) for (const index of allowed) catalogImages.push(await read(index));
    for (const raw of proposal.items) {
      const name = raw.itemName.trim();
      const productImages: File[] = [];
      if (raw.cropBox) {
        const index = raw.imageIndex ?? -1;
        const box = copilotCropBoxToTweetAiCropBox(raw.cropBox, index);
        if (!box) throw new Error('IMAGE_UNAVAILABLE');
        productImages.push(await cropImageFileByBox(await read(index), box, { outputName: name, signal }));
      }
      items.push({ name, quantity: raw.quantity, referenceUnitPriceMinor: raw.unitPriceMinor ?? null,
        maxUnitPriceMinor: raw.maxUnitPriceMinor ?? null, productImages });
    }
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('IMAGE_UNAVAILABLE', { cause });
  }
  return { catalogImages, items };
}

async function stageProposal({ input, operationId, claimToken }: Claimed, batch: boolean, cache: ExecutionCache, signal: AbortSignal) {
  const { proposal, client, userId } = input;
  const teamId = proposal.teamId!, eventId = proposal.eventId!;
  const scope = { client, userId, teamId, eventId };
  const { catalog, resolved } = await resolveProposalCatalogBooth(scope, proposal, signal, cache.catalogs);
  if (!resolved) throw new Error('BOOTH_NOT_FOUND');
  if (!catalog.canAdd || resolved.hall.canAdd === false) throw new Error('NO_PERMISSION');
  const meta = resolved.joinedPartner ? resolved.booth.joinedBooth : resolved.booth;
  const boothKey = `${teamId}:${eventId}:${resolved.booth.id}:${resolved.joinedPartner?.id ?? ''}`;
  const prior = batch ? cache.touched.get(boothKey) : undefined;
  const existingName = meta?.boothName ?? null, nextName = proposal.boothName?.trim();
  const writeName = Boolean(!prior?.wroteName && nextName && nextName !== existingName);
  const url = !prior?.wroteUrl && !meta?.boothInfoUrl && !meta?.boothURL && proposal.boothInfoUrl ? normalizeBoothInfoUrl(proposal.boothInfoUrl) : null;
  const attach = !prior?.wroteNote && input.attachCatalogImages !== false && !meta?.catalogImages?.length;
  const { catalogImages, items } = await prepareImages(input, attach, batch, cache, signal);
  if (batch && (writeName || url || catalogImages.length)) {
    cache.touched.set(boothKey, { wroteName: Boolean(prior?.wroteName || writeName),
      wroteUrl: Boolean(prior?.wroteUrl || url), wroteNote: Boolean(prior?.wroteNote || catalogImages.length) });
  }
  const draft: TaskEntryDraft = {
    boothId: resolved.booth.id, ...(resolved.joinedPartner ? { joinedBoothId: resolved.joinedPartner.id } : {}),
    ...(writeName ? { boothName: nextName, expectedBoothName: existingName } : {}),
    ...(url ? { boothInfoUrl: url } : {}),
    ...(catalogImages.length ? {
      catalogImages, catalogImagesHd: true,
      ...(meta?.note ? { boothNote: { text: meta.note.text, version: meta.note.version ?? null } } : {}),
    } : {}),
    customerName: proposal.customerName!.trim(), priority: priorityForMode(proposal.priority ?? 'normal', proposal.priorityMode),
    ...(proposal.orderNote?.trim() ? { orderNote: { text: proposal.orderNote.trim(), images: [] } } : {}),
    items,
  };
  const prepared = await prepareTaskEntryCommand(scope, operationId, draft, signal);
  return { teamId, eventId, operationId, command: { ...prepared, copilot: { claimToken, boothCode: resolved.resolvedCode } } };
}

async function commitProposals(claims: Claimed[], signal: AbortSignal): Promise<Completed[]> {
  const { client, userId } = claims[0].input;
  const batch = claims.length > 1;
  const cache: ExecutionCache = { catalogs: new Map(), downloads: new Map(), touched: new Map() };
  const entries: Awaited<ReturnType<typeof stageProposal>>[] = [];
  for (const claim of claims) entries.push(await stageProposal(claim, batch, cache, signal));
  const [entry] = entries;
  const { data: raw, error, status } = await withFieldRequestDeadline(signal, deadline => rpcAsMember(
    client, userId, batch ? 'ai_copilot_commit_batch' : 'task_entry_add',
    batch ? { p_entries: entries } : {
      p_team_id: entry.teamId, p_event_id: entry.eventId, p_operation_id: entry.operationId, p_command: entry.command,
    }, deadline,
  ));
  await mapRequestBearer(client, userId, signal);
  if (error) {
    if (error.code === 'PT409') throw new Error('PROPOSAL_CONFLICT');
    if (error.code === '42501') throw new Error('NO_PERMISSION');
    if (error.code === '23503') throw new Error('IMAGE_UNAVAILABLE');
    throw new MemberRpcFailure('COPILOT_COMMIT_FAILED', error.code, status);
  }
  const data = raw as { taskIds?: string[]; executedResult?: CopilotExecutedResult; results?: Completed[] } | null;
  const results: Completed[] = batch ? data?.results ?? [] : [];
  if (!batch && data?.executedResult) results.push({ id: entry.operationId, executedResult: data.executedResult });
  if (!batch && !data?.executedResult && Array.isArray(data?.taskIds)) {
    const { proposal } = claims[0].input;
    results.push({ id: entry.operationId, executedResult: {
      taskIds: data.taskIds, eventId: entry.eventId, boothCode: entry.command.copilot.boothCode,
      customerName: proposal.customerName!.trim(), itemCount: proposal.items.length, executedAt: new Date().toISOString(),
      items: proposal.items.map(({ itemName, quantity, unitPriceMinor }) => ({ itemName: itemName.trim(), quantity, unitPriceMinor })),
    } });
  }
  if (!Array.isArray(results) || results.length !== claims.length) throw new Error('COPILOT_COMMIT_FAILED');
  return entries.map(({ operationId, eventId, command }) => {
    const result = results.find(row => row?.id === operationId);
    const ids = result?.executedResult?.taskIds;
    const items = 'items' in command ? command.items : [];
    if (!result || result.executedResult?.eventId !== eventId || !Array.isArray(ids)
      || ids.length !== items.length || !ids.every((id, i) => id === items[i].taskId)) {
      throw new Error('COPILOT_COMMIT_FAILED');
    }
    return result;
  });
}

async function confirmProposals(inputs: ProposalInput[]): Promise<Completed[] | Exclude<AtomicProposalConfirmOutcome, { status: 'executed' }>> {
  const { userId, client } = inputs[0];
  if (new Set(inputs.map(it => it.messageId)).size !== inputs.length) throw new Error('PROPOSAL_CONFLICT');
  for (const input of inputs) {
    if (input.userId !== userId || input.client !== client) throw new Error('NO_PERMISSION');
    const issue = validateCopilotProposal(input.proposal);
    if (issue) throw new Error(issue);
  }
  const signals = inputs.flatMap(it => it.signal ? [it.signal] : []);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0] ?? new AbortController().signal;
  const claimed: Claimed[] = [];
  try {
    for (const input of inputs) {
      const { messageId, proposal } = input;
      const token = createCopilotUuid();
      // Keep our token even if the server grants the claim and its acknowledgement is lost.
      claimed.push({ input, claimToken: token, operationId: messageId });
      const claim = await withFieldRequestDeadline(signal, deadline =>
        claimCopilotProposalExecution(client, userId, messageId, token, 300,
          { teamId: proposal.teamId, eventId: proposal.eventId }, deadline));
      if (!claim.claimed) {
        claimed.pop();
        if (inputs.length > 1) throw new Error('PROPOSAL_CONFLICT');
        return claim.reason === 'already_resolved'
          ? { status: 'already_resolved', proposalStatus: claim.proposalStatus, executedResult: claim.executedResult }
          : { status: 'in_progress' };
      }
      if (claim.operationId !== messageId || token !== claim.claimToken) throw new Error('PROPOSAL_CONFLICT');
    }
    return await commitProposals(claimed, signal);
  } catch (cause) {
    // The commit RPC validates and resolves each lease in the same transaction as its task write.
    const cleanup = AbortSignal.timeout(5_000);
    await Promise.all(claimed.map(({ input, claimToken }) =>
      releaseCopilotProposalClaim(client, userId, input.messageId, claimToken, cleanup)));
    throw cause;
  }
}

export async function confirmCopilotProposalAtomically(input: ProposalInput): Promise<AtomicProposalConfirmOutcome> {
  const result = await confirmProposals([input]);
  return Array.isArray(result) ? { status: 'executed', executedResult: result[0].executedResult } : result;
}

export async function confirmCopilotBatchAtomically(inputs: ProposalInput[]): Promise<Completed[]> {
  if (inputs.length < 2 || inputs.length > 8) throw new Error('PROPOSAL_CONFLICT');
  const results = await confirmProposals(inputs);
  if (!Array.isArray(results)) throw new Error('PROPOSAL_CONFLICT');
  return results;
}

export async function executeCopilotTaskProposal(
  client: SupabaseClient, userId: string, proposal: CopilotProposal,
  options: Omit<ProposalInput, 'client' | 'userId' | 'proposal' | 'messageId'> & { writerKey?: string; operationId?: string } = {},
): Promise<CopilotExecutedResult> {
  const messageId = options.operationId ?? options.writerKey;
  if (!messageId) throw new Error('PROPOSAL_CONFLICT');
  const outcome = await confirmCopilotProposalAtomically({ ...options, client, userId, proposal, messageId });
  if (outcome.status === 'in_progress' || !outcome.executedResult) throw new Error('PROPOSAL_CONFLICT');
  return outcome.executedResult;
}
