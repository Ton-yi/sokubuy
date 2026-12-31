import type { SupabaseClient } from '@supabase/supabase-js';
import {
  matchActivityHallByName, type TweetAiResolvedBoothState, type TweetAiAdapterApplyPayload, type TweetAiAdapterConfirmedProduct,
} from '../../lib/tweet-ai-entry-adapters.ts';
import type { QuickBarScrapeHandoffSeed } from '../../lib/task-ai-quick-bar.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { TweetAiSourceImage } from '../TweetAiCropModal.tsx';
import type { TaskEntryCatalog } from '../../lib/task-entry.ts';
import type { CustomerPortalCatalog } from '../../lib/customer-portal.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  type TweetAiAuthScope, type TweetAiBoothCandidate, type TweetAiBoothMatch, type TweetAiCapabilities, type TweetAiCropBox,
  type TweetAiModelId, type TweetAiParseInput, type TweetAiParseResult, TWEET_AI_MODEL_LABELS,
  TweetAiAutofillError, type TweetAiQuotaSummary,
} from '../../lib/tweet-ai-autofill.ts';

export type { TweetAiBoothCandidate };

export const CROSS_DAY_HALL_SEP = '::';

export function encodeCrossDayHallValue(day: string | null, hallId: string): string {
  return day && hallId ? `${day}${CROSS_DAY_HALL_SEP}${hallId}` : hallId;
}

export function decodeCrossDayHallValue(raw: string): { day: string | null; hallId: string } {
  const sepIndex = raw.indexOf(CROSS_DAY_HALL_SEP);
  return sepIndex > 0
    ? { day: raw.slice(0, sepIndex), hallId: raw.slice(sepIndex + CROSS_DAY_HALL_SEP.length) }
    : { day: null, hallId: raw };
}

type AiCatalog = TaskEntryCatalog | CustomerPortalCatalog;

function isAiCatalog(value: unknown): value is AiCatalog {
  return !!value && typeof value === 'object' && 'halls' in value && Array.isArray(value.halls)
    && 'days' in value && Array.isArray(value.days) && 'canAdd' in value;
}

export type TweetAiBoothContext = {
  crossDay?: import('../CrossDayBoothSyncControls.tsx').CrossDayContext;
  ensureDayLoaded?: (day: string | null) => Promise<unknown> | void;
  defaultLocation?: {
    eventDay: string | null; hallId: string | null; hallName?: string | null; boothCode: string | null;
  };
  days?: readonly (string | null)[];
  halls?: readonly {
    id: string;
    day: string | null;
    name: string;
    venueName?: string;
    canAdd?: boolean;
    boothsLoaded?: boolean;
  }[];
  resolveBoothState?: (query: {
    eventDay: string | null;
    hallId: string | null;
    boothCode: string | null;
  }, hydrated?: AiCatalog) => TweetAiResolvedBoothState | null;
  lockLocation?: boolean;
  lockedLocationLabel?: string;
  lockedHasCatalogImages?: boolean;
  /** When true (restricted Portal or field map), preserve out-of-scope AI day/hall instead of remapping onto a single open slot. */
  strictScope?: boolean;
};

type AiLocation = Pick<TweetAiBoothMatch, 'eventDay' | 'hallId' | 'hallName'>;
type AiBoothLocation = AiLocation & Pick<TweetAiBoothMatch, 'boothCode'>;

export function inAiScope(context: TweetAiBoothContext | undefined, location: Partial<AiLocation>) {
  const { eventDay, hallId, hallName } = location;
  if (eventDay && context?.crossDay?.lockedDays?.includes(eventDay)) return false;
  if (!context?.strictScope) return true;
  if (eventDay && context.days?.length && !context.days.includes(eventDay)) return false;
  if (!context.halls) return true;
  const halls = eventDay ? context.halls.filter(h => h.day === eventDay) : context.halls;
  if (hallId) return halls.some(h => h.id === hallId);
  return !hallName || matchActivityHallByName(halls, hallName).length > 0;
}

