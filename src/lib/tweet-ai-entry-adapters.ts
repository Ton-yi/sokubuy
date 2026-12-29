import { normalizeBoothCodeInput } from '../domain/booths.ts';
import type { DemandPriority } from '../domain/priority.ts';
import { extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl, resolveBoothInfoUrl } from './booth-info-url.ts';
import type { BoothManagementDraft } from './booth-management.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import {
  CUSTOMER_PORTAL_MAX_CATALOG_IMAGES,
  CUSTOMER_PORTAL_MAX_DEMAND_IMAGES,
  CustomerPortalConflictError,
  type CustomerPortalAddDraft,
  type CustomerPortalAddItemDraft,
  type CustomerPortalAddResult,
  type CustomerPortalCatalog,
  type CustomerPortalCatalogBooth,
  type CustomerPortalDemandImageUploadResult,
  type CustomerPortalDemandImageUploadScope,
} from './customer-portal.ts';
import { normalizeFieldChatBoothCode } from './field-chat-booths.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import { taskCatalogImages } from './field-task-images.ts';
import { catalogLookupIndex, formatJoinedBoothCode, hallBoothIndex, taskEntryBoothCandidates } from './task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryHall } from './task-entry.ts';
import {
  classifyAutofillSourceUrl,
  parseTweetAutofillUrl,
  type ClassifiedAutofillSourceUrl,
  type ParsedTweetAutofillUrl,
  type TweetAiBoothMatch,
  type TweetAiCropBox,
} from './tweet-ai-autofill.ts';

export type TweetAiAdapterConfirmedProduct = {
  name: string;
  referenceUnitPriceMinor: number | null;
  quantity: number;
  purchaseLimitText: string | null;
  croppedImageFile: File | null;
  cropBox: TweetAiCropBox | null;
};

export type TweetAiAdapterApplyPayload = {
  eventDay: string | null;
  hallId: string | null;
  hallName: string | null;
  boothCode: string | null;
  circleName: string | null;
  boothInfoUrl: string | null;
  boothNotice: string | null;
  products: TweetAiAdapterConfirmedProduct[];
  catalogImageFiles: File[];
  uploadCatalogImages: boolean;
  boothMatch: TweetAiBoothMatch | null;
  hasPersonalPurchaseNote: boolean;
};

export type TweetAiResolvedBoothState = {
  matched: boolean;
  boothId?: string | null;
  joinedBoothId?: string | null;
  existingBoothName?: string | null;
  existingBoothInfoUrl?: string | null;
  hasCatalogImages: boolean;
};

export type FieldBoothExistingMeta = {
  boothName: string | null;
  boothInfoUrl: string | null;
  hasCatalogImages: boolean;
};

export type FieldPendingBoothMeta = {
  boothName: string | null;
  boothInfoUrl: string | null;
  catalogImageFiles: readonly File[];
};

export type PortalUploadDraftTracker = {
  add: (path: string) => void;
  commit: (paths?: readonly string[]) => void;
  retain: (paths?: readonly string[]) => void;
};

export type ResolvedEntryLocation = {
  matched: boolean;
  lockedDayBlocked: boolean;
  day: string | null;
  hallId: string | null;
  boothCode: string | null;
  boothId: string | null;
  partnerBoothId: string | null;
  joinedBoothId: string | null;
  boothNoteKey: string | null;
  supportsBoothInfoUrl: boolean;
  existingBoothName: string | null;
  existingBoothInfoUrl: string | null;
  existingBoothNoteText: string;
  existingBoothNoteVersion: string | null;
  hasCatalogImages: boolean;
  existingCatalogUploadCount: number;
};

const MAX_NOTE_LENGTH = 2000;
const MAX_PRODUCTS_DEFAULT = 50;
const MAX_QUANTITY = 1_000_000;
export const PORTAL_MAX_UNUSED_UPLOADS = 20;
const LIMIT_KEYWORD_RE = /(?:限[购購]|制限|每人|1人|一人|お一人|limit|max|最多|限\s*\d)/iu;
const TEXT_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

function normalizeTextKey(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

function clampByCodePoints(text: string, maxLength: number): string {
  const chars = [...text];
  return chars.length <= maxLength ? text : chars.slice(0, maxLength).join('');
}

function clampQuantity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_QUANTITY, Math.trunc(value)));
}

function normalizeHallNameKey(name: string | null | undefined): string {
  return (name ?? '').normalize('NFKC').replace(/[\s·・\-_/]+/gu, '').toLowerCase();
}

/**
 * Extracts a valid X / Twitter status URL from raw input text (either direct URL or pasted snippet).
 */
export function detectTweetUrlFromInput(text: string | null | undefined): ParsedTweetAutofillUrl | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const direct = parseTweetAutofillUrl(text);
  if (direct) return direct;
  const extracted = extractBoothInfoUrlFromPaste(text);
  if (!extracted) return null;
  return parseTweetAutofillUrl(extracted.url);
}

/**
 * Extracts a safe public AI autofill source URL (X/Twitter status, Booth, Melonbooks, Pixiv, Circle.ms,
 * generic webpage, or direct image URL) from raw input text.
 */
export function detectPublicAutofillUrlFromInput(text: string | null | undefined): ClassifiedAutofillSourceUrl | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const direct = classifyAutofillSourceUrl(text);
  if (direct) return direct;
  const extracted = extractBoothInfoUrlFromPaste(text);
  if (!extracted) return null;
  return classifyAutofillSourceUrl(extracted.url);
}

/**
 * Appends note segments to an existing note without duplicating text already present.
 */
export function mergeUniqueNoteSegments(
  existingNote: string,
  segments: readonly (string | null | undefined)[],
  maxLength = MAX_NOTE_LENGTH,
): string {
  const base = existingNote.trim();
  const existingLines = base ? base.split(/\r?\n/u).map(line => line.trim()).filter(Boolean) : [];
  const seenKeys = new Set(existingLines.map(normalizeTextKey));
  const combinedKey = normalizeTextKey(base);
  const additions: string[] = [];

  for (const raw of segments) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = normalizeTextKey(cleaned);
    if (!key || seenKeys.has(key) || (combinedKey && combinedKey.includes(key))) continue;
    seenKeys.add(key);
    additions.push(cleaned);
  }

  if (!additions.length) return existingNote;
  const merged = base ? `${base}\n${additions.join('\n')}` : additions.join('\n');
  return clampByCodePoints(merged, maxLength);
}

/**
 * Formats per-product purchase limits into concise, deduplicated note lines.
 * Purchase limit text is strictly kept in notes and never mapped to `maxUnitPriceMinor`.
 */
