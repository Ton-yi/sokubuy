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
  type TweetAiBoothCandidate,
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
  /** Keep the user's explicit selection when applying a draft with a suggested alternative. */
  manualLocation?: boolean;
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
  hallId?: string | null;
  hallName?: string | null;
  eventDay?: string | null;
  boothCode?: string | null;
  candidates?: readonly TweetAiBoothCandidate[];
  autoSwitched?: boolean;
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
  hallName?: string | null;
  autoSwitchedHall?: boolean;
  autoSwitchedDay?: boolean;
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

const HALL_CHARS: Record<string, string> = {
  东: '東', 馆: '館', 栋: '棟', 厅: '廳', 场: '場', 区: '區', 号: '號',
  楼: '樓', 层: '層', 国: '國', 际: '際', 别: '別', 会: '會', 旧: '舊',
};
const HALL_SUFFIX = /(?:展示場|展示館|展示棟|展廳|ホール|hall|號館|館|棟)$/u;

function normalizeHallText(name: string) {
  return name.normalize('NFKC').toLowerCase().trim().replace(/[东馆栋厅场区号楼层国际别会旧]/gu, ch => HALL_CHARS[ch]);
}

function hallKey(text: string) {
  return text.replace(/\s+/gu, '').replace(HALL_SUFFIX, '');
}

const COMPASS_ZONE = /^(?:東|西|南|北)$/u;

function hallDesignation(key: string, expandConcatenatedDigits: boolean) {
  const parts = /^(\D*?)(\d+(?:[-~−〜—–・·/,、+&]\d+)*)$/u.exec(key);
  if (!parts) return null;
  const zone = parts[1].replace(/[-_·・/]+$/u, '').replace(HALL_SUFFIX, '').replace(/地?區$/u, '');
  const numbers = new Set<number>();
  for (const group of parts[2].split(/[・·/,、+&]/u)) {
    const bounds = group.split(/[-~−〜—–]/u).map(Number);
    if (!bounds.every(Number.isSafeInteger)) return null;
    if (bounds.length > 1) {
      const [from, to] = bounds;
      if (bounds.length !== 2 || from >= to || to - from > 20) return null;
      for (let i = from; i <= to; i++) numbers.add(i);
    } else if (expandConcatenatedDigits && COMPASS_ZONE.test(zone) && group === parts[2] && /^[1-9]{2,9}$/u.test(group)
      && [...group].every((digit, i) => !i || Number(digit) === Number(group[i - 1]) + 1)) {
      for (const digit of group) numbers.add(Number(digit));
    } else {
      numbers.add(bounds[0]);
    }
  }
  return { zone, numbers };
}

/** Evaluate a whole tier before falling back, so 東1 wins over a combined 東123. */
export function matchActivityHallByName<T extends { name: string; venueName?: string | null }>(
  halls: readonly T[], rawHallName: string | null | undefined,
): T[] {
  const raw = normalizeHallText(rawHallName ?? '');
  if (!raw) return [];
  const compact = raw.replace(/\s+/gu, '');
  const trailing = raw.split(/\s+/u).at(-1) ?? '';
  const rows = halls.map(hall => {
    const venue = normalizeHallText(hall.venueName ?? '').replace(/\s+/gu, '');
    const name = normalizeHallText(hall.name).replace(/\s+/gu, '');
    const prefixed = Boolean(venue && compact.length > venue.length && compact.startsWith(venue));
    const query = prefixed ? compact.slice(venue.length).replace(/^[-_·・/]+/u, '') : compact;
    return { hall, name, query, prefixed, key: hallKey(name), queryKey: hallKey(query) };
  });
  const rawKey = hallKey(compact);
  const exact = rows.filter(({ name, key, query, queryKey }) =>
    name === compact || name === query || (key && (key === rawKey || key === queryKey)));
  if (exact.length) return exact.map(row => row.hall);
  const hasVenue = rows.some(row => row.prefixed);
  const pool = hasVenue ? rows.filter(row => row.prefixed) : rows;
  // A written number or range is more specific than the regional 東123 shorthand.
  for (const expand of [false, true]) {
    const combined = pool.filter(({ key, queryKey }) => {
      const q = hallDesignation(queryKey, expand);
      const h = hallDesignation(key, expand);
      return q && h && q.zone === h.zone && [...q.numbers].every(n => h.numbers.has(n));
    });
    if (combined.length) return combined.map(row => row.hall);
  }
  // A venue label may be present even when the catalog does not carry venue metadata.
  if (trailing !== raw && /^\D+\d/u.test(trailing) && !hasVenue) {
    return matchActivityHallByName(halls, trailing);
  }
  return pool.filter(({ key, queryKey }) => key.length >= 2 && queryKey.length >= 2
    && !/\d/u.test(key + queryKey) && (key.includes(queryKey) || queryKey.includes(key)))
    .map(row => row.hall);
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
  if (query.hallName?.trim()) return matchActivityHallByName(dayFiltered, query.hallName);
  return query.hallId ? [] : dayFiltered;
}