export function resolveInitialAiLocation(
  context: TweetAiBoothContext | undefined,
  aiDay: string | null,
  aiHallId: string | null,
  aiHallName: string | null,
  match: TweetAiBoothMatch | null,
) {
  const days = context?.days ?? [];
  const halls = context?.halls ?? [];
  const fallback = context?.defaultLocation;
  if (fallback && !aiDay && !aiHallId && !aiHallName && !match?.eventDay && !match?.hallId && !match?.hallName) {
    return { eventDay: fallback.eventDay, hallId: fallback.hallId ?? '', hallName: fallback.hallName ?? null };
  }
  const explicitDay = aiDay ?? match?.eventDay ?? null;
  if (!inAiScope(context, { eventDay: explicitDay })) {
    return { eventDay: explicitDay, hallId: '', hallName: aiHallName ?? match?.hallName ?? null };
  }
  const allowedMatch = match && inAiScope(context, match) ? match : null;
  if (match && !allowedMatch && !aiHallId && !aiHallName) {
    return { eventDay: explicitDay, hallId: '', hallName: match.hallName };
  }
  const verified = allowedMatch?.matched ? allowedMatch : null;
  const verifiedHalls = verified?.hallId ? halls.filter(h => h.id === verified.hallId) : [];
  const verifiedDay = verifiedHalls.length === 1 ? verifiedHalls[0].day : null;
  const predictedDay = verified?.eventDay ?? verifiedDay ?? aiDay ?? allowedMatch?.eventDay ?? null;
  const permittedDay = days.length && !days.includes(predictedDay) ? null : predictedDay;
  const day = days.length === 1 ? days[0] : halls.length === 1 ? halls[0].day : permittedDay;
  const choices = day === null ? halls : halls.filter(hall => hall.day === day);
  const verifiedHall = verified?.hallId || verified?.hallName ? verified : null;
  const hallId = verifiedHall ? verifiedHall.hallId ?? '' : aiHallId ?? allowedMatch?.hallId ?? '';
  const hallName = verifiedHall ? verifiedHall.hallName : aiHallName ?? allowedMatch?.hallName ?? null;
  const named = matchActivityHallByName(choices, hallName);
  if (context?.strictScope && choices.length === 1
    && ((hallId && hallId !== choices[0].id) || (hallName && !named.length))) {
    return { eventDay: day, hallId: '', hallName };
  }
  const hall = choices.length === 1 ? choices[0]
    : choices.find(candidate => candidate.id === hallId) ?? (named.length === 1 ? named[0] : undefined);
  // Keep a known cross-day ID available for reconciliation even before that day's booths load.
  const otherDay = !context?.strictScope && hallId ? halls.find(h => h.id === hallId) : undefined;
  return {
    eventDay: day ?? hall?.day ?? null,
    hallId: hall?.id ?? otherDay?.id ?? (halls.length ? '' : hallId),
    hallName: hall?.name ?? otherDay?.name ?? hallName,
  };
}

export function reconcileAiLocation(context: TweetAiBoothContext | undefined, draft: AiLocation): AiLocation {
  const halls = context?.halls;
  if (!halls?.length || context?.lockLocation) return draft;
  const { eventDay, hallId, hallName } = draft;
  if (!inAiScope(context, draft)) return draft;
  const choices = eventDay === null ? halls : halls.filter(h => h.day === eventDay);
  const byId = choices.filter(h => h.id === hallId);
  if (eventDay === null && byId.length > 1) return draft;
  const current = byId[0];
  const otherDay = halls.find(h => h.id === hallId && inAiScope(context, { eventDay: h.day }));
  const named = matchActivityHallByName(choices, otherDay?.name ?? hallName);
  const hall = current ?? (named.length === 1 ? named[0] : otherDay);
  if (!hall) return { eventDay, hallId: null, hallName };
  return { eventDay: hall.day, hallId: hall.id, hallName: hall.name };
}

