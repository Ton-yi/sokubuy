import type { SupabaseClient } from '@supabase/supabase-js';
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
  if (sepIndex > 0) {
    return {
      day: raw.slice(0, sepIndex),
      hallId: raw.slice(sepIndex + CROSS_DAY_HALL_SEP.length),
    };
  }
  return { day: null, hallId: raw };
}
import type { QuickBarScrapeHandoffSeed } from '../../lib/task-ai-quick-bar.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { TweetAiSourceImage } from '../TweetAiCropModal.tsx';
import type { TaskEntryCatalog } from '../../lib/task-entry.ts';
import type { CustomerPortalCatalog } from '../../lib/customer-portal.ts';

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
  }[];
  resolveBoothState?: (query: {
    eventDay: string | null;
    hallId: string | null;
    boothCode: string | null;
  }, hydrated?: AiCatalog) => {
    matched: boolean;
    boothId?: string | null;
    joinedBoothId?: string | null;
    hallId?: string | null;
    hallName?: string | null;
    eventDay?: string | null;
    boothCode?: string | null;
    existingBoothName?: string | null;
    existingBoothInfoUrl?: string | null;
    hasCatalogImages: boolean;
    candidates?: readonly TweetAiBoothCandidate[];
    autoSwitched?: boolean;
  } | null;
  lockLocation?: boolean;
  lockedLocationLabel?: string;
  lockedHasCatalogImages?: boolean;
  /** When true (restricted public-intake portal), preserve out-of-scope AI day/hall instead of remapping onto a single open slot. */
  strictScope?: boolean;
};

export function resolveInitialAiLocation(
  context: TweetAiBoothContext | undefined,
  aiDay: string | null,
  aiHallId: string | null,
  aiHallName: string | null,
  match: TweetAiBoothMatch | null,
) {
  const days = context?.days ?? [];
  const halls = context?.halls ?? [];
  const predictedDay = aiDay ?? match?.eventDay ?? null;
  const fallback = context?.defaultLocation;
  if (fallback && !predictedDay && !aiHallId && !aiHallName && !match?.hallId && !match?.hallName) {
    return { eventDay: fallback.eventDay, hallId: fallback.hallId ?? '', hallName: fallback.hallName ?? null };
  }
  if (context?.strictScope && predictedDay && days.length && !days.includes(predictedDay)) {
    return {
      eventDay: predictedDay,
      hallId: '',
      hallName: aiHallName ?? match?.hallName ?? null,
    };
  }
  const permittedDay = days.length && !days.includes(predictedDay) ? null : predictedDay;
  const day = days.length === 1 ? days[0] : halls.length === 1 ? halls[0].day : permittedDay;
  const choices = day === null ? halls : halls.filter(hall => hall.day === day);
  const hallId = aiHallId ?? match?.hallId ?? '';
  const hallName = aiHallName ?? match?.hallName ?? null;
  const hall = choices.length === 1 ? choices[0]
    : choices.find(candidate => candidate.id === hallId)
      ?? choices.find(candidate => candidate.name.trim().toLowerCase() === hallName?.trim().toLowerCase());
  return {
    eventDay: days.length === 1 ? day : day ?? hall?.day ?? null,
    hallId: hall?.id ?? (halls.length ? '' : hallId),
    hallName: hall?.name ?? (halls.length ? null : hallName),
  };
}

export function initialAiDraftLocation(
  context: TweetAiBoothContext | undefined,
  { draft, boothMatch }: Extract<TweetAiParseResult, { status: 'ok' }>,
) {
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

/** Use the returned dictionary immediately, even if React has not rendered the refreshed props yet. */
export function refreshAiBoothMatch(context: TweetAiBoothContext | undefined, payload: TweetAiApplyPayload, hydrated: unknown) {
  if (context?.lockLocation || !context?.resolveBoothState) return payload;
  const { eventDay, hallId, hallName, boothCode } = payload;
  const live = context.resolveBoothState({ eventDay, hallId, boothCode }, isAiCatalog(hydrated) ? hydrated : undefined);
  if (!live) return payload;
  const boothMatch: TweetAiBoothMatch = {
    eventDay, hallId, hallName, boothCode, matched: live.matched, boothId: live.boothId ?? null,
    joinedBoothId: live.joinedBoothId ?? null, existingBoothName: live.existingBoothName ?? null,
    existingBoothInfoUrl: live.existingBoothInfoUrl ?? null, hasCatalogImages: live.hasCatalogImages,
  };
  return { ...payload, boothMatch, ...(live.hasCatalogImages ? { catalogImageFiles: [], uploadCatalogImages: false } : {}) };
}

export function resolveConfirmedBoothNotice(text: string, included: boolean): string | null {
  return included && text.trim() ? text : null;
}

export type TweetAiConfirmedProduct = {
  name: string;
  referenceUnitPriceMinor: number | null;
  quantity: number;
  purchaseLimitText: string | null;
  croppedImageFile: File | null;
  cropBox: TweetAiCropBox | null;
};

export type TweetAiApplyPayload = {
  crossDaySource?: import('../../lib/task-entry.ts').CrossDayBoothCandidate;
  syncBoothToEventDays?: string[];
  eventDay: string | null;
  hallId: string | null;
  hallName: string | null;
  boothCode: string | null;
  circleName: string | null;
  boothInfoUrl: string | null;
  boothNotice: string | null;
  products: TweetAiConfirmedProduct[];
  catalogImageFiles: File[];
  uploadCatalogImages: boolean;
  boothMatch: TweetAiBoothMatch | null;
  hasPersonalPurchaseNote: boolean;
};

export type TweetAiDirectSubmitContext = {
  matched: boolean;
  eventDay: string | null;
  hallId: string | null;
  boothCode: string | null;
  boothId: string | null;
  joinedBoothId: string | null;
  selectedProducts: readonly {
    name: string;
    priceText: string;
    quantityText: string;
    purchaseLimitText: string;
  }[];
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
  client,
  scope,
  capabilitiesOverride = null,
  parseOverride,
  initialTweetUrl = null,
  autoOpenKey,
  boothContext,
  mode = 'full',
  allowCatalogImageUpload,
  catalogUploadDisabledReason,
  fillIfEmptyHint = false,
  hideReferencePrice = false,
  hideBoothNotice = false,
  aiBoothNoteEnabled = false, requireTaskProducts = true,
  confirmLabel,
  scene,
  compact = false,
  disabled = false,
  defaultExpanded = false,
  expanded: expandedProp,
  onExpandedChange,
  hideCollapsedBar = false,
  onDraftStateChange,
  hideHeader = false,
  handoffSeed = null,
  onDirtyChange,
  onApply,
  onDirectSubmit,
  canDirectSubmit,
  directSubmitLabel,
  applyToFormLabel,
  onClose,
  confirmInModal,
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