function boothMatches(halls: readonly TaskEntryHall[], code: string) {
  const matches: MatchedHallBooth[] = [];
  for (const hall of halls) {
    const match = matchBoothInHall(hall, code);
    if (match) matches.push(match);
  }
  return matches;
}

function boothCandidate(target: MatchedHallBooth, portalCatalog?: CustomerPortalCatalog | null) {
  const meta = extractBoothMetaFromMatch(target, portalCatalog);
  return {
    boothId: target.booth.id,
    joinedBoothId: target.partnerBooth?.id ?? null,
    hallId: target.hall.id,
    hallName: target.hall.name,
    eventDay: target.hall.day,
    boothCode: target.code,
    existingBoothName: meta.existingBoothName,
    existingBoothInfoUrl: meta.existingBoothInfoUrl,
    hasCatalogImages: meta.hasCatalogImages,
  };
}

export function resolveCatalogBoothStateForAi(
  halls: readonly TaskEntryHall[],
  query: { eventDay: string | null; hallId: string | null; hallName?: string | null; boothCode: string | null },
  options?: { portalCatalog?: CustomerPortalCatalog | null },
): TweetAiResolvedBoothState | null {
  const code = query.boothCode?.trim();
  if (!code) return null;
  const scopedHalls = candidateHallsForQuery(halls, query);
  let matches = boothMatches(scopedHalls, code);
  if (!matches.length && query.hallId && !scopedHalls.some(h => h.boothsLoaded === false)) {
    const dayHalls = query.eventDay === null ? halls : halls.filter(h => h.day === query.eventDay);
    matches = boothMatches(dayHalls, code);
  }
  if (!matches.length) return null;
  if (matches.length > 1 || (query.eventDay === null && halls.some(h => h.boothsLoaded === false))) {
    const candidates = matches.map(target => ({
      ...boothCandidate(target, options?.portalCatalog), venueName: target.hall.venueName,
    }));
    return { matched: false, hasCatalogImages: false, candidates };
  }
  const target = matches[0];
  const didSwitch = query.hallId && query.hallId !== target.hall.id;
  return {
    matched: true, ...boothCandidate(target, options?.portalCatalog),
    ...(didSwitch ? { autoSwitched: true } : {}),
  };
}

type AiLocationScope = {
  allowedEventDays?: readonly string[] | null;
  allowedHalls?: readonly { id: string; name: string; venueName?: string | null }[] | null;
};

export function isAiLocationAllowed(
  location: Pick<TweetAiAdapterApplyPayload, 'eventDay' | 'hallId' | 'hallName'>,
  scope?: AiLocationScope,
) {
  if (location.eventDay && scope?.allowedEventDays?.length && !scope.allowedEventDays.includes(location.eventDay)) return false;
  const halls = scope?.allowedHalls;
  if (!halls) return true;
  if (location.hallId) return halls.some(h => h.id === location.hallId);
  return !location.hallName?.trim() || matchActivityHallByName(halls, location.hallName).length > 0;
}

function uniqueBoothMatch(matches: MatchedHallBooth[], verified: TweetAiBoothMatch | null) {
  if (matches.length === 1) return matches[0];
  if (!verified?.matched || !verified.boothId) return null;
  return matches.find(item => item.booth.id === verified.boothId || item.partnerBooth?.id === verified.boothId
    || (verified.joinedBoothId && item.booth.joinedBooth?.id === verified.joinedBoothId)) ?? null;
}