export function initialAiDraftLocation(
  context: TweetAiBoothContext | undefined,
  { draft, boothMatch }: Extract<TweetAiParseResult, { status: 'ok' }>,
) {
  // A default booth or an in-scope hit with the same code cannot override an explicit restricted location.
  if (!inAiScope(context, draft)) {
    return { eventDay: draft.eventDay, hallId: draft.hallId ?? '', hallName: draft.hallName,
      nextBoothCode: draft.boothCode?.trim() ?? '', serverBoothMatch: null };
  }
  const code = draft.boothCode?.trim() || boothMatch?.boothCode?.trim();
  const selected = !code && context?.defaultLocation;
  if (selected) {
    return { eventDay: selected.eventDay, hallId: selected.hallId ?? '', hallName: selected.hallName ?? null,
      nextBoothCode: selected.boothCode ?? '', serverBoothMatch: null };
  }
  return {
    ...resolveInitialAiLocation(context, draft.eventDay, draft.hallId, draft.hallName, boothMatch),
    nextBoothCode: code ?? '', serverBoothMatch: boothMatch,
  };
}

function asBoothMatch(live: TweetAiResolvedBoothState, draft: AiBoothLocation): TweetAiBoothMatch {
  return {
    matched: live.matched, boothId: live.boothId ?? null, joinedBoothId: live.joinedBoothId ?? null,
    eventDay: live.eventDay ?? draft.eventDay, hallId: live.hallId ?? draft.hallId,
    hallName: live.hallName ?? draft.hallName, boothCode: live.boothCode ?? draft.boothCode,
    existingBoothName: live.existingBoothName ?? null, existingBoothInfoUrl: live.existingBoothInfoUrl ?? null,
    hasCatalogImages: live.hasCatalogImages, candidates: live.candidates,
  };
}

/** Keep metadata on the suggestion only, never on the unverified location displayed in the form. */
export function suggestAiBooth(match: TweetAiBoothMatch, draft: AiBoothLocation, halls?: TweetAiBoothContext['halls']): TweetAiBoothMatch {
  const { matched, candidates, ...candidate } = match;
  const venueName = halls?.find(h => h.id === match.hallId && (match.eventDay == null || h.day === match.eventDay))?.venueName;
  return {
    ...draft, matched: false, boothId: null, joinedBoothId: null, hasCatalogImages: false,
    existingBoothName: null, existingBoothInfoUrl: null,
    candidates: [{ ...candidate, venueName, boothCode: match.boothCode ?? draft.boothCode ?? '' }, ...(candidates ?? [])],
  };
}

/** Live lookup for both the inline and modal editors. An ambiguous day must stay ambiguous. */
export function resolveAiDraftBooth(context: TweetAiBoothContext | undefined, draft: AiBoothLocation) {
  if (context?.lockLocation || !context?.resolveBoothState || !draft.boothCode || !inAiScope(context, draft)) return null;
  const { eventDay, boothCode } = draft;
  const hall = context.halls?.find(h => h.id === draft.hallId && (eventDay === null || h.day === eventDay));
  const hallId = hall?.id ?? (context.halls?.length ? null : draft.hallId);
  let live = context.resolveBoothState({ eventDay, hallId, boothCode });
  const deferred = context.halls?.some(h => h.boothsLoaded === false && (eventDay === null || h.day === eventDay));
  if (!live && eventDay !== null && !deferred) {
    live = context.resolveBoothState({ eventDay: null, hallId: null, boothCode });
    // A single-map resolver cannot verify which day or hall an unscoped match belongs to.
    if (live?.matched && !live.hallId && !live.eventDay) return null;
  }
  if (!live || (live.matched && !inAiScope(context, live))) return null;
  if (live.matched && deferred && (eventDay === null || (live.eventDay != null && live.eventDay !== eventDay))) {
    return { boothMatch: suggestAiBooth(asBoothMatch(live, draft), draft, context.halls), switchTo: null, autoSwitched: false };
  }
  const switched = live.matched && live.hallId && (live.autoSwitched || live.hallId !== draft.hallId
    || (live.eventDay !== undefined && live.eventDay !== eventDay));
  const target = switched ? context.halls?.find(h => h.id === live.hallId
    && (live.eventDay === undefined || h.day === live.eventDay)) : undefined;
  const switchTo = switched && live.hallId ? {
    eventDay: live.eventDay === undefined ? target?.day ?? eventDay : live.eventDay,
    hallId: live.hallId,
    hallName: live.hallName ?? target?.name ?? null,
  } : null;
  const boothMatch = asBoothMatch(live, { eventDay, hallId, hallName: hall?.name ?? draft.hallName, ...switchTo, boothCode });
  return { boothMatch, switchTo, autoSwitched: Boolean(live.autoSwitched) };
}