export function collectPurchaseLimitNoteLines(
  products: readonly Pick<TweetAiAdapterConfirmedProduct, 'name' | 'purchaseLimitText'>[],
): string[] {
  const entries = products
    .map(product => ({
      name: product.name.trim(),
      limit: (product.purchaseLimitText ?? '').trim(),
    }))
    .filter(entry => entry.limit.length > 0);

  if (!entries.length) return [];

  const uniqueLimitKeys = new Set(entries.map(entry => normalizeTextKey(entry.limit)));
  const formatLimit = (limit: string) => (LIMIT_KEYWORD_RE.test(limit) ? limit : `限购：${limit}`);

  if (products.length === 1 || (uniqueLimitKeys.size === 1 && entries.length === products.length)) {
    return [formatLimit(entries[0]!.limit)];
  }

  const lines: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const label = entry.name ? `${entry.name}：${formatLimit(entry.limit)}` : formatLimit(entry.limit);
    const key = normalizeTextKey(label);
    if (!seen.has(key)) {
      seen.add(key);
      lines.push(label);
    }
  }
  return lines;
}

export function mergePurchaseLimitsIntoOrderNote(
  existingNote: string,
  products: readonly Pick<TweetAiAdapterConfirmedProduct, 'name' | 'purchaseLimitText'>[],
  maxLength = MAX_NOTE_LENGTH,
): string {
  const lines = collectPurchaseLimitNoteLines(products);
  if (!lines.length) return existingNote;
  return mergeUniqueNoteSegments(existingNote, lines, maxLength);
}

export function mergeBoothNoticeIntoNote(
  existingNote: string,
  boothNotice: string | null | undefined,
  maxLength = MAX_NOTE_LENGTH,
): string {
  if (typeof boothNotice !== 'string' || !boothNotice.trim()) return existingNote;
  if (normalizeTextKey(existingNote).includes(normalizeTextKey(boothNotice))) return existingNote;
  const combined = existingNote ? `${existingNote}\n${boothNotice}` : boothNotice;
  return clampByCodePoints(combined, maxLength);
}

function findPortalCatalogBooth(
  portalCatalog: CustomerPortalCatalog | null | undefined,
  boothId: string,
): CustomerPortalCatalogBooth | null {
  if (!portalCatalog) return null;
  const found = catalogLookupIndex(portalCatalog).byId.get(boothId)?.booth;
  return found?.id === boothId ? found : null;
}

export function findPortalCatalogSelectedBooth(
  portalCatalog: CustomerPortalCatalog | null | undefined,
  boothId: string | undefined,
  partnerId: string | undefined,
): FieldBoothExistingMeta | null {
  if (!portalCatalog || !boothId) return null;
  const booth = findPortalCatalogBooth(portalCatalog, boothId);
  if (!booth) return null;
  if (partnerId) {
    const joined = booth.joinedBooth ?? findPortalCatalogBooth(portalCatalog, partnerId)?.joinedBooth;
    if (joined && joined.boothIds.includes(boothId) && joined.boothIds.includes(partnerId)) {
      return {
        boothName: joined.boothName ?? null,
        boothInfoUrl: resolveBoothInfoUrl(joined),
        hasCatalogImages: Boolean(joined.hasCatalogImages),
      };
    }
    // Uncreated joined booth pair starts without shared metadata.
    return {
      boothName: null,
      boothInfoUrl: null,
      hasCatalogImages: false,
    };
  }
  return {
    boothName: booth.boothName ?? null,
    boothInfoUrl: resolveBoothInfoUrl(booth),
    hasCatalogImages: Boolean(booth.hasCatalogImages),
  };
}

type MatchedHallBooth = {
  hall: TaskEntryHall;
  booth: TaskEntryBooth;
  partnerBooth?: TaskEntryBooth;
  code: string;
};

/** Resolve physical halves before reading metadata. An inactive record alone doesn't join a single selection. */
export function resolveAiBoothPair(
  hall: TaskEntryHall, booth: TaskEntryBooth, partner?: TaskEntryBooth,
): MatchedHallBooth {
  const joined = booth.joinedBooth ?? partner?.joinedBooth;
  if (joined?.boothIds.length === 2 && (joined.hasTasks || partner)) {
    const { byId } = hallBoothIndex(hall.booths);
    const left = byId.get(joined.boothIds[0]);
    const right = byId.get(joined.boothIds[1]);
    if (left && right) {
      if (joined.hasTasks) return { hall, booth: left, partnerBooth: right, code: joined.code };
      booth = left;
      partner = right;
    }
  }
  if (partner && Boolean(booth.hasIndependentTasks) !== Boolean(partner.hasIndependentTasks)) {
    booth = booth.hasIndependentTasks ? booth : partner;
    partner = undefined;
  }
  return partner
    ? { hall, booth, partnerBooth: partner, code: joined?.code ?? formatJoinedBoothCode(booth, partner) }
    : { hall, booth, code: booth.code };
}

function matchBoothInHall(hall: TaskEntryHall, boothCode: string): MatchedHallBooth | null {
  const trimmed = boothCode.trim();
  if (!trimmed || !hall.booths.length) return null;
  const candidates = taskEntryBoothCandidates(hall.booths, trimmed, hall.numbering);
  if (candidates.joined) {
    return resolveAiBoothPair(hall, candidates.joined.left, candidates.joined.right);
  }
  if (candidates.match) {
    return resolveAiBoothPair(hall, candidates.match);
  }
  const normalizedTarget = normalizeBoothCodeInput(trimmed);
  if (!normalizedTarget) return null;
  const index = hallBoothIndex(hall.booths);
  const joined = index.byJoinedCode.get(normalizedTarget)?.joinedBooth;
  if (!joined) return null;
  const left = index.byId.get(joined.boothIds[0]);
  const right = index.byId.get(joined.boothIds[1]);
  return left && right ? resolveAiBoothPair(hall, left, right) : null;
}

function matchBoothByIds(
  halls: readonly TaskEntryHall[],
  boothId: string,
  joinedBoothId?: string | null,
): MatchedHallBooth | null {
  const { byId } = catalogLookupIndex({ halls });
  const direct = byId.get(boothId);
  if (joinedBoothId) {
    const partner = byId.get(joinedBoothId);
    const owner = partner?.booth.joinedBooth?.id === joinedBoothId ? partner : direct;
    const joined = owner?.booth.joinedBooth;
    if (joined && owner) {
      const left = byId.get(joined.boothIds[0])?.booth;
      const right = byId.get(joined.boothIds[1])?.booth;
      if (left && right) return resolveAiBoothPair(owner.hall, left, right);
    }
    if (direct && partner && direct.hall === partner.hall && direct.booth.id !== partner.booth.id) {
      return resolveAiBoothPair(direct.hall, direct.booth, partner.booth);
    }
  }
  return direct ? resolveAiBoothPair(direct.hall, direct.booth) : null;
}