/** Use each returned snapshot immediately. React props can still be one render behind the loader. */
export async function resolveAiEntryWithDayLoading<Catalog, Result extends {
  halls: readonly Pick<TaskEntryHall, 'id' | 'name' | 'day' | 'canAdd' | 'boothsLoaded'>[];
  resolved: ResolvedEntryLocation;
}>(
  target: TweetAiAdapterApplyPayload,
  options: AiLocationScope & {
    targetDay: string | null;
    lockedDays?: readonly (string | null)[];
    ensureDayLoaded?: (day: string | null) => Promise<Catalog | null> | void;
    preserve?: boolean;
  },
  lookup: (fresh: Catalog | null) => Result,
): Promise<Result> {
  const { targetDay, lockedDays, ensureDayLoaded, preserve } = options;
  if (!ensureDayLoaded || !isAiLocationAllowed(target, options)) return lookup(null);
  const fresh = lockedDays?.includes(targetDay) ? null : await ensureDayLoaded(targetDay);
  const result = lookup(fresh ?? null);
  if (preserve || target.manualLocation || !target.boothCode?.trim() || result.resolved.lockedDayBlocked) return result;
  if (result.resolved.matched && target.eventDay !== null && !result.resolved.autoSwitchedDay) return result;

  const pending = new Set(result.halls.filter(h => h.day !== targetDay && h.canAdd !== false
    && h.boothsLoaded === false && !lockedDays?.includes(h.day)
    && isAiLocationAllowed({ eventDay: h.day, hallId: h.id, hallName: h.name }, options)).map(h => h.day));
  // A hit on the first newly loaded day may still have a duplicate on the last day.
  let latest: Catalog | null = null;
  for (const candidateDay of pending) latest = await ensureDayLoaded(candidateDay) ?? latest;
  return latest === null ? result : lookup(latest);
}

export function aiSwitchLabel(location: ResolvedEntryLocation, currentDay: string | null) {
  const name = location.hallName ?? location.hallId ?? '';
  return location.day && (location.autoSwitchedDay || (currentDay !== null && location.day !== currentDay))
    ? [location.day, name].join(' · ') : name;
}