export function collectAiBoothCandidates(
  context: TweetAiBoothContext | undefined, match: TweetAiBoothMatch | null,
  meta: ParseSuccessMeta | null, code: string,
): readonly TweetAiBoothCandidate[] {
  if (context?.lockLocation || match?.matched) return [];
  const includeServer = !code || code.toLowerCase() === meta?.initialBoothCode?.toLowerCase();
  const server = includeServer ? meta?.serverBoothMatch?.candidates : undefined;
  const seen = new Set<string>();
  return [...(match?.candidates ?? []), ...(server ?? [])].filter(candidate => {
    if (!inAiScope(context, candidate)) return false;
    const key = JSON.stringify([candidate.eventDay, candidate.hallId ?? candidate.hallName,
      candidate.boothId ?? candidate.boothCode, candidate.joinedBoothId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Use the returned dictionary immediately, even if React has not rendered the refreshed props yet. */
export function refreshAiBoothMatch(context: TweetAiBoothContext | undefined, payload: TweetAiApplyPayload, hydrated: unknown) {
  if (context?.lockLocation || !context?.resolveBoothState || !inAiScope(context, payload)) return payload;
  const { eventDay, hallId, boothCode } = payload;
  const live = context.resolveBoothState({ eventDay, hallId, boothCode }, isAiCatalog(hydrated) ? hydrated : undefined);
  if (!live || (live.matched && !inAiScope(context, live))) return payload;
  const boothMatch = asBoothMatch(live, payload);
  if (payload.manualLocation && live.matched && (boothMatch.hallId !== hallId || boothMatch.eventDay !== eventDay)) {
    return { ...payload, boothMatch: suggestAiBooth(boothMatch, { eventDay, hallId, hallName: payload.hallName, boothCode }, context.halls) };
  }
  const switched = live.matched && live.hallId && (live.autoSwitched || live.hallId !== hallId || boothMatch.eventDay !== eventDay);
  return {
    ...payload, boothMatch,
    ...(switched ? { eventDay: boothMatch.eventDay, hallId: boothMatch.hallId, hallName: boothMatch.hallName } : {}),
    ...(live.hasCatalogImages ? { catalogImageFiles: [], uploadCatalogImages: false } : {}),
  };
}

export function resolveConfirmedBoothNotice(text: string, included: boolean): string | null {
  return included && text.trim() ? text : null;
}

export type TweetAiConfirmedProduct = TweetAiAdapterConfirmedProduct;
export type TweetAiApplyPayload = TweetAiAdapterApplyPayload & {
  crossDaySource?: import('../../lib/task-entry.ts').CrossDayBoothCandidate;
  syncBoothToEventDays?: string[];
};

export type TweetAiDirectSubmitContext = Pick<TweetAiBoothMatch,
  'matched' | 'eventDay' | 'hallId' | 'boothCode' | 'boothId' | 'joinedBoothId'> & {
  selectedProducts: readonly Pick<EditableProductRow, 'name' | 'priceText' | 'quantityText' | 'purchaseLimitText'>[];
  boothNotice: string;
  includeBoothNotice: boolean;
};

export type TweetAiAutofillPanelProps = {
  client: SupabaseClient | null;
  scope: TweetAiAuthScope | null;
  capabilitiesOverride?: TweetAiCapabilities | null;
  parseOverride?: (input: TweetAiParseInput, signal: AbortSignal) => Promise<TweetAiParseResult>;
  initialTweetUrl?: string | null;
  autoOpenKey?: number;
  boothContext?: TweetAiBoothContext;
  mode?: 'full' | 'booth_metadata_only';
  allowCatalogImageUpload?: boolean;
  catalogUploadDisabledReason?: string;
  fillIfEmptyHint?: boolean;
  hideReferencePrice?: boolean;
  hideBoothNotice?: boolean;
  aiBoothNoteEnabled?: boolean;
  requireTaskProducts?: boolean;
  confirmLabel?: string;
  scene?: AppearanceScene;
  compact?: boolean;
  disabled?: boolean;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  hideCollapsedBar?: boolean;
  onDraftStateChange?: (hasDraft: boolean) => void;
  confirmInModal?: boolean;
  hideHeader?: boolean;
  handoffSeed?: QuickBarScrapeHandoffSeed | null;
  onDirtyChange?: (dirty: boolean) => void;
  onApply: (payload: TweetAiApplyPayload) => void | boolean | Promise<void | boolean>;
  onDirectSubmit?: (payload: TweetAiApplyPayload) => void | boolean | Promise<void | boolean>;
  canDirectSubmit?: (context: TweetAiDirectSubmitContext) => boolean;
  directSubmitLabel?: string;
  applyToFormLabel?: string;
  onClose?: () => void;
};

export type TweetAiHeaderTriggerProps = {
  expanded: boolean;
  hasDraft?: boolean;
  disabled?: boolean;
  scene?: AppearanceScene;
  className?: string;
  onClick: () => void;
};

export type TweetUrlQuickTriggerProps = {
  tweetUrl: string | null | undefined;
  disabled?: boolean;
  scene?: AppearanceScene;
  compact?: boolean;
  onTrigger: (canonicalUrl: string) => void;
  onDismiss?: () => void;
};

export type LocalManualImage = {
  id: number;
  file: File;
  previewUrl: string;
};

export type SourceCatalogImage = TweetAiSourceImage & {
  origin: 'manual' | 'fetched';
  removed: boolean;
};

export type EditableProductRow = {
  id: number;
  selected: boolean;
  name: string;
  priceText: string;
  quantityText: string;
  purchaseLimitText: string;
  cropBox: TweetAiCropBox | null;
  originalAiCropBox: TweetAiCropBox | null;
  croppedFile: File | null;
  croppedPreviewUrl: string | null;
  cropping: boolean;
  cropGen: number;
};

export type ParseSuccessMeta = {
  cacheHit: boolean;
  scrapeSourceTier: string;
  modelId: TweetAiModelId;
  includeVision: boolean;
  hasPersonalPurchaseNote: boolean;
  initialEventDay: string | null;
  initialHallId: string | null;
  initialBoothCode: string | null;
  serverBoothMatch: TweetAiBoothMatch | null;
};

export function resolvePanelOptions({
  client, scope, capabilitiesOverride = null, parseOverride, initialTweetUrl = null, autoOpenKey, boothContext,
  mode = 'full', allowCatalogImageUpload, catalogUploadDisabledReason, fillIfEmptyHint = false,
  hideReferencePrice = false, hideBoothNotice = false, aiBoothNoteEnabled = false, requireTaskProducts = true,
  confirmLabel, scene, compact = false, disabled = false, defaultExpanded = false, expanded: expandedProp,
  onExpandedChange, hideCollapsedBar = false, onDraftStateChange, hideHeader = false, handoffSeed = null,
  onDirtyChange, onApply, onDirectSubmit, canDirectSubmit, directSubmitLabel, applyToFormLabel, onClose, confirmInModal,
}: TweetAiAutofillPanelProps & { confirmInModal: boolean }) {
  return {
    client, scope, capabilitiesOverride, parseOverride, initialTweetUrl, autoOpenKey, boothContext, mode,
    allowCatalogImageUpload, catalogUploadDisabledReason, fillIfEmptyHint, hideReferencePrice,
    hideBoothNotice, aiBoothNoteEnabled, requireTaskProducts, confirmLabel, scene, compact, disabled, defaultExpanded, expandedProp,
    onExpandedChange, hideCollapsedBar, onDraftStateChange, confirmInModal, hideHeader, handoffSeed,
    onDirtyChange, onApply, onDirectSubmit, canDirectSubmit, directSubmitLabel, applyToFormLabel, onClose,
  };
}

export type PanelOptions = ReturnType<typeof resolvePanelOptions>;

export const MAX_MANUAL_IMAGES = 4;
export const MANUAL_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

export const FALLBACK_OVERRIDE_CAPABILITIES: TweetAiCapabilities = Object.freeze<TweetAiCapabilities>({
  enabled: true,
  denyReason: null,
  allowVision: true,
  allowCatalogImageUpload: true,
  models: [
    { id: 'agnes', label: TWEET_AI_MODEL_LABELS.agnes, supportsVision: true },
    { id: 'gemini', label: TWEET_AI_MODEL_LABELS.gemini, supportsVision: true },
  ],
  quota: {
    monthlyLimit: 500,
    usedCalls: 0,
    remainingCalls: 500,
    usageYm: '2026-12',
    hourlyLimit: 60,
    hourlyUsed: 0,
    totalLimit: null,
    totalUsed: null,
  },
});

export function formatShortDay(
  day: string | null,
  index: number,
  locale: SupportedLocale = 'zh-CN',
): string {
  const t = getTasksTranslator(locale);
  if (!day) return t('commonUnspecifiedDay');
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  const short = match ? `${match[1]}/${match[2]}` : day;
  return t('commonDayNumberedWithDate', { index: index + 1, date: short });
}

export function mapDenyReasonMessage(
  reason: string | null,
  locale: SupportedLocale = 'zh-CN',
): string {
  const t = getTasksTranslator(locale);
  switch (reason) {
    case 'no_models_configured':
      return t('aiReasonNoModel');
    case 'event_closed':
      return t('aiReasonEventClosed');
    case 'read_only':
      return t('aiReasonReadonly');
    case 'locked':
    case 'cutoff_locked':
      return t('aiReasonLocked');
    case 'policy_disabled':
    case 'ai_disabled':
    case 'team_ai_disabled':
    case 'allow_add_disabled':
      return t('aiReasonDisabled');
    default:
      return t('aiUnavailableNow');
  }
}

const MAX_CONFIRMED_PRICE_MINOR = 1_000_000_000;
const MAX_CONFIRMED_QUANTITY = 1_000_000;

export function parsePriceMinorInputStrict(
  raw: string,
  locale: SupportedLocale = 'zh-CN',
): { ok: true; value: number | null } | { ok: false; error: string } {
  const t = getTasksTranslator(locale);
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: t('aiRefPriceNonNegInt') };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_CONFIRMED_PRICE_MINOR) {
    return { ok: false, error: t('aiRefPriceOutOfRange') };
  }
  return { ok: true, value };
}

export function parseQuantityInputStrict(
  raw: string,
  locale: SupportedLocale = 'zh-CN',
): { ok: true; value: number } | { ok: false; error: string } {
  const t = getTasksTranslator(locale);
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return { ok: false, error: t('aiQtyPosInt') };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CONFIRMED_QUANTITY) {
    return { ok: false, error: t('aiQtyRangeError', { max: MAX_CONFIRMED_QUANTITY }) };
  }
  return { ok: true, value };
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  );
}

export function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TweetAiAutofillError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

export function formatQuotaText(
  quota: TweetAiQuotaSummary | null,
  locale: SupportedLocale = 'zh-CN',
): string | null {
  if (!quota) return null;
  const t = getTasksTranslator(locale);
  if (quota.totalLimit !== null && quota.totalUsed !== null) {
    const linkRemaining = Math.max(0, quota.totalLimit - quota.totalUsed);
    const effective = Math.min(linkRemaining, quota.remainingCalls);
    return t('aiQuotaRemainingShort', { count: effective });
  }
  return t('aiQuotaRemainingTitle', { remaining: quota.remainingCalls, limit: quota.monthlyLimit });
}