function extractBoothMetaFromMatch(
  matched: MatchedHallBooth,
  portalCatalog?: CustomerPortalCatalog | null,
): {
  boothNoteKey: string;
  joinedBoothId: string | null;
  supportsBoothInfoUrl: boolean;
  existingBoothName: string | null;
  existingBoothInfoUrl: string | null;
  existingBoothNoteText: string;
  existingBoothNoteVersion: string | null;
  hasCatalogImages: boolean;
  existingCatalogUploadCount: number;
} {
  const { booth, partnerBooth } = matched;
  const isJoined = Boolean(partnerBooth);
  const boothNoteKey = partnerBooth ? `${booth.id}/${partnerBooth.id}` : booth.id;
  const joined = booth.joinedBooth ?? partnerBooth?.joinedBooth;
  const joinedRecord = partnerBooth && joined
    && joined.boothIds.includes(booth.id)
    && joined.boothIds.includes(partnerBooth.id)
    ? joined
    : undefined;
  const selected = isJoined ? joinedRecord : booth;
  const portalMeta = findPortalCatalogSelectedBooth(portalCatalog, booth.id, partnerBooth?.id);

  const existingBoothName = portalMeta ? portalMeta.boothName : (selected?.boothName ?? null);
  const existingBoothInfoUrl = portalMeta ? portalMeta.boothInfoUrl : resolveBoothInfoUrl(selected);
  const catalogImageCount = selected?.catalogImages?.length ?? 0;
  const noteImageCount = selected?.note?.images?.length ?? 0;
  const hasCatalogImages = portalMeta
    ? portalMeta.hasCatalogImages
    : (catalogImageCount > 0 || noteImageCount > 0);

  return {
    boothNoteKey,
    joinedBoothId: joinedRecord?.id ?? null,
    supportsBoothInfoUrl: Object.hasOwn(booth, 'boothInfoUrl'),
    existingBoothName,
    existingBoothInfoUrl,
    existingBoothNoteText: selected?.note?.text ?? '',
    existingBoothNoteVersion: selected?.note?.version ?? null,
    hasCatalogImages,
    existingCatalogUploadCount: noteImageCount,
  };
}

function candidateHallsForQuery(
  halls: readonly TaskEntryHall[],
  query: { eventDay?: string | null; hallId?: string | null; hallName?: string | null },
): TaskEntryHall[] {
  const dayFiltered = query.eventDay !== undefined && query.eventDay !== null
    ? halls.filter(hall => hall.day === query.eventDay)
    : [...halls];
  if (query.hallId) {
    const byId = dayFiltered.filter(hall => hall.id === query.hallId);
    if (byId.length) return byId;
  }
  if (query.hallName?.trim()) {
    const targetName = normalizeHallNameKey(query.hallName);
    const byName = dayFiltered.filter(hall => {
      const hallKey = normalizeHallNameKey(hall.name);
      const combinedKey = normalizeHallNameKey(`${hall.venueName}${hall.name}`);
      return hallKey === targetName || combinedKey === targetName || (targetName.length >= 2 && combinedKey.includes(targetName));
    });
    if (byName.length) return byName;
  }
  return dayFiltered;
}

/**
 * Resolves live booth state (existing name, info URL, hasCatalogImages) for TweetAiAutofillPanel's `boothContext.resolveBoothState`.
 */
export function resolveCatalogBoothStateForAi(
  halls: readonly TaskEntryHall[],
  query: { eventDay: string | null; hallId: string | null; boothCode: string | null },
  options?: { portalCatalog?: CustomerPortalCatalog | null },
): TweetAiResolvedBoothState | null {
  const code = query.boothCode?.trim();
  if (!code) return null;
  const scopedHalls = candidateHallsForQuery(halls, query);
  const matches: MatchedHallBooth[] = [];
  for (const hall of scopedHalls) {
    const matched = matchBoothInHall(hall, code);
    if (matched) matches.push(matched);
  }
  if (matches.length !== 1) return null;
  const target = matches[0]!;
  const meta = extractBoothMetaFromMatch(target, options?.portalCatalog);
  return {
    matched: true,
    boothId: target.booth.id,
    joinedBoothId: target.partnerBooth?.id ?? null,
    existingBoothName: meta.existingBoothName,
    existingBoothInfoUrl: meta.existingBoothInfoUrl,
    hasCatalogImages: meta.hasCatalogImages,
  };
}

/**
 * Resolves target day/hall/booth location when applying an AI payload into TaskEntryPanel or CustomerPortalPage.
 */
export function resolveEntryTargetLocationFromAi(
  halls: readonly TaskEntryHall[],
  payload: TweetAiAdapterApplyPayload,
  options?: {
    lockedDays?: readonly (string | null)[];
    requireCanAdd?: boolean;
    portalCatalog?: CustomerPortalCatalog | null;
  },
): ResolvedEntryLocation {
  const lockedDays = options?.lockedDays ?? [];
  const emptyResult: ResolvedEntryLocation = {
    matched: false,
    lockedDayBlocked: false,
    day: null,
    hallId: null,
    boothCode: null,
    boothId: null,
    partnerBoothId: null,
    joinedBoothId: null,
    boothNoteKey: null,
    supportsBoothInfoUrl: false,
    existingBoothName: null,
    existingBoothInfoUrl: null,
    existingBoothNoteText: '',
    existingBoothNoteVersion: null,
    hasCatalogImages: false,
    existingCatalogUploadCount: 0,
  };

  const eligibleHalls = options?.requireCanAdd
    ? halls.filter(hall => hall.canAdd !== false && (hall.boothsLoaded === false || hall.booths.length > 0))
    : [...halls];

  let found: MatchedHallBooth | null = null;
  const code = payload.boothCode?.trim() ?? '';

  // Prefer matching user-edited / confirmed day + hall + boothCode first.
  if (code) {
    const scopedHalls = candidateHallsForQuery(eligibleHalls, {
      eventDay: payload.eventDay,
      hallId: payload.hallId,
      hallName: payload.hallName,
    });
    const codeMatches: MatchedHallBooth[] = [];
    for (const hall of scopedHalls) {
      const matched = matchBoothInHall(hall, code);
      if (matched) codeMatches.push(matched);
    }
    if (codeMatches.length === 1) {
      found = codeMatches[0]!;
    } else if (codeMatches.length > 1 && payload.boothMatch?.matched && payload.boothMatch.boothId) {
      found = codeMatches.find(item => item.booth.id === payload.boothMatch!.boothId
        || item.partnerBooth?.id === payload.boothMatch!.boothId
        || item.booth.joinedBooth?.id === payload.boothMatch!.joinedBoothId) ?? null;
    }
  }

  // Fallback to backend boothMatch IDs only when user didn't change the booth code away from boothMatch.
  if (!found && payload.boothMatch?.matched && payload.boothMatch.boothId) {
    const sameBoothCode = !code
      || !payload.boothMatch.boothCode
      || normalizeBoothCodeInput(code) === normalizeBoothCodeInput(payload.boothMatch.boothCode);
    const sameHall = !payload.hallId || !payload.boothMatch.hallId || payload.hallId === payload.boothMatch.hallId;
    if (sameBoothCode && sameHall) {
      const target = matchBoothByIds(halls, payload.boothMatch.boothId, payload.boothMatch.joinedBoothId);
      if (target && eligibleHalls.includes(target.hall) && (payload.eventDay === null || target.hall.day === payload.eventDay)) found = target;
    }
  }

  if (found) {
    if (lockedDays.includes(found.hall.day)) {
      return { ...emptyResult, lockedDayBlocked: true, day: found.hall.day, hallId: found.hall.id, boothCode: found.code };
    }
    const meta = extractBoothMetaFromMatch(found, options?.portalCatalog);
    return {
      matched: true,
      lockedDayBlocked: false,
      day: found.hall.day,
      hallId: found.hall.id,
      boothCode: found.code,
      boothId: found.booth.id,
      partnerBoothId: found.partnerBooth?.id ?? null,
      ...meta,
    };
  }

  // Even if no booth matched, check whether day/hall itself can be selected (when unlocked).
  const candidateHalls = candidateHallsForQuery(eligibleHalls, {
    eventDay: payload.eventDay,
    hallId: payload.hallId,
    hallName: payload.hallName,
  });
  if (payload.eventDay !== null && lockedDays.includes(payload.eventDay)) {
    return { ...emptyResult, lockedDayBlocked: true, day: payload.eventDay };
  }
  const openHalls = candidateHalls.filter(hall => !lockedDays.includes(hall.day));
  if (openHalls.length === 1 && (payload.hallId || payload.eventDay)) {
    const hall = openHalls[0]!;
    return { ...emptyResult, day: hall.day, hallId: hall.id, boothCode: hall.boothsLoaded === false ? code || null : null };
  }
  if (payload.eventDay && openHalls.length) return { ...emptyResult, day: payload.eventDay };
  return emptyResult;
}

