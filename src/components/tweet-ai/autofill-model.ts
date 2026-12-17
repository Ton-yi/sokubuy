import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  type TweetAiAuthScope, type TweetAiBoothMatch, type TweetAiCapabilities, type TweetAiCropBox,
  type TweetAiModelId, type TweetAiParseInput, type TweetAiParseResult, TWEET_AI_MODEL_LABELS,
  TweetAiAutofillError, type TweetAiQuotaSummary,
} from '../../lib/tweet-ai-autofill.ts';
import type { QuickBarScrapeHandoffSeed } from '../../lib/task-ai-quick-bar.ts';
import type { TweetAiSourceImage } from '../TweetAiCropModal.tsx';

export type TweetAiBoothContext = {
  crossDay?: import('../CrossDayBoothSyncControls.tsx').CrossDayContext;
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
  }) => {
    matched: boolean;
    boothId?: string | null;
    joinedBoothId?: string | null;
    existingBoothName?: string | null;
    existingBoothInfoUrl?: string | null;
    hasCatalogImages: boolean;
  } | null;
  lockLocation?: boolean;
  lockedLocationLabel?: string;
  lockedHasCatalogImages?: boolean;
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
  onClose,
  confirmInModal,
}: TweetAiAutofillPanelProps & { confirmInModal: boolean }) {
  return {
    client, scope, capabilitiesOverride, parseOverride, initialTweetUrl, autoOpenKey, boothContext, mode,
    allowCatalogImageUpload, catalogUploadDisabledReason, fillIfEmptyHint, hideReferencePrice,
    hideBoothNotice, aiBoothNoteEnabled, requireTaskProducts, confirmLabel, scene, compact, disabled, defaultExpanded, expandedProp,
    onExpandedChange, hideCollapsedBar, onDraftStateChange, confirmInModal, hideHeader, handoffSeed,
    onDirtyChange, onApply, onClose,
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

export function formatShortDay(day: string | null, index: number): string {
  if (!day) return '未指定日期';
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  const short = match ? `${match[1]}/${match[2]}` : day;
  return `第 ${index + 1} 天 · ${short}`;
}

export function mapDenyReasonMessage(reason: string | null): string {
  switch (reason) {
    case 'no_models_configured':
      return '当前尚未配置可用的 AI 解析模型，请联系团队管理员。';
    case 'event_closed':
      return '活动已结束或已归档，无法使用 AI 解析填单。';
    case 'read_only':
      return '当前分享链接为只读模式，无法使用 AI 解析填单。';
    case 'locked':
    case 'cutoff_locked':
      return '当前活动或分享链接已锁定，暂不可使用 AI 解析填单。';
    case 'policy_disabled':
    case 'ai_disabled':
    case 'team_ai_disabled':
    case 'allow_add_disabled':
      return '当前活动或分享链接未开放 AI 解析填单功能。';
    default:
      return '当前暂不可使用 AI 解析填单功能。';
  }
}

const MAX_CONFIRMED_PRICE_MINOR = 1_000_000_000;
const MAX_CONFIRMED_QUANTITY = 1_000_000;

export function parsePriceMinorInputStrict(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '参考单价须为非负整数（或留空）。' };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_CONFIRMED_PRICE_MINOR) {
    return { ok: false, error: '参考单价超出允许范围。' };
  }
  return { ok: true, value };
}

export function parseQuantityInputStrict(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return { ok: false, error: '需求数量须为正整数。' };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CONFIRMED_QUANTITY) {
    return { ok: false, error: `需求数量须为 1 至 ${MAX_CONFIRMED_QUANTITY} 的整数。` };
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

export function formatQuotaText(quota: TweetAiQuotaSummary | null): string | null {
  if (!quota) return null;
  if (quota.totalLimit !== null && quota.totalUsed !== null) {
    const linkRemaining = Math.max(0, quota.totalLimit - quota.totalUsed);
    const effective = Math.min(linkRemaining, quota.remainingCalls);
    return `剩余 ${effective} 次`;
  }
  return `本月剩余 ${quota.remainingCalls}/${quota.monthlyLimit}`;
}