/** Resolve the confirmed location first, then try the same day before expanding to other open days. */
export function resolveEntryTargetLocationFromAi(
  halls: readonly TaskEntryHall[],
  payload: TweetAiAdapterApplyPayload,
  options?: AiLocationScope & {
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

  const explicitDayLocked = payload.eventDay !== null && lockedDays.includes(payload.eventDay);
  if (!isAiLocationAllowed(payload, options)) {
    return explicitDayLocked ? { ...emptyResult, day: payload.eventDay, lockedDayBlocked: true } : emptyResult;
  }
  const eligibleHalls = halls.filter(hall =>
    (!options?.requireCanAdd || (hall.canAdd !== false && (hall.boothsLoaded === false || hall.booths.length > 0)))
    && (!options?.allowedEventDays?.length || (hall.day && options.allowedEventDays.includes(hall.day)))
    && (!options?.allowedHalls || options.allowedHalls.some(item => item.id === hall.id)));
  const scopedHalls = candidateHallsForQuery(eligibleHalls, payload);
  const code = payload.boothCode?.trim() ?? '';
  let found = code ? uniqueBoothMatch(boothMatches(scopedHalls, code), payload.boothMatch) : null;
  let autoSwitchedHall = false;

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

  // A deferred dictionary is not evidence of a miss. Wait for the caller to hydrate it.
  if (!found && code && !payload.manualLocation && !explicitDayLocked && !scopedHalls.some(h => h.boothsLoaded === false)) {
    const open = eligibleHalls.filter(h => !lockedDays.includes(h.day));
    const sameDay = payload.eventDay === null ? open : open.filter(h => h.day === payload.eventDay);
    const sameDayMatches = boothMatches(sameDay, code);
    found = uniqueBoothMatch(sameDayMatches, payload.boothMatch);
    if (!found && sameDayMatches.length === 0 && payload.eventDay !== null && !sameDay.some(h => h.boothsLoaded === false)) {
      const otherDays = open.filter(h => h.day !== payload.eventDay);
      found = uniqueBoothMatch(boothMatches(otherDays, code), payload.boothMatch);
    }
    autoSwitchedHall = Boolean(found);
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
      hallName: found.hall.name,
      autoSwitchedHall,
      autoSwitchedDay: payload.eventDay !== null && found.hall.day !== payload.eventDay,
      boothCode: found.code,
      boothId: found.booth.id,
      partnerBoothId: found.partnerBooth?.id ?? null,
      ...meta,
    };
  }

  // Even if no booth matched, check whether day/hall itself can be selected (when unlocked).
  if (explicitDayLocked) return { ...emptyResult, lockedDayBlocked: true, day: payload.eventDay };
  const openHalls = scopedHalls.filter(hall => !lockedDays.includes(hall.day));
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

function portalProductBase(rows: readonly PortalProductRow[]) {
  return rows.every(row => isBlankProductFields({ ...row, imageCount: row.croppedImages?.length ?? 0 })) ? [] : rows;
}

/** Pure updater: previews and IDs are allocated once, outside React's replayable state updates. */
export function mergePortalAiProducts(previous: PortalProductRow[], incoming: PortalProductRow[], max: number) {
  const base = incoming.length ? portalProductBase(previous) : previous;
  return [...base, ...incoming.slice(0, Math.max(0, max - base.length))];
}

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
  const base = portalProductBase(existingProducts);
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

function fieldUnitByCode(units: readonly FieldUnit[], code: string, occupied?: ReadonlySet<string>) {
  const key = normalizeBoothCodeInput(code).replace(/-/gu, '');
  const exact = fieldUnitIndex(units).byCode.get(key);
  if (exact || !occupied || !units[0] || !('cellId' in units[0])) return exact;
  // Full map units include the physical cell and numbering. Chat names alone never prove occupancy.
  const { joined } = taskEntryBoothCandidates(units as readonly TaskEntryBooth[], code);
  if (!joined) return undefined;
  const left = occupied.has(joined.left.id), right = occupied.has(joined.right.id);
  if (left === right) return null; // Do not fall back to an arbitrary half from a server hint.
  return left ? joined.left : joined.right;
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

export type FieldTargetMapEntry = {
  id: string;
  eventDay: string | null;
  hallId: string | null;
  hallName: string;
  venueName?: string | null;
};

export type FieldTargetMapResolution =
  | { kind: 'current' }
  | { kind: 'switch'; targetMap: FieldTargetMapEntry }
  | { kind: 'none' };

function fieldTargetLocation(payload: Pick<TweetAiAdapterApplyPayload, 'eventDay' | 'hallId' | 'hallName' | 'boothMatch'>) {
  const verified = payload.boothMatch?.matched ? payload.boothMatch : null;
  return {
    eventDay: payload.eventDay ?? verified?.eventDay ?? null,
    hallId: payload.hallId || (payload.hallName ? null : verified?.hallId ?? null),
    hallName: payload.hallName ?? verified?.hallName ?? null,
  };
}

export function resolveFieldTargetMapFromAi(options: {
  maps: readonly FieldTargetMapEntry[];
  activeMapId: string;
  activeEventDay?: string | null;
  activeHallId?: string | null;
  activeHallName?: string | null;
  payload: Pick<TweetAiAdapterApplyPayload, 'eventDay' | 'hallId' | 'hallName' | 'boothMatch'>;
}): FieldTargetMapResolution {
  const { maps, activeMapId, payload } = options;
  const { eventDay: day, hallId, hallName } = fieldTargetLocation(payload);
  if (!day && !hallId && !hallName) return { kind: 'current' };

  const onDay = day ? maps.filter(map => map.eventDay === day) : maps;
  let targets = hallId ? onDay.filter(map => map.hallId === hallId) : [];
  if (!targets.length && hallName) {
    const named = onDay.map(map => ({ name: map.hallName, venueName: map.venueName, map }));
    targets = matchActivityHallByName(named, hallName).map(row => row.map);
  } else if (!hallId && !hallName) {
    targets = [...onDay];
  }
  const activeDay = options.activeEventDay ?? maps.find(map => map.id === activeMapId)?.eventDay;
  if (targets.length > 1 && !day && activeDay) {
    const sameDay = targets.filter(map => map.eventDay === activeDay);
    if (sameDay.length) targets = sameDay;
  }
  if (targets.length > 1 && day && !hallId && !hallName && options.activeHallId) {
    const sameHall = targets.filter(map => map.hallId === options.activeHallId);
    if (sameHall.length) targets = sameHall;
  }
  if (targets.some(map => map.id === activeMapId)) return { kind: 'current' };
  if (targets.length === 1) return { kind: 'switch', targetMap: targets[0] };
  return { kind: 'none' };
}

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
  if (!incomingHallId && options.activeHallName?.trim() && options.incomingHallName?.trim()
    && !matchActivityHallByName([{ name: options.activeHallName }], options.incomingHallName).length) {
    return 'hall';
  }
  return null;
}

export function resolveFieldTempBoothStateForAi(options: {
  booths: readonly { id: string; code: string }[];
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  authoritativeBoothIds?: ReadonlySet<string>;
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
  const matchedBooth = fieldUnitByCode(options.booths, rawCode, options.authoritativeBoothIds);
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
  authoritativeBoothIds?: ReadonlySet<string>;
  payload: TweetAiAdapterApplyPayload;
  activeEventDay?: string | null;
  activeHallId?: string | null;
  activeHallName?: string | null;
}): FieldTempTargetBoothResolution {
  const location = fieldTargetLocation(options.payload);
  const mismatch = checkFieldLocationMismatch({
    activeEventDay: options.activeEventDay,
    activeHallId: options.activeHallId,
    activeHallName: options.activeHallName,
    incomingEventDay: location.eventDay,
    incomingHallId: location.hallId,
    incomingHallName: location.hallName,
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

    const matchedUnit = fieldUnitByCode(options.units, rawCode, options.authoritativeBoothIds);
    if (matchedUnit === null) return { status: 'unmatched' };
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
  authoritativeBoothIds?: ReadonlySet<string>;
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