/**
 * Decides the next circle name value when applying an AI result.
 * - `fill_if_empty` (customer portal & live field): strictly fills only when existing circle name is empty.
 * - `member` (TaskEntryPanel & BoothManagementEditor): fills when empty or changed in confirmation panel; never wipes an existing name with empty AI output.
 */
export function resolveBoothNameApplyAction(options: {
  existingBoothName: string | null | undefined;
  aiCircleName: string | null | undefined;
  mode: 'member' | 'fill_if_empty';
}): string | null {
  const incoming = (options.aiCircleName ?? '').trim();
  if (!incoming) return null;
  const existing = (options.existingBoothName ?? '').trim();
  if (options.mode === 'fill_if_empty') {
    return existing ? null : incoming;
  }
  if (!existing) return incoming;
  return incoming !== existing ? incoming : null;
}

export function computePortalFillIfEmptyState(options: {
  selectedBooth: FieldBoothExistingMeta | null;
  boothMatch?: TweetAiBoothMatch | null;
  allowCatalogImageUpload: boolean;
}) {
  const existingBoothName = options.selectedBooth?.boothName?.trim() || null;
  const existingBoothInfoUrl = resolveBoothInfoUrl(options.selectedBooth) ?? null;
  const hasCatalogImages = Boolean(
    options.selectedBooth?.hasCatalogImages
    || (options.boothMatch?.matched && options.boothMatch.hasCatalogImages),
  );
  return {
    existingBoothName,
    existingBoothInfoUrl,
    hasCatalogImages,
    canFillBoothName: !existingBoothName,
    canFillBoothInfoUrl: !existingBoothInfoUrl,
    canFillCatalogImages: options.allowCatalogImageUpload && !hasCatalogImages,
  };
}

export function computePortalMetadataPatch(options: {
  canFillBoothName: boolean;
  canFillBoothInfoUrl: boolean;
  canFillCatalogImages: boolean;
  draftBoothName: string;
  draftBoothInfoUrl: string;
  uploadedCatalogImagePaths: readonly string[];
}): { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } {
  const patch: { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } = {};

  if (options.canFillBoothName) {
    const trimmed = options.draftBoothName.trim();
    if (trimmed) {
      if ([...trimmed].length > 200 || TEXT_CONTROL_RE.test(trimmed)) {
        throw new Error('社团名最多 200 个字符，且不要包含控制字符。');
      }
      patch.boothName = trimmed;
    }
  }

  if (options.canFillBoothInfoUrl) {
    const trimmedUrl = options.draftBoothInfoUrl.trim();
    if (trimmedUrl) {
      const normalized = normalizeBoothInfoUrl(trimmedUrl);
      if (!normalized) {
        throw new Error('请填写有效的摊位链接（仅支持 http:// 或 https://）。');
      }
      patch.boothInfoUrl = normalized;
    }
  }

  if (options.canFillCatalogImages && options.uploadedCatalogImagePaths.length > 0) {
    patch.catalogImages = [...new Set(options.uploadedCatalogImagePaths)].slice(0, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES);
  }

  return patch;
}

export function computeBoothEditorMetadataUpdate(options: {
  current: {
    boothName: string;
    boothInfoUrl: string;
    boothNote: string;
    catalogImages: readonly (string | File)[];
  };
  supportsBoothInfoUrl: boolean;
  payload: TweetAiAdapterApplyPayload;
  maxCatalogImages?: number;
  validateFile?: (file: File) => void;
}): {
  next: {
    boothName: string;
    boothInfoUrl: string;
    boothNote: string;
    catalogImages: (string | File)[];
  };
  changed: boolean;
  catalogImagesAdded: number;
  skippedInvalidFiles: number;
} {
  const maxCatalog = options.maxCatalogImages ?? 10;
  let nextBoothName = options.current.boothName;
  const resolvedName = resolveBoothNameApplyAction({
    existingBoothName: options.current.boothName,
    aiCircleName: options.payload.circleName,
    mode: 'member',
  });
  if (resolvedName !== null) {
    nextBoothName = resolvedName;
  }

  let nextBoothInfoUrl = options.current.boothInfoUrl;
  if (options.supportsBoothInfoUrl && options.payload.boothInfoUrl?.trim()) {
    const normalized = normalizeBoothInfoUrl(options.payload.boothInfoUrl);
    if (normalized) nextBoothInfoUrl = normalized;
  }

  const nextBoothNote = mergeBoothNoticeIntoNote(options.current.boothNote, options.payload.boothNotice);

  const nextCatalogImages = [...options.current.catalogImages];
  let catalogImagesAdded = 0;
  let skippedInvalidFiles = 0;
  if (
    options.payload.uploadCatalogImages
    && options.payload.catalogImageFiles.length > 0
    && options.current.catalogImages.length === 0
  ) {
    for (const file of options.payload.catalogImageFiles) {
      if (nextCatalogImages.length >= maxCatalog) break;
      if (options.validateFile) {
        try {
          options.validateFile(file);
        } catch {
          skippedInvalidFiles += 1;
          continue;
        }
      }
      nextCatalogImages.push(file);
      catalogImagesAdded += 1;
    }
  }

  const changed = nextBoothName !== options.current.boothName
    || nextBoothInfoUrl !== options.current.boothInfoUrl
    || nextBoothNote !== options.current.boothNote
    || catalogImagesAdded > 0;

  return {
    next: {
      boothName: nextBoothName,
      boothInfoUrl: nextBoothInfoUrl,
      boothNote: nextBoothNote,
      catalogImages: nextCatalogImages,
    },
    changed,
    catalogImagesAdded,
    skippedInvalidFiles,
  };
}

function isBlankProductFields(product: {
  name: string;
  price: string;
  quantity: string;
  cap: string;
  imageCount: number;
}): boolean {
  const qty = product.quantity.normalize('NFKC').trim();
  return !product.name.trim()
    && !product.price.trim()
    && !product.cap.trim()
    && (qty === '' || qty === '1')
    && product.imageCount === 0;
}

export type TaskEntryProductRow = {
  id: number;
  name: string;
  price: string;
  quantity: string;
  cap: string;
  productImages: { id: number; file: File }[];
  productImagesHd?: boolean;
};

/**
 * Converts AI confirmed products into TaskEntryPanel product rows.
 * - Replaces blank initial row(s) or appends to existing rows.
 * - `cap` (maxUnitPriceMinor) is ALWAYS left empty; purchase limits go to order notes.
 * - Pure-text products (`croppedImageFile === null`) keep `productImages: []`.
 */
export function buildTaskEntryProductsFromAi(
  existingProducts: readonly TaskEntryProductRow[],
  aiProducts: readonly TweetAiAdapterConfirmedProduct[],
  allocateId: () => number,
  maxProducts = MAX_PRODUCTS_DEFAULT,
): { products: TaskEntryProductRow[]; truncatedCount: number } {
  const validIncoming = aiProducts.filter(item => item.name.trim().length > 0);
  if (!validIncoming.length) {
    return { products: [...existingProducts], truncatedCount: 0 };
  }
  const allBlank = existingProducts.length > 0 && existingProducts.every(item => isBlankProductFields({
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    cap: item.cap,
    imageCount: item.productImages.length,
  }));
  const base = allBlank ? [] : [...existingProducts];
  const remainingSlots = Math.max(0, maxProducts - base.length);
  const toAdd = validIncoming.slice(0, remainingSlots);
  const mapped: TaskEntryProductRow[] = toAdd.map(item => ({
    id: allocateId(),
    name: item.name.trim(),
    price: item.referenceUnitPriceMinor != null ? String(item.referenceUnitPriceMinor) : '',
    quantity: String(clampQuantity(item.quantity)),
    cap: '',
    productImages: item.croppedImageFile ? [{ id: allocateId(), file: item.croppedImageFile }] : [],
  }));
  return {
    products: [...base, ...mapped],
    truncatedCount: Math.max(0, validIncoming.length - toAdd.length),
  };
}

export type PortalCroppedImageDraft = {
  id: number;
  file: File;
  previewUrl: string;
};

export type PortalProductRow = {
  id: number;
  name: string;
  quantity: string;
  price: string;
  cap: string;
  croppedImages?: PortalCroppedImageDraft[];
};

/**
 * Converts AI confirmed products into CustomerPortalPage AddDemandForm product drafts.
 * - Respects `showRef` (hidden reference price stays empty).
 * - `cap` (maxUnitPriceMinor) is ALWAYS left empty.
 * - Pure-text products (`croppedImageFile === null`) keep `croppedImages: []`.
 */
export function buildPortalProductsFromAi(
  existingProducts: readonly PortalProductRow[],
  aiProducts: readonly TweetAiAdapterConfirmedProduct[],
  options: {
    showRef: boolean;
    allocateId: () => number;
    createPreviewUrl: (file: File) => string;
    maxProducts?: number;
  },
): { products: PortalProductRow[]; truncatedCount: number } {
  const maxProducts = options.maxProducts ?? MAX_PRODUCTS_DEFAULT;
  const validIncoming = aiProducts.filter(item => item.name.trim().length > 0);
  if (!validIncoming.length) {
    return { products: [...existingProducts], truncatedCount: 0 };
  }
  const allBlank = existingProducts.length > 0 && existingProducts.every(item => isBlankProductFields({
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    cap: item.cap,
    imageCount: item.croppedImages?.length ?? 0,
  }));
  const base = allBlank ? [] : [...existingProducts];
  const remainingSlots = Math.max(0, maxProducts - base.length);
  const toAdd = validIncoming.slice(0, remainingSlots);
  const mapped: PortalProductRow[] = toAdd.map(item => ({
    id: options.allocateId(),
    name: item.name.trim(),
    quantity: String(clampQuantity(item.quantity)),
    price: options.showRef && item.referenceUnitPriceMinor != null ? String(item.referenceUnitPriceMinor) : '',
    cap: '',
    croppedImages: item.croppedImageFile
      ? [{ id: options.allocateId(), file: item.croppedImageFile, previewUrl: options.createPreviewUrl(item.croppedImageFile) }]
      : [],
  }));
  return {
    products: [...base, ...mapped],
    truncatedCount: Math.max(0, validIncoming.length - toAdd.length),
  };
}

export type FieldTempSelectedImage = {
  file: File;
  id: string;
  preview: string;
};

export type FieldTempProductRow = {
  id: string;
  taskId: string;
  name: string;
  price: string;
  quantity: string;
  limit: string;
  images: FieldTempSelectedImage[];
  hdImages: boolean;
};

/**
 * Converts AI confirmed products into FieldTemporaryOrder multi-item rows.
 * - `limit` (单价上限) is ALWAYS left empty; purchase limits go into `note` (需求说明).
 * - Pure-text products keep `images: []`.
 */
export function buildFieldTempProductsFromAi(
  existingProducts: readonly FieldTempProductRow[],
  aiProducts: readonly TweetAiAdapterConfirmedProduct[],
  options: {
    allocateId: () => string;
    createPreviewUrl: (file: File) => string;
    maxProducts?: number;
  },
): { products: FieldTempProductRow[]; truncatedCount: number } {
  const maxProducts = options.maxProducts ?? MAX_PRODUCTS_DEFAULT;
  const validIncoming = aiProducts.filter(item => item.name.trim().length > 0);
  if (!validIncoming.length) {
    return { products: [...existingProducts], truncatedCount: 0 };
  }
  const allBlank = existingProducts.length > 0 && existingProducts.every(item => isBlankProductFields({
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    cap: item.limit,
    imageCount: item.images.length,
  }));
  const base = allBlank ? [] : [...existingProducts];
  const remainingSlots = Math.max(0, maxProducts - base.length);
  const toAdd = validIncoming.slice(0, remainingSlots);
  const mapped: FieldTempProductRow[] = toAdd.map(item => ({
    id: options.allocateId(),
    taskId: options.allocateId(),
    name: item.name.trim(),
    price: item.referenceUnitPriceMinor != null ? String(item.referenceUnitPriceMinor) : '',
    quantity: String(clampQuantity(item.quantity)),
    limit: '',
    images: item.croppedImageFile
      ? [{ id: options.allocateId(), file: item.croppedImageFile, preview: options.createPreviewUrl(item.croppedImageFile) }]
      : [],
    hdImages: false,
  }));
  return {
    products: [...base, ...mapped],
    truncatedCount: Math.max(0, validIncoming.length - toAdd.length),
  };
}

export function isCatalogAlreadyExistsError(cause: unknown): boolean {
  return cause instanceof CustomerPortalConflictError
    && (cause.message.includes('此摊位已有品书图') || cause.message.toLowerCase().includes('catalog_already_exists'));
}

export type PortalSubmissionPreparedResult = {
  submission: CustomerPortalAddDraft;
  uploadedItemPaths: string[];
  uploadedCatalogPaths: string[];
  catalogSkippedAlreadyExists: boolean;
};

/**
 * Coordinates submit-time uploads for CustomerPortal AddDemandForm:
 * - Validates fill-if-empty booth metadata before any cloud upload.
 * - Uploads per-item cropped images via `mode: 'add'` (product WebP compression).
 * - Uploads fill-if-empty catalog originals via `mode: 'catalog'` (catalog-hd compression).
 * - Handles `catalog_already_exists` race gracefully without dropping the customer's items.
 * - Registers all uploaded paths in `draft` and reclaims orphans on failure.
 */
export async function preparePortalSubmissionWithUploads(options: {
  boothId: string;
  joinedBoothId?: string;
  priority?: DemandPriority;
  note?: string;
  sharedDemandImages: readonly string[];
  items: readonly {
    name: string;
    quantity: number;
    referenceUnitPriceMinor?: number | null;
    maxUnitPriceMinor?: number | null;
    croppedFiles: readonly File[];
  }[];
  pendingCatalogFiles: readonly File[];
  canFillBoothName: boolean;
  draftBoothName: string;
  canFillBoothInfoUrl: boolean;
  draftBoothInfoUrl: string;
  canFillCatalogImages: boolean;
  uploadDemandImage: (
    file: File,
    scope: CustomerPortalDemandImageUploadScope,
    signal: AbortSignal,
    options?: { hd?: boolean },
  ) => Promise<CustomerPortalDemandImageUploadResult>;
  draft: PortalUploadDraftTracker;
  signal: AbortSignal;
}): Promise<PortalSubmissionPreparedResult> {
  options.signal.throwIfAborted();

  // Validate booth name & info URL synchronously before starting any cloud upload.
  const baseMetadata = computePortalMetadataPatch({
    canFillBoothName: options.canFillBoothName,
    canFillBoothInfoUrl: options.canFillBoothInfoUrl,
    canFillCatalogImages: false,
    draftBoothName: options.draftBoothName,
    draftBoothInfoUrl: options.draftBoothInfoUrl,
    uploadedCatalogImagePaths: [],
  });

  // Validate per-item combined attachment count and total draft upload quota before uploading any file.
  const uniqueSharedImages = [...new Set(options.sharedDemandImages)];
  let plannedItemUploadCount = 0;
  for (let idx = 0; idx < options.items.length; idx += 1) {
    const item = options.items[idx]!;
    const combinedCount = item.croppedFiles.length + uniqueSharedImages.length;
    if (combinedCount > CUSTOMER_PORTAL_MAX_DEMAND_IMAGES) {
      const label = options.items.length > 1 ? `第 ${idx + 1} 项商品「${item.name}」` : `商品「${item.name}」`;
      throw new Error(
        `${label}的单品裁切图（${item.croppedFiles.length} 张）与共用需求附图（${uniqueSharedImages.length} 张）合计超过 ${CUSTOMER_PORTAL_MAX_DEMAND_IMAGES} 张，请先移除部分图片后再提交。`,
      );
    }
    plannedItemUploadCount += item.croppedFiles.length;
  }

  const plannedCatalogCount = options.canFillCatalogImages
    ? Math.min(options.pendingCatalogFiles.length, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES)
    : 0;
  const totalUnusedUploads = uniqueSharedImages.length + plannedItemUploadCount + plannedCatalogCount;
  if (totalUnusedUploads > PORTAL_MAX_UNUSED_UPLOADS) {
    throw new Error(
      `单次提交最多可附带 ${PORTAL_MAX_UNUSED_UPLOADS} 张待提交图片（含需求附图、单品裁切图与补空品书图），当前共 ${totalUnusedUploads} 张，请分批提交或移除部分图片。`,
    );
  }

  const uploadedItemPaths: string[] = [];
  const uploadedCatalogPaths: string[] = [];
  let catalogSkippedAlreadyExists = false;

  try {
    const builtItems: CustomerPortalAddItemDraft[] = [];
    for (const item of options.items) {
      options.signal.throwIfAborted();
      const itemPaths: string[] = [];
      for (const file of item.croppedFiles) {
        options.signal.throwIfAborted();
        const uploaded = await options.uploadDemandImage(
          file,
          { mode: 'add', boothId: options.boothId },
          options.signal,
        );
        options.draft.add(uploaded.path);
        uploadedItemPaths.push(uploaded.path);
        itemPaths.push(uploaded.path);
      }
      const mergedImages = [...new Set([...itemPaths, ...uniqueSharedImages])];
      builtItems.push({
        name: item.name,
        quantity: item.quantity,
        ...(mergedImages.length ? { images: mergedImages } : {}),
        ...(item.referenceUnitPriceMinor === undefined ? {} : { referenceUnitPriceMinor: item.referenceUnitPriceMinor }),
        ...(item.maxUnitPriceMinor === undefined ? {} : { maxUnitPriceMinor: item.maxUnitPriceMinor }),
      });
    }

    if (options.canFillCatalogImages && options.pendingCatalogFiles.length > 0) {
      const filesToUpload = options.pendingCatalogFiles.slice(0, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES);
      const catalogScope: CustomerPortalDemandImageUploadScope = {
        mode: 'catalog',
        boothId: options.boothId,
        ...(options.joinedBoothId ? { joinedBoothId: options.joinedBoothId } : {}),
      };
      for (const file of filesToUpload) {
        options.signal.throwIfAborted();
        try {
          const uploaded = await options.uploadDemandImage(file, catalogScope, options.signal);
          options.draft.add(uploaded.path);
          uploadedCatalogPaths.push(uploaded.path);
        } catch (cause) {
          if (isCatalogAlreadyExistsError(cause)) {
            catalogSkippedAlreadyExists = true;
            // Reclaim any catalog images already uploaded during this attempt, but keep per-item images and continue submitting demands.
            if (uploadedCatalogPaths.length > 0) {
              options.draft.retain([...options.sharedDemandImages, ...uploadedItemPaths]);
              uploadedCatalogPaths.length = 0;
            }
            break;
          }
          throw cause;
        }
      }
    }

    const fullMetadata = computePortalMetadataPatch({
      canFillBoothName: options.canFillBoothName,
      canFillBoothInfoUrl: options.canFillBoothInfoUrl,
      canFillCatalogImages: options.canFillCatalogImages && !catalogSkippedAlreadyExists,
      draftBoothName: baseMetadata.boothName ?? '',
      draftBoothInfoUrl: baseMetadata.boothInfoUrl ?? '',
      uploadedCatalogImagePaths: uploadedCatalogPaths,
    });

    const submission: CustomerPortalAddDraft = {
      boothId: options.boothId,
      ...(options.joinedBoothId ? { joinedBoothId: options.joinedBoothId } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...(options.note !== undefined && options.note.trim() ? { note: options.note } : {}),
      ...fullMetadata,
      items: builtItems,
    };

    return {
      submission,
      uploadedItemPaths,
      uploadedCatalogPaths,
      catalogSkippedAlreadyExists,
    };
  } catch (cause) {
    // Reclaim every newly uploaded file on failure or abort so zero orphans remain in Storage.
    options.draft.retain(options.sharedDemandImages);
    throw cause;
  }
}

/**
 * Commits actually persisted paths after `addCustomerPortalDemand` succeeds and discards any skipped catalog uploads.
 */
export function finalizePortalSubmissionDraft(options: {
  draft: PortalUploadDraftTracker;
  sharedDemandImages: readonly string[];
  prepared: PortalSubmissionPreparedResult;
  result: CustomerPortalAddResult;
}): { catalogSkippedAlreadyExists: boolean } {
  const catalogCommitted = Boolean(
    options.prepared.uploadedCatalogPaths.length > 0
    && options.result.boothMetadata?.catalogImagesFilled,
  );
  const referencedItemPaths = new Set<string>();
  for (const item of options.prepared.submission.items) {
    for (const path of item.images ?? []) {
      referencedItemPaths.add(path);
    }
  }
  const committedPaths = [
    ...referencedItemPaths,
    ...(catalogCommitted ? options.prepared.uploadedCatalogPaths : []),
  ];
  options.draft.commit(committedPaths);
  options.draft.retain();
  const catalogSkippedAlreadyExists = options.prepared.catalogSkippedAlreadyExists
    || (options.prepared.uploadedCatalogPaths.length > 0 && !catalogCommitted);
  return { catalogSkippedAlreadyExists };
}

export function buildFieldBoothExistingMetaIndex(
  rows: readonly CloudDemandTask[],
  chatBooths: readonly { boothId?: string; mapId: string | null; boothName?: string }[],
  mapId: string,
): Map<string, FieldBoothExistingMeta> {
  const index = new Map<string, FieldBoothExistingMeta>();
  for (const row of rows) {
    if (row.eventMapId !== mapId || row.boothIsMapped === false || !row.eventBoothId) continue;
    const prev = index.get(row.eventBoothId) ?? { boothName: null, boothInfoUrl: null, hasCatalogImages: false };
    const nextName = prev.boothName || row.boothName?.trim() || null;
    const nextUrl = prev.boothInfoUrl || resolveBoothInfoUrl(row) || null;
    const nextHasCatalog = prev.hasCatalogImages || taskCatalogImages(row).length > 0;
    index.set(row.eventBoothId, {
      boothName: nextName,
      boothInfoUrl: nextUrl,
      hasCatalogImages: nextHasCatalog,
    });
  }
  for (const entry of chatBooths) {
    if (entry.mapId !== mapId || !entry.boothId) continue;
    const prev = index.get(entry.boothId);
    if (!prev) {
      if (entry.boothName?.trim()) {
        index.set(entry.boothId, {
          boothName: entry.boothName.trim(),
          boothInfoUrl: null,
          hasCatalogImages: false,
        });
      }
    } else if (!prev.boothName && entry.boothName?.trim()) {
      index.set(entry.boothId, { ...prev, boothName: entry.boothName.trim() });
    }
  }
  return index;
}

type FieldUnit = { id: string; code: string };
const fieldUnits = new WeakMap<readonly FieldUnit[], { byCode: Map<string, FieldUnit>; byId: Map<string, FieldUnit> }>();

function fieldUnitIndex(units: readonly FieldUnit[]) {
  let index = fieldUnits.get(units);
  if (!index) {
    const byId = new Map<string, FieldUnit>(), byCode = new Map<string, FieldUnit>();
    for (const unit of units) {
      byId.set(unit.id, unit);
      const key = normalizeBoothCodeInput(unit.code).replace(/-/gu, '');
      if (!byCode.has(key)) byCode.set(key, unit);
    }
    index = { byCode, byId };
    fieldUnits.set(units, index);
  }
  return index;
}

function fieldUnitByCode(units: readonly FieldUnit[], code: string) {
  const key = normalizeBoothCodeInput(code).replace(/-/gu, '');
  return fieldUnitIndex(units).byCode.get(key);
}

function sameLooseBoothCode(a: string, b: string): boolean {
  const normA = normalizeBoothCodeInput(a);
  const normB = normalizeBoothCodeInput(b);
  if (normA && normB && (normA === normB || normA.replace(/-/gu, '') === normB.replace(/-/gu, ''))) {
    return true;
  }
  const chatA = normalizeFieldChatBoothCode(a);
  const chatB = normalizeFieldChatBoothCode(b);
  return Boolean(chatA && chatB && chatA === chatB);
}

export type FieldLocationMismatchReason = 'day' | 'hall';

function checkFieldLocationMismatch(options: {
  activeEventDay?: string | null;
  activeHallId?: string | null;
  activeHallName?: string | null;
  incomingEventDay?: string | null;
  incomingHallId?: string | null;
  incomingHallName?: string | null;
}): FieldLocationMismatchReason | null {
  const activeDay = options.activeEventDay?.trim() || null;
  const incomingDay = options.incomingEventDay?.trim() || null;
  if (activeDay && incomingDay && activeDay !== incomingDay) {
    return 'day';
  }
  const activeHallId = options.activeHallId?.trim() || null;
  const incomingHallId = options.incomingHallId?.trim() || null;
  if (activeHallId && incomingHallId && activeHallId !== incomingHallId) {
    return 'hall';
  }
  if (!incomingHallId) {
    const activeNameKey = normalizeHallNameKey(options.activeHallName);
    const incomingNameKey = normalizeHallNameKey(options.incomingHallName);
    if (
      activeNameKey
      && incomingNameKey
      && activeNameKey !== incomingNameKey
      && !activeNameKey.includes(incomingNameKey)
      && !incomingNameKey.includes(activeNameKey)
    ) {
      return 'hall';
    }
  }
  return null;
}

export function resolveFieldTempBoothStateForAi(options: {
  booths: readonly { id: string; code: string }[];
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  boothMetaIndex?: ReadonlyMap<string, FieldBoothExistingMeta>;
  activeEventDay?: string | null;
  activeHallId?: string | null;
  query: { eventDay: string | null; hallId: string | null; boothCode: string | null };
}): TweetAiResolvedBoothState | null {
  const rawCode = options.query.boothCode?.trim();
  if (!rawCode) return null;
  if (
    checkFieldLocationMismatch({
      activeEventDay: options.activeEventDay,
      activeHallId: options.activeHallId,
      incomingEventDay: options.query.eventDay,
      incomingHallId: options.query.hallId,
    }) !== null
  ) {
    return null;
  }

  const joinedByHalf = indexJoinedHalves(options.joinedBooths);
  const matchedBooth = fieldUnitByCode(options.booths, rawCode);
  const joined = (matchedBooth && joinedByHalf.get(matchedBooth.id))
    ?? joinedByHalf.get(normalizeBoothCodeInput(rawCode).replace(/-/gu, ''))
    ?? Array.from(options.joinedBooths.values()).find(pair => sameLooseBoothCode(pair.code, rawCode));
  const boothId = joined?.halves[0].id ?? matchedBooth?.id;
  if (!boothId) return null;
  const meta = options.boothMetaIndex?.get(joined?.id ?? boothId);
  return {
    matched: true,
    boothId,
    joinedBoothId: joined?.id ?? null,
    existingBoothName: meta?.boothName ?? null,
    existingBoothInfoUrl: meta?.boothInfoUrl ?? null,
    hasCatalogImages: Boolean(meta?.hasCatalogImages),
  };
}

function indexJoinedHalves(joinedBooths: ReadonlyMap<string, FieldJoinedBooth>) {
  const joinedByHalf = new Map<string, FieldJoinedBooth>();
  for (const joined of joinedBooths.values()) {
    for (const half of joined.halves) {
      joinedByHalf.set(half.id, joined);
      joinedByHalf.set(normalizeBoothCodeInput(half.code).replace(/-/gu, ''), joined);
    }
  }
  return joinedByHalf;
}

export type FieldTempTargetBoothResolution =
  | { status: 'matched'; boothId: string; code: string; isJoined: boolean }
  | { status: 'mismatch'; reason: FieldLocationMismatchReason }
  | { status: 'unmatched' };

export function matchFieldTempTargetBooth(options: {
  units: readonly { id: string; code: string }[];
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  payload: TweetAiAdapterApplyPayload;
  activeEventDay?: string | null;
  activeHallId?: string | null;
  activeHallName?: string | null;
}): FieldTempTargetBoothResolution {
  const mismatch = checkFieldLocationMismatch({
    activeEventDay: options.activeEventDay,
    activeHallId: options.activeHallId,
    activeHallName: options.activeHallName,
    incomingEventDay: options.payload.eventDay ?? options.payload.boothMatch?.eventDay ?? null,
    incomingHallId: options.payload.hallId ?? options.payload.boothMatch?.hallId ?? null,
    incomingHallName: options.payload.hallName ?? options.payload.boothMatch?.hallName ?? null,
  });
  if (mismatch) {
    return { status: 'mismatch', reason: mismatch };
  }

  const joinedByHalf = indexJoinedHalves(options.joinedBooths);

  const rawCode = options.payload.boothCode?.trim() ?? '';
  if (rawCode) {
    for (const joined of options.joinedBooths.values()) {
      if (sameLooseBoothCode(joined.code, rawCode)) {
        return { status: 'matched', boothId: joined.id, code: joined.code, isJoined: true };
      }
    }

    const matchedUnit = fieldUnitByCode(options.units, rawCode);
    if (matchedUnit) {
      const joined = joinedByHalf.get(matchedUnit.id);
      if (joined) return { status: 'matched', boothId: joined.id, code: joined.code, isJoined: true };
      return { status: 'matched', boothId: matchedUnit.id, code: matchedUnit.code, isJoined: false };
    }
  }

  const match = options.payload.boothMatch;
  if (match?.matched && match.boothId) {
    const sameCode = !rawCode || !match.boothCode || sameLooseBoothCode(rawCode, match.boothCode);
    if (sameCode) {
      if (match.joinedBoothId) {
        for (const joined of options.joinedBooths.values()) {
          if (joined.id === match.joinedBoothId || joined.halves.some(half => half.id === match.boothId)) {
            return { status: 'matched', boothId: joined.id, code: joined.code, isJoined: true };
          }
        }
      }
      const unit = fieldUnitIndex(options.units).byId.get(match.boothId);
      if (unit) {
        const joined = joinedByHalf.get(unit.id);
        if (joined) return { status: 'matched', boothId: joined.id, code: joined.code, isJoined: true };
        return { status: 'matched', boothId: unit.id, code: unit.code, isJoined: false };
      }
    }
  }

  return { status: 'unmatched' };
}

export function resolveFieldTempTargetBooth(options: {
  units: readonly { id: string; code: string }[];
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  payload: TweetAiAdapterApplyPayload;
  activeEventDay?: string | null;
  activeHallId?: string | null;
  activeHallName?: string | null;
}): { boothId: string; code: string; isJoined: boolean } | null {
  const result = matchFieldTempTargetBooth(options);
  return result.status === 'matched'
    ? { boothId: result.boothId, code: result.code, isJoined: result.isJoined }
    : null;
}

/**
 * Computes a strict fill-if-empty BoothManagementDraft for FieldTemporaryOrder (managers only).
 * Returns null if the user lacks `canManageEvent` or no empty fields need to be filled.
 */
export function computeFieldBoothFillIfEmptyDraft(options: {
  canManageEvent: boolean;
  boothId: string;
  expectedEventRevision: string;
  existing: FieldBoothExistingMeta;
  pending: FieldPendingBoothMeta;
}): BoothManagementDraft | null {
  if (!options.canManageEvent) return null;
  const draft: BoothManagementDraft = {
    boothId: options.boothId,
    expectedEventRevision: options.expectedEventRevision,
  };
  let hasChange = false;

  const nextName = resolveBoothNameApplyAction({
    existingBoothName: options.existing.boothName,
    aiCircleName: options.pending.boothName,
    mode: 'fill_if_empty',
  });
  if (nextName && [...nextName].length <= 200) {
    draft.boothName = nextName;
    hasChange = true;
  }

  if (!options.existing.boothInfoUrl?.trim() && options.pending.boothInfoUrl?.trim()) {
    const normalized = normalizeBoothInfoUrl(options.pending.boothInfoUrl);
    if (normalized) {
      draft.boothInfoUrl = normalized;
      hasChange = true;
    }
  }

  if (!options.existing.hasCatalogImages && options.pending.catalogImageFiles.length > 0) {
    draft.catalogImages = [...options.pending.catalogImageFiles].slice(0, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES);
    hasChange = true;
  }

  return hasChange ? draft : null;
}
