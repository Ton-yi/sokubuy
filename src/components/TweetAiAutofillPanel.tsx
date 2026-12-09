import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crop,
  ImagePlus,
  Info,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { normalizeBoothInfoUrl } from '../lib/booth-info-url.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import {
  TWEET_AI_MODEL_LABELS,
  TweetAiAutofillError,
  decodeFetchedTweetImageToFile,
  fetchTweetAiCapabilities,
  formatTweetAiScrapeSourceLabel,
  parseTweetAiAutofill,
  type TweetAiAuthScope,
  type TweetAiBoothMatch,
  type TweetAiCapabilities,
  type TweetAiCropBox,
  type TweetAiModelId,
  type TweetAiParseInput,
  type TweetAiParseResult,
  type TweetAiQuotaSummary,
} from '../lib/tweet-ai-autofill.ts';
import {
  cropImageFileByBox,
  detectPublicAutofillUrlInText,
  fileToManualTweetImageInput,
  resolveCatalogUploadCheckboxState,
} from '../lib/tweet-ai-cropper.ts';
import {
  resolveQuickBarScrapeFallbackMessage,
  type QuickBarScrapeHandoffSeed,
  type TweetAiConfirmSeed,
} from '../lib/task-ai-quick-bar.ts';
import { Button } from '../ui/index.ts';
import { TweetAiConfirmModal } from './TweetAiConfirmModal.tsx';
import { TweetAiCropModal, type TweetAiSourceImage } from './TweetAiCropModal.tsx';
import { TweetAiModelChips } from './TweetAiModelChips.tsx';
import './tweet-ai-autofill.css';

export type TweetAiBoothContext = {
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

export type TweetAiConfirmedProduct = {
  name: string;
  referenceUnitPriceMinor: number | null;
  quantity: number;
  purchaseLimitText: string | null;
  croppedImageFile: File | null;
  cropBox: TweetAiCropBox | null;
};

export type TweetAiApplyPayload = {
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

type LocalManualImage = {
  id: number;
  file: File;
  previewUrl: string;
};

type SourceCatalogImage = TweetAiSourceImage & {
  origin: 'manual' | 'fetched';
  removed: boolean;
};

type EditableProductRow = {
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

type ParseSuccessMeta = {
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

const MAX_MANUAL_IMAGES = 4;
const MANUAL_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

const FALLBACK_OVERRIDE_CAPABILITIES: TweetAiCapabilities = Object.freeze<TweetAiCapabilities>({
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

function formatShortDay(day: string | null, index: number): string {
  if (!day) return '未指定日期';
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  const short = match ? `${match[1]}/${match[2]}` : day;
  return `第 ${index + 1} 天 · ${short}`;
}

function mapDenyReasonMessage(reason: string | null): string {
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

function parsePriceMinorInputStrict(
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

function parseQuantityInputStrict(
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

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  );
}

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TweetAiAutofillError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

function formatQuotaText(quota: TweetAiQuotaSummary | null): string | null {
  if (!quota) return null;
  if (quota.totalLimit !== null && quota.totalUsed !== null) {
    const linkRemaining = Math.max(0, quota.totalLimit - quota.totalUsed);
    const effective = Math.min(linkRemaining, quota.remainingCalls);
    return `剩余 ${effective} 次`;
  }
  return `本月剩余 ${quota.remainingCalls}/${quota.monthlyLimit}`;
}

export function TweetAiHeaderTrigger({
  expanded,
  hasDraft = false,
  disabled = false,
  scene,
  className,
  onClick,
}: TweetAiHeaderTriggerProps): ReactElement {
  const isExpressive = scene === 'expressive';
  const composedClassName = `tweet-ai-header-trigger${className ? ` ${className}` : ''}`;
  return (
    <button
      type="button"
      className={composedClassName}
      data-ui-root=""
      data-ui-scene={scene}
      data-expanded={expanded ? '' : undefined}
      data-has-draft={hasDraft && !expanded ? '' : undefined}
      data-no-swipe=""
      aria-label="AI 推文与品书填单"
      title={expanded ? '收起 AI 推文与品书填单' : 'AI 推文与品书填单'}
      aria-expanded={expanded}
      aria-pressed={expanded}
      disabled={disabled}
      onClick={onClick}
    >
      <Sparkles size={isExpressive ? 17 : 15} aria-hidden="true" />
      {hasDraft && !expanded && (
        <span className="tweet-ai-header-trigger-dot" aria-hidden="true" />
      )}
    </button>
  );
}

export function TweetUrlQuickTrigger({
  tweetUrl,
  disabled = false,
  scene,
  compact = false,
  onTrigger,
  onDismiss,
}: TweetUrlQuickTriggerProps): ReactElement | null {
  const detected = useMemo(() => detectPublicAutofillUrlInText(tweetUrl), [tweetUrl]);
  if (!detected) return null;

  return (
    <div
      className="tweet-ai-quick-trigger"
      data-ui-root=""
      data-ui-scene={scene}
      data-compact={compact ? '' : undefined}
    >
      <button
        type="button"
        className="tweet-ai-quick-trigger-btn"
        disabled={disabled}
        onClick={() => onTrigger(detected.canonicalUrl)}
      >
        <Sparkles size={14} aria-hidden="true" />
        <span>{detected.kind === 'tweet' ? '解析推文与品书填单' : '解析网页品书填单'}</span>
      </button>
      {onDismiss && (
        <button
          type="button"
          className="tweet-ai-quick-trigger-dismiss"
          aria-label="忽略链接识别提示"
          title="忽略"
          disabled={disabled}
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function TweetAiAutofillPanel({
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
  confirmLabel,
  scene,
  compact = false,
  disabled = false,
  defaultExpanded = false,
  expanded: expandedProp,
  onExpandedChange,
  hideCollapsedBar = false,
  onDraftStateChange,
  confirmInModal = false,
  hideHeader = false,
  handoffSeed = null,
  onDirtyChange,
  onApply,
  onClose,
}: TweetAiAutofillPanelProps): ReactElement | null {
  const panelId = useId();
  const urlInputId = `${panelId}-tweet-url`;
  const noteInputId = `${panelId}-purchase-note`;
  const manualTextId = `${panelId}-manual-text`;

  const panelRef = useRef<HTMLElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const manualFileInputRef = useRef<HTMLInputElement | null>(null);
  const scopeRef = useRef<TweetAiAuthScope | null>(scope);
  scopeRef.current = scope;

  const nextImageIdRef = useRef(1);
  const nextProductIdRef = useRef(1);
  const nextConfirmSeedIdRef = useRef(1);
  const lastAutoOpenKeyRef = useRef<number | undefined>(autoOpenKey);
  const lastHandoffSeedIdRef = useRef<number | null>(null);
  const activeParseAbortRef = useRef<AbortController | null>(null);
  const activeCropAbortRef = useRef<AbortController | null>(null);
  const trackedUrlsRef = useRef<Set<string>>(new Set());

  const trackObjectUrl = useCallback((file: File): string => {
    const url = URL.createObjectURL(file);
    trackedUrlsRef.current.add(url);
    return url;
  }, []);

  const revokeTrackedUrl = useCallback((url: string | null | undefined) => {
    if (!url) return;
    if (trackedUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      trackedUrlsRef.current.delete(url);
    }
  }, []);

  const revokeAllTrackedUrls = useCallback(() => {
    for (const url of trackedUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    trackedUrlsRef.current.clear();
  }, []);

  const mountedRef = useRef(true);
  const cropGenByProductRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeParseAbortRef.current?.abort();
      activeCropAbortRef.current?.abort();
      cropGenByProductRef.current.clear();
      revokeAllTrackedUrls();
    };
  }, [revokeAllTrackedUrls]);

  const scopeKey = scope === null
    ? ''
    : scope.kind === 'member'
      ? `member:${scope.teamId}:${scope.eventId}:${scope.accessToken ?? ''}`
      : `portal:${scope.token}`;

  const canRunCloud = Boolean(client && scope);
  const hasOverrideCap = capabilitiesOverride !== null && capabilitiesOverride !== undefined;
  const hasParseOverride = Boolean(parseOverride);

  const [internalExpanded, setInternalExpanded] = useState<boolean>(() => Boolean(defaultExpanded));
  const isExpandedControlled = expandedProp !== undefined;
  const expanded = isExpandedControlled ? Boolean(expandedProp) : internalExpanded;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const prevExpandedForScrollRef = useRef(expanded);

  useEffect(() => {
    const wasExpanded = prevExpandedForScrollRef.current;
    prevExpandedForScrollRef.current = expanded;
    if (!expanded || wasExpanded) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
    const rafId = window.requestAnimationFrame(() => {
      const target = panelRef.current;
      if (!target || typeof target.scrollIntoView !== 'function') return;
      const scrollHost = target.closest<HTMLElement>('.mobile-sheet-scroll, .field-sheet');
      if (scrollHost) {
        const hostRect = scrollHost.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        if (targetRect.top < hostRect.top + 4 || targetRect.top > hostRect.bottom - 48) {
          target.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'smooth' });
        }
        return;
      }
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [expanded]);
  const setExpandedState = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function'
        ? (next as (prev: boolean) => boolean)(expandedRef.current)
        : next;
      if (!isExpandedControlled) {
        setInternalExpanded(resolved);
      }
      onExpandedChange?.(resolved);
    },
    [isExpandedControlled, onExpandedChange],
  );
  const [fetchedCapabilities, setFetchedCapabilities] = useState<{
    scopeKey: string;
    data: TweetAiCapabilities;
  } | null>(null);
  const [loadingCapabilities, setLoadingCapabilities] = useState(false);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [capabilitiesRetryCount, setCapabilitiesRetryCount] = useState(0);
  const [latestQuota, setLatestQuota] = useState<TweetAiQuotaSummary | null>(null);

  const [selectedModelId, setSelectedModelId] = useState<TweetAiModelId | null>(null);

  const [tweetUrlInput, setTweetUrlInput] = useState(() => (initialTweetUrl ?? '').trim());
  const [userPurchaseNote, setUserPurchaseNote] = useState('');
  const [manualSectionOpen, setManualSectionOpen] = useState(false);
  const [manualText, setManualText] = useState('');
  const [manualImages, setManualImages] = useState<LocalManualImage[]>([]);
  const [manualImageWarning, setManualImageWarning] = useState<string | null>(null);
  const [manualDragOver, setManualDragOver] = useState(false);
  const manualDragDepthRef = useRef(0);

  const [scrapeFallbackActive, setScrapeFallbackActive] = useState(false);
  const [preservedTweetUrl, setPreservedTweetUrl] = useState<string | null>(null);
  const [scrapeFallbackMessage, setScrapeFallbackMessage] = useState<string | null>(null);

  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  // Confirmation card editable state
  const [parseMeta, setParseMeta] = useState<ParseSuccessMeta | null>(null);
  const [sourceImages, setSourceImages] = useState<SourceCatalogImage[]>([]);
  const [draftEventDay, setDraftEventDay] = useState<string | null>(null);
  const [draftHallId, setDraftHallId] = useState<string>('');
  const [draftHallName, setDraftHallName] = useState<string | null>(null);
  const [draftBoothCode, setDraftBoothCode] = useState('');
  const [draftCircleName, setDraftCircleName] = useState('');
  const [draftBoothInfoUrl, setDraftBoothInfoUrl] = useState('');
  const [draftBoothNotice, setDraftBoothNotice] = useState('');
  const [draftProducts, setDraftProducts] = useState<EditableProductRow[]>([]);
  const [catalogUploadPref, setCatalogUploadPref] = useState<boolean | null>(null);
  const [cropModalProductId, setCropModalProductId] = useState<number | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  // Confirmation modal mode (confirmInModal === true)
  const [confirmModalSeed, setConfirmModalSeed] = useState<TweetAiConfirmSeed | null>(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);

  const sourceImagesRef = useRef<SourceCatalogImage[]>(sourceImages);
  sourceImagesRef.current = sourceImages;
  const draftProductsRef = useRef<EditableProductRow[]>(draftProducts);
  draftProductsRef.current = draftProducts;

  // Sync autoOpenKey & initialTweetUrl without ever firing an automatic AI call
  useEffect(() => {
    if (autoOpenKey !== undefined && autoOpenKey !== lastAutoOpenKeyRef.current && autoOpenKey > 0) {
      lastAutoOpenKeyRef.current = autoOpenKey;
      setExpandedState(true);
      const nextUrl = (initialTweetUrl ?? '').trim();
      if (nextUrl) {
        setTweetUrlInput(nextUrl);
        const parsed = detectPublicAutofillUrlInText(nextUrl);
        if (preservedTweetUrl && parsed?.canonicalUrl !== preservedTweetUrl) {
          setScrapeFallbackActive(false);
          setPreservedTweetUrl(null);
          setScrapeFallbackMessage(null);
        }
      }
      requestAnimationFrame(() => {
        urlInputRef.current?.focus();
      });
    }
  }, [autoOpenKey, initialTweetUrl, preservedTweetUrl, setExpandedState]);

  useEffect(() => {
    const nextUrl = (initialTweetUrl ?? '').trim();
    if (!nextUrl) return;
    setTweetUrlInput(prev => (prev.trim() ? prev : nextUrl));
  }, [initialTweetUrl]);

  useEffect(() => {
    setLatestQuota(null);
  }, [scopeKey]);

  const hasDraft = Boolean(parseMeta || confirmModalSeed);
  const lastDraftStateRef = useRef<boolean>(hasDraft);
  useEffect(() => {
    if (lastDraftStateRef.current !== hasDraft) {
      lastDraftStateRef.current = hasDraft;
      onDraftStateChange?.(hasDraft);
    }
  }, [hasDraft, onDraftStateChange]);

  // onDirtyChange: notify parent whenever panel dirty state flips.
  const isPanelDirty = Boolean(
    tweetUrlInput.trim()
    || userPurchaseNote.trim()
    || manualText.trim()
    || manualImages.length > 0
    || hasDraft
    || parsing,
  );
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const lastDirtyRef = useRef<boolean>(false);
  useEffect(() => {
    if (lastDirtyRef.current !== isPanelDirty) {
      lastDirtyRef.current = isPanelDirty;
      onDirtyChangeRef.current?.(isPanelDirty);
    }
  }, [isPanelDirty]);
  useEffect(() => () => {
    if (lastDirtyRef.current) {
      lastDirtyRef.current = false;
      onDirtyChangeRef.current?.(false);
    }
  }, []);

  // Fetch capabilities lazily when expanded (or always, in frameless/hide-header mode)
  useEffect(() => {
    if ((!expanded && !hideHeader) || hasOverrideCap || !canRunCloud || !client || !scopeKey) return;
    if (fetchedCapabilities && fetchedCapabilities.scopeKey === scopeKey) return;

    const controller = new AbortController();
    let active = true;
    setLoadingCapabilities(true);
    setCapabilitiesError(null);

    const currentScope = scopeRef.current;
    if (!currentScope) {
      setLoadingCapabilities(false);
      return;
    }

    fetchTweetAiCapabilities(client, currentScope, controller.signal)
      .then(data => {
        if (!active) return;
        setFetchedCapabilities({ scopeKey, data });
        setLatestQuota(data.quota);
      })
      .catch(error => {
        if (!active || isAbortError(error)) return;
        setCapabilitiesError(formatErrorMessage(error, '暂时无法加载 AI 填单配置，请稍后重试。'));
      })
      .finally(() => {
        if (active) setLoadingCapabilities(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [expanded, hideHeader, hasOverrideCap, canRunCloud, client, scopeKey, fetchedCapabilities, capabilitiesRetryCount]);

  const effectiveCapabilities: TweetAiCapabilities | null = useMemo(() => {
    if (capabilitiesOverride) return capabilitiesOverride;
    if (fetchedCapabilities && fetchedCapabilities.scopeKey === scopeKey) {
      return fetchedCapabilities.data;
    }
    if (hasParseOverride && !canRunCloud) {
      return FALLBACK_OVERRIDE_CAPABILITIES;
    }
    return null;
  }, [capabilitiesOverride, fetchedCapabilities, scopeKey, hasParseOverride, canRunCloud]);

  // Keep selectedModelId aligned with available models
  useEffect(() => {
    if (!effectiveCapabilities) return;
    const models = effectiveCapabilities.models;
    if (models.length === 0) {
      setSelectedModelId(null);
      return;
    }
    setSelectedModelId(prev => (prev && models.some(m => m.id === prev) ? prev : models[0].id));
  }, [effectiveCapabilities]);

  useEffect(() => {
    if (disabled || parsing || !manualSectionOpen) {
      manualDragDepthRef.current = 0;
      setManualDragOver(false);
    }
  }, [disabled, parsing, manualSectionOpen]);

  const activeQuota = latestQuota ?? effectiveCapabilities?.quota ?? null;
  const detectedTweetUrl = useMemo(() => detectPublicAutofillUrlInText(tweetUrlInput), [tweetUrlInput]);

  const clearDraftResources = useCallback(() => {
    activeCropAbortRef.current?.abort();
    activeCropAbortRef.current = null;
    for (const img of sourceImagesRef.current) {
      revokeTrackedUrl(img.previewUrl);
    }
    for (const product of draftProductsRef.current) {
      revokeTrackedUrl(product.croppedPreviewUrl);
    }
    setSourceImages([]);
    setDraftProducts([]);
    setParseMeta(null);
    setCropModalProductId(null);
    setApplyError(null);
    setCatalogUploadPref(null);
  }, [revokeTrackedUrl]);

  // handoffSeed: adopt scrape-fallback context handed off from the quick-add bar.
  useEffect(() => {
    if (!handoffSeed) return;
    if (handoffSeed.id === lastHandoffSeedIdRef.current) return;
    lastHandoffSeedIdRef.current = handoffSeed.id;
    activeParseAbortRef.current?.abort();
    activeParseAbortRef.current = null;
    setParsing(false);
    clearDraftResources();
    setConfirmModalOpen(false);
    setConfirmModalSeed(null);
    setExpandedState(true);
    setTweetUrlInput(handoffSeed.tweetUrl);
    setUserPurchaseNote(handoffSeed.userPurchaseNote);
    setPreservedTweetUrl(handoffSeed.tweetUrl || null);
    setScrapeFallbackActive(true);
    setScrapeFallbackMessage(handoffSeed.scrapeMessage);
    setManualSectionOpen(true);
    setManualText('');
    setParseError(null);
    setManualImages(prev => {
      for (const item of prev) revokeTrackedUrl(item.previewUrl);
      if (!handoffSeed.manualImageFile) return [];
      const file = handoffSeed.manualImageFile;
      return [{
        id: nextImageIdRef.current++,
        file,
        previewUrl: trackObjectUrl(file),
      }];
    });
  }, [handoffSeed, setExpandedState, clearDraftResources, revokeTrackedUrl, trackObjectUrl]);

  const addManualImageFiles = useCallback((files: File[]) => {
    const valid = files.filter(file => file.size > 0 && (!file.type || file.type.startsWith('image/')));
    if (valid.length === 0) return;

    setParseError(null);
    setManualImages(prev => {
      const remaining = Math.max(0, MAX_MANUAL_IMAGES - prev.length);
      if (remaining === 0) {
        setManualImageWarning(`最多可添加 ${MAX_MANUAL_IMAGES} 张品书截图`);
        return prev;
      }
      const accepted = valid.slice(0, remaining);
      setManualImageWarning(valid.length > remaining ? `已达到上限，最多保留 ${MAX_MANUAL_IMAGES} 张品书截图` : null);
      const created: LocalManualImage[] = accepted.map(file => ({
        id: nextImageIdRef.current++,
        file,
        previewUrl: trackObjectUrl(file),
      }));
      return [...prev, ...created];
    });
  }, [trackObjectUrl]);

  const removeManualImage = useCallback((id: number) => {
    setManualImageWarning(null);
    setManualImages(prev => {
      const target = prev.find(item => item.id === id);
      if (target) revokeTrackedUrl(target.previewUrl);
      return prev.filter(item => item.id !== id);
    });
  }, [revokeTrackedUrl]);

  const runCropForProduct = useCallback(async (
    productId: number,
    cropGen: number,
    sourceFile: File,
    box: TweetAiCropBox,
    productName: string,
    signal: AbortSignal,
  ) => {
    try {
      const croppedFile = await cropImageFileByBox(sourceFile, box, {
        outputName: productName || `item-${productId}`,
        signal,
      });
      if (
        signal.aborted
        || !mountedRef.current
        || cropGenByProductRef.current.get(productId) !== cropGen
      ) {
        return;
      }
      const previewUrl = trackObjectUrl(croppedFile);
      setDraftProducts(prev => prev.map(row => {
        if (row.id !== productId || row.cropGen !== cropGen) return row;
        revokeTrackedUrl(row.croppedPreviewUrl);
        return {
          ...row,
          croppedFile,
          croppedPreviewUrl: previewUrl,
          cropping: false,
        };
      }));
    } catch (error) {
      if (isAbortError(error) || signal.aborted || !mountedRef.current) return;
      if (cropGenByProductRef.current.get(productId) !== cropGen) return;
      setDraftProducts(prev => prev.map(row => (
        row.id === productId && row.cropGen === cropGen
          ? { ...row, cropping: false, croppedFile: null }
          : row
      )));
    }
  }, [trackObjectUrl, revokeTrackedUrl]);

  const resolveInitialDayAndHall = useCallback((
    aiDay: string | null,
    aiHallId: string | null,
    aiHallName: string | null,
    match: TweetAiBoothMatch | null,
  ): { eventDay: string | null; hallId: string; hallName: string | null } => {
    const days = boothContext?.days ?? [];
    const halls = boothContext?.halls ?? [];

    let eventDay = aiDay ?? match?.eventDay ?? null;
    if (!eventDay && days.length === 1) {
      eventDay = days[0];
    }

    let hallId = aiHallId ?? match?.hallId ?? '';
    if (hallId && halls.length > 0 && !halls.some(h => h.id === hallId)) {
      hallId = '';
    }
    if (!hallId && aiHallName && halls.length > 0) {
      const targetName = aiHallName.trim().toLowerCase();
      const matchedHall = halls.find(h =>
        (eventDay === null || h.day === eventDay)
        && h.name.trim().toLowerCase() === targetName,
      ) ?? halls.find(h => h.name.trim().toLowerCase() === targetName);
      if (matchedHall) {
        hallId = matchedHall.id;
        if (!eventDay && matchedHall.day) eventDay = matchedHall.day;
      }
    }
    if (!hallId && halls.length > 0) {
      const dayHalls = eventDay !== null ? halls.filter(h => h.day === eventDay) : halls;
      if (dayHalls.length === 1) {
        hallId = dayHalls[0].id;
      }
    }
    const matchedHallObj = (eventDay !== null
      ? halls.find(h => h.id === hallId && h.day === eventDay)
      : undefined)
      ?? halls.find(h => h.id === hallId);
    if (matchedHallObj && !eventDay && matchedHallObj.day) {
      eventDay = matchedHallObj.day;
    }

    return {
      eventDay,
      hallId,
      hallName: matchedHallObj?.name ?? aiHallName ?? match?.hallName ?? null,
    };
  }, [boothContext]);

  const handleParse = async () => {
    if (disabled || parsing) return;
    if (!effectiveCapabilities) {
      setParseError('正在加载 AI 配置，请稍后再试。');
      return;
    }
    if (!effectiveCapabilities.enabled) {
      setParseError(mapDenyReasonMessage(effectiveCapabilities.denyReason));
      return;
    }
    const activeModel = effectiveCapabilities.models.find(m => m.id === selectedModelId)
      ?? effectiveCapabilities.models[0];
    if (!activeModel) {
      setParseError('当前没有可用的 AI 解析模型。');
      return;
    }

    const trimmedUrl = tweetUrlInput.trim();
    if (trimmedUrl && !detectedTweetUrl) {
      setParseError('请输入有效的公开链接（支持 X / Twitter 推文、Booth、Melonbooks、Pixiv、Circle.ms、网页或图片直连，不支持内网地址）。');
      return;
    }

    const trimmedManualText = manualText.trim();
    const trimmedPurchaseNote = mode === 'full' ? userPurchaseNote.trim() : '';
    const effectiveVision = Boolean(effectiveCapabilities.allowVision && activeModel.supportsVision);
    const useFallbackManualOnly = Boolean(
      scrapeFallbackActive
      && preservedTweetUrl
      && (!detectedTweetUrl || detectedTweetUrl.canonicalUrl === preservedTweetUrl),
    );

    const requestTweetUrl = useFallbackManualOnly ? undefined : detectedTweetUrl?.canonicalUrl;

    if (useFallbackManualOnly && !trimmedManualText && manualImages.length === 0) {
      setParseError('请先粘贴正文文字或上传／粘贴品书截图，再使用补充内容重新解析。');
      return;
    }
    if (!requestTweetUrl && !trimmedManualText && manualImages.length === 0) {
      setParseError('请输入推文或网页链接、粘贴文字内容，或上传至少一张品书截图。');
      return;
    }
    if (!requestTweetUrl && !trimmedManualText && manualImages.length > 0 && !effectiveVision) {
      setParseError(
        !effectiveCapabilities.allowVision
          ? '当前权限仅支持文字识别，请输入推文链接或粘贴文字内容。'
          : '当前所选模型仅支持文字识别，请切换支持识图的模型或粘贴文字内容。',
      );
      return;
    }

    activeParseAbortRef.current?.abort();
    const parseController = new AbortController();
    activeParseAbortRef.current = parseController;

    setParsing(true);
    setParseError(null);
    setApplyError(null);

    const sentManualFiles = effectiveVision ? manualImages.map(item => item.file) : [];

    try {
      const encodedManualImages = sentManualFiles.length > 0
        ? await Promise.all(sentManualFiles.map(file => fileToManualTweetImageInput(file, parseController.signal)))
        : undefined;

      const parseInput: TweetAiParseInput = {
        modelId: activeModel.id,
        includeVision: effectiveVision,
        ...(requestTweetUrl ? { tweetUrl: requestTweetUrl } : {}),
        ...(trimmedManualText ? { manualText: trimmedManualText } : {}),
        ...(encodedManualImages && encodedManualImages.length > 0 ? { manualImages: encodedManualImages } : {}),
        ...(trimmedPurchaseNote ? { userPurchaseNote: trimmedPurchaseNote } : {}),
      };

      const result = parseOverride
        ? await parseOverride(parseInput, parseController.signal)
        : await (async () => {
            if (!client || !scopeRef.current) {
              throw new TweetAiAutofillError('unavailable', 503, '未连接云端服务，暂不可使用 AI 解析。');
            }
            return parseTweetAiAutofill(client, scopeRef.current, parseInput, parseController.signal);
          })();

      if (parseController.signal.aborted) return;
      setLatestQuota(result.quota);

      if (result.status === 'scrape_unavailable') {
        setPreservedTweetUrl(result.tweetUrl);
        setScrapeFallbackActive(true);
        setScrapeFallbackMessage(
          resolveQuickBarScrapeFallbackMessage(result.scrapeError, result.tweetUrl),
        );
        setManualSectionOpen(true);
        setTweetUrlInput(result.tweetUrl);
        return;
      }

      // Parse succeeded! Clear old draft object URLs and construct aligned source images
      clearDraftResources();
      const retainedFallbackUrl = preservedTweetUrl;
      setScrapeFallbackActive(false);
      setScrapeFallbackMessage(null);
      setPreservedTweetUrl(null);

      if (confirmInModal) {
        const nextBoothInfoUrl = result.tweet?.url
          ?? retainedFallbackUrl
          ?? detectedTweetUrl?.canonicalUrl
          ?? '';
        setConfirmModalSeed({
          id: nextConfirmSeedIdRef.current++,
          result,
          manualFiles: sentManualFiles,
          fallbackBoothInfoUrl: nextBoothInfoUrl || null,
          hasPersonalPurchaseNote: Boolean(trimmedPurchaseNote),
        });
        setConfirmModalOpen(true);
        return;
      }

      const mergedSourceImages: SourceCatalogImage[] = [];
      for (let i = 0; i < sentManualFiles.length; i += 1) {
        const file = sentManualFiles[i];
        mergedSourceImages.push({
          index: i,
          file,
          previewUrl: trackObjectUrl(file),
          origin: 'manual',
          label: file.name ? `上传图 ${i + 1}` : `品书图 ${i + 1}`,
          removed: false,
        });
      }
      for (const fetched of result.fetchedImages) {
        try {
          const decodedFile = decodeFetchedTweetImageToFile(fetched, 'tweet-catalog');
          const fetchedLabelPrefix = result.scrapeSourceTier === 'generic_web'
            ? '网页图'
            : result.scrapeSourceTier === 'direct_image'
              ? '直连图'
              : '推文图';
          mergedSourceImages.push({
            index: fetched.index,
            file: decodedFile,
            previewUrl: trackObjectUrl(decodedFile),
            origin: 'fetched',
            label: `${fetchedLabelPrefix} ${fetched.index + 1}`,
            removed: false,
          });
        } catch {
          // Skip malformed image entry without failing the whole parse result.
        }
      }
      mergedSourceImages.sort((a, b) => a.index - b.index);

      const sourceByIndex = new Map<number, SourceCatalogImage>(
        mergedSourceImages.map(img => [img.index, img]),
      );

      const { eventDay, hallId, hallName } = resolveInitialDayAndHall(
        result.draft.eventDay,
        result.draft.hallId,
        result.draft.hallName,
        result.boothMatch,
      );
      const nextBoothCode = result.draft.boothCode ?? result.boothMatch?.boothCode ?? '';
      const nextBoothInfoUrl = result.tweet?.url
        ?? retainedFallbackUrl
        ?? detectedTweetUrl?.canonicalUrl
        ?? '';

      const cropController = new AbortController();
      activeCropAbortRef.current = cropController;

      const initialProducts: EditableProductRow[] = result.draft.products.map(product => {
        const id = nextProductIdRef.current++;
        const matchedSource = product.cropBox !== null
          ? sourceByIndex.get(product.cropBox.imageIndex) ?? null
          : null;
        const validCropBox = matchedSource ? product.cropBox : null;
        return {
          id,
          selected: product.selected,
          name: product.name,
          priceText: product.referenceUnitPriceMinor !== null ? String(product.referenceUnitPriceMinor) : '',
          quantityText: String(Math.max(1, product.quantity)),
          purchaseLimitText: product.purchaseLimitText ?? '',
          cropBox: validCropBox,
          originalAiCropBox: validCropBox,
          croppedFile: null,
          croppedPreviewUrl: null,
          cropping: Boolean(validCropBox && matchedSource),
          cropGen: 1,
        };
      });

      cropGenByProductRef.current = new Map(initialProducts.map(row => [row.id, row.cropGen]));
      setSourceImages(mergedSourceImages);
      setDraftEventDay(eventDay);
      setDraftHallId(hallId);
      setDraftHallName(hallName);
      setDraftBoothCode(nextBoothCode);
      setDraftCircleName(result.draft.circleName ?? '');
      setDraftBoothInfoUrl(nextBoothInfoUrl);
      setDraftBoothNotice(result.draft.boothNotice ?? '');
      setDraftProducts(initialProducts);
      setCatalogUploadPref(null);
      setParseMeta({
        cacheHit: result.cacheHit,
        scrapeSourceTier: result.scrapeSourceTier,
        modelId: result.modelId,
        includeVision: result.includeVision,
        hasPersonalPurchaseNote: Boolean(trimmedPurchaseNote),
        initialEventDay: eventDay,
        initialHallId: hallId || null,
        initialBoothCode: nextBoothCode.trim() || null,
        serverBoothMatch: result.boothMatch,
      });

      // Kick off automatic canvas cropping ONLY for products that have a non-null cropBox
      for (const row of initialProducts) {
        if (!row.cropBox) continue;
        const matchedSource = sourceByIndex.get(row.cropBox.imageIndex);
        if (!matchedSource) continue;
        void runCropForProduct(
          row.id,
          row.cropGen,
          matchedSource.file,
          row.cropBox,
          row.name,
          cropController.signal,
        );
      }
    } catch (error) {
      if (isAbortError(error) || parseController.signal.aborted) return;
      setParseError(formatErrorMessage(error, 'AI 解析失败，请稍后重试。'));
    } finally {
      if (activeParseAbortRef.current === parseController) {
        activeParseAbortRef.current = null;
        setParsing(false);
      }
    }
  };

  const handleCancelParse = () => {
    activeParseAbortRef.current?.abort();
    activeParseAbortRef.current = null;
    setParsing(false);
  };

  const handleTweetUrlChange = (nextValue: string) => {
    setTweetUrlInput(nextValue);
    setParseError(null);
    if (scrapeFallbackActive) {
      const nextDetected = detectPublicAutofillUrlInText(nextValue);
      if (!nextValue.trim() || (nextDetected && nextDetected.canonicalUrl !== preservedTweetUrl)) {
        setScrapeFallbackActive(false);
        setPreservedTweetUrl(null);
        setScrapeFallbackMessage(null);
      }
    }
  };

  const handleUrlInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleParse();
    }
  };

  // Filtered halls for selected day in confirmation card
  const availableDays = useMemo(() => {
    const list = boothContext?.days ? [...boothContext.days] : [];
    if (draftEventDay && !list.includes(draftEventDay)) {
      list.push(draftEventDay);
    }
    return list;
  }, [boothContext?.days, draftEventDay]);

  const availableHalls = useMemo(() => {
    const all = boothContext?.halls ?? [];
    if (all.length === 0) return [];
    if (draftEventDay === null) return all;
    const filtered = all.filter(h => h.day === draftEventDay);
    return filtered.length > 0 ? filtered : all;
  }, [boothContext?.halls, draftEventDay]);

  const handleDraftDayChange = (nextDayValue: string) => {
    const nextDay = nextDayValue === '__none__' ? null : nextDayValue;
    setDraftEventDay(nextDay);
    const allHalls = boothContext?.halls ?? [];
    if (allHalls.length === 0) return;
    const dayHalls = nextDay !== null ? allHalls.filter(h => h.day === nextDay) : allHalls;
    if (dayHalls.some(h => h.id === draftHallId)) return;
    const currentName = allHalls.find(h => h.id === draftHallId)?.name;
    const sameName = currentName ? dayHalls.find(h => h.name === currentName) : undefined;
    if (sameName) {
      setDraftHallId(sameName.id);
      setDraftHallName(sameName.name);
    } else if (dayHalls.length === 1) {
      setDraftHallId(dayHalls[0].id);
      setDraftHallName(dayHalls[0].name);
    } else {
      setDraftHallId('');
      setDraftHallName(null);
    }
  };

  const handleDraftHallChange = (nextHallId: string) => {
    setDraftHallId(nextHallId);
    const found = availableHalls.find(h => h.id === nextHallId)
      ?? boothContext?.halls?.find(h => h.id === nextHallId && (draftEventDay === null || h.day === draftEventDay))
      ?? boothContext?.halls?.find(h => h.id === nextHallId);
    setDraftHallName(found?.name ?? null);
    if (draftEventDay === null && found?.day) {
      setDraftEventDay(found.day);
    }
  };

  // Dynamic target booth lookup (updates instantaneously when user edits day/hall/boothCode!)
  const resolvedBoothState = useMemo(() => {
    if (boothContext?.lockLocation) {
      return {
        boothMatch: parseMeta?.serverBoothMatch ?? null,
        targetHasCatalogImages: Boolean(boothContext.lockedHasCatalogImages),
        existingBoothName: parseMeta?.serverBoothMatch?.existingBoothName ?? null,
        existingBoothInfoUrl: parseMeta?.serverBoothMatch?.existingBoothInfoUrl ?? null,
        matched: true,
      };
    }

    const trimmedCode = draftBoothCode.trim() || null;
    const resolvedHall = availableHalls.find(h => h.id === draftHallId)
      ?? boothContext?.halls?.find(h => h.id === draftHallId && (draftEventDay === null || h.day === draftEventDay))
      ?? boothContext?.halls?.find(h => h.id === draftHallId);
    const resolvedHallName = resolvedHall?.name ?? draftHallName ?? null;

    if (boothContext?.resolveBoothState) {
      const live = boothContext.resolveBoothState({
        eventDay: draftEventDay,
        hallId: draftHallId || null,
        boothCode: trimmedCode,
      });
      if (live) {
        const boothMatch: TweetAiBoothMatch = {
          matched: live.matched,
          boothId: live.boothId ?? null,
          joinedBoothId: live.joinedBoothId ?? null,
          hallId: draftHallId || null,
          hallName: resolvedHallName,
          eventDay: draftEventDay,
          boothCode: trimmedCode,
          existingBoothName: live.existingBoothName ?? null,
          existingBoothInfoUrl: live.existingBoothInfoUrl ?? null,
          hasCatalogImages: live.hasCatalogImages,
        };
        return {
          boothMatch,
          targetHasCatalogImages: live.hasCatalogImages,
          existingBoothName: live.existingBoothName ?? null,
          existingBoothInfoUrl: live.existingBoothInfoUrl ?? null,
          matched: live.matched,
        };
      }
    }

    const sameAsServer = Boolean(
      parseMeta
      && parseMeta.initialEventDay === draftEventDay
      && (parseMeta.initialHallId ?? '') === draftHallId
      && (parseMeta.initialBoothCode ?? '').toLowerCase() === (trimmedCode ?? '').toLowerCase(),
    );
    const serverMatch = sameAsServer ? parseMeta?.serverBoothMatch ?? null : null;
    return {
      boothMatch: serverMatch,
      targetHasCatalogImages: Boolean(serverMatch?.hasCatalogImages),
      existingBoothName: serverMatch?.existingBoothName ?? null,
      existingBoothInfoUrl: serverMatch?.existingBoothInfoUrl ?? null,
      matched: Boolean(serverMatch?.matched),
    };
  }, [boothContext, availableHalls, draftEventDay, draftHallId, draftHallName, draftBoothCode, parseMeta]);

  const activeCatalogImages = useMemo(
    () => sourceImages.filter(img => !img.removed),
    [sourceImages],
  );

  const effectiveAllowCatalogUpload = Boolean(
    (allowCatalogImageUpload ?? true) && (effectiveCapabilities?.allowCatalogImageUpload ?? true),
  );

  const catalogCheckboxState = useMemo(
    () => resolveCatalogUploadCheckboxState({
      sourceImageCount: activeCatalogImages.length,
      allowCatalogImageUpload: effectiveAllowCatalogUpload,
      targetHasCatalogImages: resolvedBoothState.targetHasCatalogImages,
      userPreference: catalogUploadPref,
    }),
    [
      activeCatalogImages.length,
      effectiveAllowCatalogUpload,
      resolvedBoothState.targetHasCatalogImages,
      catalogUploadPref,
    ],
  );

  const catalogDisabledHint = useMemo(() => {
    if (!catalogCheckboxState.disabled) return null;
    if (resolvedBoothState.targetHasCatalogImages) {
      return catalogCheckboxState.reason;
    }
    if (!effectiveAllowCatalogUpload && catalogUploadDisabledReason) {
      return catalogUploadDisabledReason;
    }
    return catalogCheckboxState.reason;
  }, [
    catalogCheckboxState,
    resolvedBoothState.targetHasCatalogImages,
    effectiveAllowCatalogUpload,
    catalogUploadDisabledReason,
  ]);

  const removeCatalogSourceImage = (index: number) => {
    setSourceImages(prev => prev.map(img => (img.index === index ? { ...img, removed: true } : img)));
  };

  const restoreAllCatalogSourceImages = () => {
    setSourceImages(prev => prev.map(img => ({ ...img, removed: false })));
  };

  const updateProductRow = (id: number, patch: Partial<EditableProductRow>) => {
    setDraftProducts(prev => prev.map(row => (row.id === id ? { ...row, ...patch } : row)));
    setApplyError(null);
  };

  const removeProductCrop = (id: number) => {
    const currentRow = draftProductsRef.current.find(row => row.id === id);
    const nextGen = (cropGenByProductRef.current.get(id) ?? currentRow?.cropGen ?? 0) + 1;
    cropGenByProductRef.current.set(id, nextGen);
    setDraftProducts(prev => prev.map(row => {
      if (row.id !== id) return row;
      revokeTrackedUrl(row.croppedPreviewUrl);
      return {
        ...row,
        cropBox: null,
        croppedFile: null,
        croppedPreviewUrl: null,
        cropping: false,
        cropGen: nextGen,
      };
    }));
  };

  const handleAddManualProductRow = () => {
    const id = nextProductIdRef.current++;
    cropGenByProductRef.current.set(id, 1);
    setDraftProducts(prev => [
      ...prev,
      {
        id,
        selected: true,
        name: '',
        priceText: '',
        quantityText: '1',
        purchaseLimitText: '',
        cropBox: null,
        originalAiCropBox: null,
        croppedFile: null,
        croppedPreviewUrl: null,
        cropping: false,
        cropGen: 1,
      },
    ]);
  };

  const handleToggleAllProducts = () => {
    const allSelected = draftProducts.length > 0 && draftProducts.every(p => p.selected);
    setDraftProducts(prev => prev.map(row => ({ ...row, selected: !allSelected })));
  };

  const cropModalProduct = useMemo(
    () => draftProducts.find(row => row.id === cropModalProductId) ?? null,
    [draftProducts, cropModalProductId],
  );

  const cropModalSourceImages = useMemo<TweetAiSourceImage[]>(
    () => (activeCatalogImages.length > 0 ? activeCatalogImages : sourceImages).map(img => ({
      index: img.index,
      file: img.file,
      previewUrl: img.previewUrl,
      label: img.label,
    })),
    [activeCatalogImages, sourceImages],
  );

  const handleCropModalConfirm = (nextBox: TweetAiCropBox | null) => {
    const targetId = cropModalProductId;
    setCropModalProductId(null);
    if (targetId === null) return;

    if (nextBox === null) {
      removeProductCrop(targetId);
      return;
    }

    const matchedSource = sourceImages.find(img => img.index === nextBox.imageIndex);
    if (!matchedSource) return;

    const currentRow = draftProductsRef.current.find(row => row.id === targetId);
    if (!currentRow) return;
    const nextGen = (cropGenByProductRef.current.get(targetId) ?? currentRow.cropGen) + 1;
    const nextName = currentRow.name;
    cropGenByProductRef.current.set(targetId, nextGen);

    setDraftProducts(prev => prev.map(row => {
      if (row.id !== targetId) return row;
      revokeTrackedUrl(row.croppedPreviewUrl);
      return {
        ...row,
        cropBox: nextBox,
        croppedFile: null,
        croppedPreviewUrl: null,
        cropping: true,
        cropGen: nextGen,
      };
    }));

    if (!activeCropAbortRef.current || activeCropAbortRef.current.signal.aborted) {
      activeCropAbortRef.current = new AbortController();
    }
    void runCropForProduct(
      targetId,
      nextGen,
      matchedSource.file,
      nextBox,
      nextName,
      activeCropAbortRef.current.signal,
    );
  };

  const selectedProductRows = useMemo(
    () => draftProducts.filter(row => row.selected),
    [draftProducts],
  );
  const croppingCount = useMemo(
    () => selectedProductRows.filter(row => row.cropping).length,
    [selectedProductRows],
  );

  const handleConfirmApply = async () => {
    if (!parseMeta || applying || disabled || croppingCount > 0) return;

    const confirmedProducts: TweetAiConfirmedProduct[] = [];
    if (mode !== 'booth_metadata_only') {
      for (let idx = 0; idx < selectedProductRows.length; idx += 1) {
        const row = selectedProductRows[idx]!;
        const trimmedName = row.name.trim();
        if (!trimmedName) {
          setApplyError(`请为第 ${idx + 1} 项已勾选商品填写商品名称，或取消勾选空白行。`);
          return;
        }
        const parsedQty = parseQuantityInputStrict(row.quantityText);
        if (!parsedQty.ok) {
          setApplyError(`第 ${idx + 1} 项商品「${trimmedName}」：${parsedQty.error}`);
          return;
        }
        let parsedPriceMinor: number | null = null;
        if (!hideReferencePrice) {
          const parsedPrice = parsePriceMinorInputStrict(row.priceText);
          if (!parsedPrice.ok) {
            setApplyError(`第 ${idx + 1} 项商品「${trimmedName}」：${parsedPrice.error}`);
            return;
          }
          parsedPriceMinor = parsedPrice.value;
        }
        confirmedProducts.push({
          name: trimmedName,
          referenceUnitPriceMinor: parsedPriceMinor,
          quantity: parsedQty.value,
          purchaseLimitText: row.purchaseLimitText.trim() || null,
          croppedImageFile: row.cropBox ? row.croppedFile : null,
          cropBox: row.cropBox,
        });
      }
    }

    const trimmedUrl = draftBoothInfoUrl.trim();
    const normalizedBoothUrl = trimmedUrl ? normalizeBoothInfoUrl(trimmedUrl) : null;
    if (trimmedUrl && !normalizedBoothUrl) {
      setApplyError('摊位信息链接格式无效，请修正或清空后再带入。');
      return;
    }

    const resolvedHall = availableHalls.find(h => h.id === draftHallId)
      ?? boothContext?.halls?.find(h => h.id === draftHallId && (draftEventDay === null || h.day === draftEventDay))
      ?? boothContext?.halls?.find(h => h.id === draftHallId);

    const uploadCatalog = catalogCheckboxState.checked && activeCatalogImages.length > 0;
    const payload: TweetAiApplyPayload = {
      eventDay: draftEventDay,
      hallId: draftHallId || null,
      hallName: resolvedHall?.name ?? draftHallName ?? null,
      boothCode: draftBoothCode.trim() || null,
      circleName: draftCircleName.trim() || null,
      boothInfoUrl: normalizedBoothUrl,
      boothNotice: hideBoothNotice ? null : (draftBoothNotice.trim() || null),
      products: confirmedProducts,
      catalogImageFiles: uploadCatalog ? activeCatalogImages.map(img => img.file) : [],
      uploadCatalogImages: uploadCatalog,
      boothMatch: resolvedBoothState.boothMatch,
      hasPersonalPurchaseNote: parseMeta.hasPersonalPurchaseNote,
    };

    setApplying(true);
    setApplyError(null);
    try {
      await onApply(payload);
      setExpandedState(false);
    } catch (error) {
      setApplyError(formatErrorMessage(error, '带入表单失败，请稍后重试。'));
    } finally {
      setApplying(false);
    }
  };

  // Hide panel completely if neither cloud client+scope nor any test override is available
  if (!canRunCloud && !hasOverrideCap && !hasParseOverride) {
    return null;
  }

  // If caller explicitly passed disabled capabilities override, hide cleanly
  if (capabilitiesOverride && !capabilitiesOverride.enabled) {
    return null;
  }

  const confirmModalElement = confirmInModal ? (
    <TweetAiConfirmModal
      open={confirmModalOpen && confirmModalSeed !== null}
      onOpenChange={next => setConfirmModalOpen(next)}
      seed={confirmModalSeed}
      boothContext={boothContext}
      mode={mode}
      allowCatalogImageUpload={effectiveAllowCatalogUpload}
      catalogUploadDisabledReason={catalogUploadDisabledReason}
      fillIfEmptyHint={fillIfEmptyHint}
      hideReferencePrice={hideReferencePrice}
      hideBoothNotice={hideBoothNotice}
      confirmLabel={confirmLabel}
      scene={scene}
      disabled={disabled}
      onDiscard={() => {
        setConfirmModalOpen(false);
        setConfirmModalSeed(null);
      }}
      onConfirm={async payload => {
        const outcome = await onApply(payload);
        if (outcome === false) {
          setConfirmModalOpen(false);
          return false;
        }
        setConfirmModalOpen(false);
        setConfirmModalSeed(null);
        setExpandedState(false);
        return true;
      }}
    />
  ) : null;

  const panelHidden = hideCollapsedBar && !expanded && !hideHeader;
  if (panelHidden && !confirmInModal) {
    return null;
  }

  const quotaText = formatQuotaText(activeQuota);
  const removedCatalogCount = sourceImages.length - activeCatalogImages.length;
  const resolvedConfirmLabel = confirmLabel
    ?? (mode === 'booth_metadata_only' ? '应用摊位信息到表单' : '带入表单');
  const confirmButtonText = croppingCount > 0
    ? `正在裁切单品图 (${croppingCount})…`
    : mode === 'full' && selectedProductRows.length > 0
      ? `${resolvedConfirmLabel}（${selectedProductRows.length} 项）`
      : resolvedConfirmLabel;

  const pasteHandlers = imageInputEvents(addManualImageFiles, disabled || parsing);

  const bodyVisible = expanded || hideHeader;

  const panelSection = panelHidden ? null : (
    <section
      ref={panelRef}
      className={`tweet-ai-panel${bodyVisible ? ' tweet-ai-panel--expanded' : ' tweet-ai-panel--collapsed'}${hideHeader ? ' tweet-ai-panel--frameless' : ''}`}
      aria-label="AI 推文与品书识别填单"
      data-ui-root=""
      data-ui-scene={scene}
      data-compact={compact ? '' : undefined}
      onPaste={pasteHandlers.onPaste}
    >
      {!hideHeader && (
      <div className="tweet-ai-panel-header">
        <button
          type="button"
          className="tweet-ai-panel-toggle"
          aria-expanded={expanded}
          disabled={disabled}
          onClick={() => setExpandedState(prev => !prev)}
        >
          <span className="tweet-ai-panel-icon" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <span className="tweet-ai-panel-heading-text">
            <span className="tweet-ai-panel-title-row">
              <strong>AI 推文与品书填单</strong>
              {quotaText && expanded && (
                <span className="tweet-ai-quota-pill ui-num">{quotaText}</span>
              )}
              {hasDraft && !expanded && (
                <span className="tweet-ai-ready-pill">已有识别草稿</span>
              )}
            </span>
            {!expanded && (
              <span className="tweet-ai-panel-subtitle">
                粘贴推文、Booth / Melonbooks / Pixiv / Circle.ms 网页或图片直连与截图，自动识别摊位与商品清单
              </span>
            )}
          </span>
          <span className="tweet-ai-panel-chevron" aria-hidden="true">
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>

        {expanded && onClose && (
          <button
            type="button"
            className="tweet-ai-icon-btn"
            aria-label="关闭 AI 填单面板"
            title="关闭"
            onClick={() => {
              setExpandedState(false);
              onClose();
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      )}

      {bodyVisible && (
        <div className="tweet-ai-panel-body">
          {loadingCapabilities && !effectiveCapabilities && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--info" role="status">
              <span className="tweet-ai-spinner" aria-hidden="true" />
              <span>正在检查 AI 解析可用模型与配额…</span>
            </div>
          )}

          {capabilitiesError && !effectiveCapabilities && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{capabilitiesError}</span>
              <button
                type="button"
                className="tweet-ai-inline-link"
                onClick={() => {
                  setCapabilitiesError(null);
                  setFetchedCapabilities(null);
                  setCapabilitiesRetryCount(count => count + 1);
                }}
              >
                重试
              </button>
            </div>
          )}

          {effectiveCapabilities && !effectiveCapabilities.enabled && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--warn" role="status">
              <Info size={15} aria-hidden="true" />
              <span>{mapDenyReasonMessage(effectiveCapabilities.denyReason)}</span>
            </div>
          )}

          {(!effectiveCapabilities || effectiveCapabilities.enabled) && (
            <>
              {/* Step 1: Input Area */}
              <div className="tweet-ai-input-card">
                <div className="tweet-ai-field">
                  <div className="tweet-ai-field-head">
                    <label htmlFor={urlInputId}>推文 / 品书网页 / 图片直连</label>
                    {detectedTweetUrl && (
                      <span className="tweet-ai-url-ok">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        <span>{detectedTweetUrl.kind === 'tweet' ? '已识别推文' : '已识别网页链接'}</span>
                      </span>
                    )}
                  </div>
                  <div className="tweet-ai-url-row">
                    <div className="tweet-ai-url-input-wrap">
                      <Link2 size={14} className="tweet-ai-url-icon" aria-hidden="true" />
                      <input
                        ref={urlInputRef}
                        id={urlInputId}
                        type="text"
                        className="tweet-ai-url-input"
                        value={tweetUrlInput}
                        disabled={disabled || parsing}
                        placeholder="粘贴 X 推文、Booth / Melonbooks / Pixiv / Circle.ms 网页或图片直连，或 Ctrl+V 粘贴品书图"
                        onChange={event => handleTweetUrlChange(event.currentTarget.value)}
                        onKeyDown={handleUrlInputKeyDown}
                      />
                      <div className="tweet-ai-url-inline-actions">
                        {tweetUrlInput && !parsing && (
                          <button
                            type="button"
                            className="tweet-ai-input-clear"
                            aria-label="清空推文链接"
                            onClick={() => handleTweetUrlChange('')}
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="tweet-ai-url-upload-btn"
                          aria-label="上传品书图片"
                          title="上传品书图片（最多 4 张）"
                          disabled={disabled || parsing || manualImages.length >= MAX_MANUAL_IMAGES}
                          onClick={() => manualFileInputRef.current?.click()}
                        >
                          <ImagePlus size={15} aria-hidden="true" />
                          {manualImages.length > 0 && (
                            <span className="tweet-ai-url-upload-count ui-num" aria-hidden="true">
                              {manualImages.length}
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="tweet-ai-manual-plus-btn"
                      data-open={manualSectionOpen ? '' : undefined}
                      aria-label={manualSectionOpen
                        ? '收起粘贴推文文字与品书截图'
                        : '粘贴推文文字 / 上传品书截图（最多 4 张）'}
                      title={manualSectionOpen
                        ? '收起手动推文文字与品书截图'
                        : '粘贴推文文字 / 上传品书截图（最多 4 张）'}
                      aria-expanded={manualSectionOpen}
                      disabled={disabled || parsing}
                      onClick={() => setManualSectionOpen(prev => !prev)}
                    >
                      <Plus size={16} aria-hidden="true" />
                      {!manualSectionOpen && (manualText.trim().length > 0 || manualImages.length > 0) && (
                        <span className="tweet-ai-manual-plus-dot" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {mode !== 'booth_metadata_only' && (
                  <div className="tweet-ai-field">
                    <div className="tweet-ai-field-head">
                      <label htmlFor={noteInputId}>购买附文（可选）</label>
                      <span className="tweet-ai-field-meta">自动勾选对应商品与数量，不写入共享缓存</span>
                    </div>
                    <input
                      id={noteInputId}
                      type="text"
                      value={userPurchaseNote}
                      maxLength={2000}
                      disabled={disabled || parsing}
                      placeholder="例：想买 800 日元钥匙扣 2 个、右下角新刊套装 1 份"
                      onChange={event => {
                        setUserPurchaseNote(event.currentTarget.value);
                        setParseError(null);
                      }}
                      onKeyDown={handleUrlInputKeyDown}
                    />
                  </div>
                )}

                {scrapeFallbackActive && scrapeFallbackMessage && (
                  <div className="tweet-ai-status-banner tweet-ai-status-banner--warn" role="status">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>{scrapeFallbackMessage}</span>
                  </div>
                )}

                <input
                  ref={manualFileInputRef}
                  type="file"
                  accept={MANUAL_IMAGE_ACCEPT}
                  multiple
                  hidden
                  onChange={event => {
                    addManualImageFiles(Array.from(event.currentTarget.files ?? []));
                    event.currentTarget.value = '';
                  }}
                />

                {!manualSectionOpen && manualImages.length > 0 && (
                  <div className="tweet-ai-url-image-preview">
                    <ul className="tweet-ai-image-strip">
                      {manualImages.map((item, idx) => (
                        <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || `品书图 ${idx + 1}`}>
                          <img src={item.previewUrl} alt={item.file.name || `上传图 ${idx + 1}`} />
                          <span className="tweet-ai-image-badge">图 {idx + 1}</span>
                          <button
                            type="button"
                            className="tweet-ai-image-remove"
                            aria-label={`移除上传图 ${idx + 1}`}
                            disabled={disabled || parsing}
                            onClick={() => removeManualImage(item.id)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    {manualImageWarning && (
                      <p className="tweet-ai-inline-hint">{manualImageWarning}</p>
                    )}
                  </div>
                )}

                {manualSectionOpen && (
                  <div
                    className="tweet-ai-manual-drawer"
                    onDragEnter={event => {
                      if (disabled || parsing) return;
                      if (!event.dataTransfer.types.includes('Files')) return;
                      event.preventDefault();
                      manualDragDepthRef.current += 1;
                      setManualDragOver(true);
                    }}
                    onDragOver={event => {
                      if (!event.dataTransfer.types.includes('Files')) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = disabled || parsing ? 'none' : 'copy';
                    }}
                    onDragLeave={event => {
                      if (!event.dataTransfer.types.includes('Files')) return;
                      manualDragDepthRef.current = Math.max(0, manualDragDepthRef.current - 1);
                      if (manualDragDepthRef.current === 0) {
                        setManualDragOver(false);
                      }
                    }}
                    onDrop={event => {
                      manualDragDepthRef.current = 0;
                      setManualDragOver(false);
                      const files = Array.from(event.dataTransfer.files);
                      if (!files.length) return;
                      event.preventDefault();
                      if (!disabled && !parsing) addManualImageFiles(files);
                    }}
                  >
                    <div className="tweet-ai-field">
                      <label htmlFor={manualTextId}>粘贴推文文字（锁推／无链接时可用）</label>
                      <div
                        className="tweet-ai-manual-text-input"
                        data-drag-over={manualDragOver ? '' : undefined}
                        onPaste={event => {
                          if (disabled || parsing) return;
                          const images = Array.from(event.clipboardData.files).filter(f => f.type.startsWith('image/'));
                          if (!images.length) return;
                          event.preventDefault();
                          event.stopPropagation();
                          addManualImageFiles(images);
                        }}
                      >
                        <textarea
                          id={manualTextId}
                          rows={compact ? 2 : 3}
                          value={manualText}
                          maxLength={8000}
                          disabled={disabled || parsing}
                          placeholder={`粘贴推文正文、日/展厅/摊位号与商品价格列表，或直接粘贴／拖入品书图（最多 ${MAX_MANUAL_IMAGES} 张）`}
                          onChange={event => {
                            setManualText(event.currentTarget.value);
                            setParseError(null);
                          }}
                        />
                        <button
                          type="button"
                          className="tweet-ai-manual-upload-btn"
                          disabled={disabled || parsing || manualImages.length >= MAX_MANUAL_IMAGES}
                          title={`上传品书图片（${manualImages.length}/${MAX_MANUAL_IMAGES}）`}
                          aria-label={`上传品书图片（${manualImages.length}/${MAX_MANUAL_IMAGES}）`}
                          onClick={() => manualFileInputRef.current?.click()}
                        >
                          <ImagePlus size={15} aria-hidden="true" />
                          {manualImages.length > 0 && (
                            <span className="tweet-ai-manual-upload-count ui-num" aria-hidden="true">{manualImages.length}</span>
                          )}
                        </button>
                      </div>
                    </div>

                    {(manualImages.length > 0 || manualImageWarning) && (
                      <div className="tweet-ai-manual-image-strip">
                        {manualImages.length > 0 && (
                          <ul className="tweet-ai-image-strip">
                            {manualImages.map((item, idx) => (
                              <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || `品书图 ${idx + 1}`}>
                                <img src={item.previewUrl} alt={item.file.name || `上传图 ${idx + 1}`} />
                                <span className="tweet-ai-image-badge">图 {idx + 1}</span>
                                <button
                                  type="button"
                                  className="tweet-ai-image-remove"
                                  aria-label={`移除上传图 ${idx + 1}`}
                                  disabled={disabled || parsing}
                                  onClick={() => removeManualImage(item.id)}
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {manualImageWarning && (
                          <p className="tweet-ai-inline-hint">{manualImageWarning}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="tweet-ai-action-row">
                  {effectiveCapabilities && (
                    <TweetAiModelChips
                      models={effectiveCapabilities.models}
                      selectedModelId={selectedModelId}
                      onSelectModel={setSelectedModelId}
                      allowVision={effectiveCapabilities.allowVision}
                      disabled={disabled || parsing}
                      scene={scene}
                      compact={compact}
                    />
                  )}

                  <div className="tweet-ai-action-buttons">
                    {parsing && (
                      <Button
                        variant="ghost"
                        size="sm"
                        scene={scene}
                        onClick={handleCancelParse}
                      >
                        取消
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      scene={scene}
                      loading={parsing}
                      disabled={disabled || loadingCapabilities || !effectiveCapabilities}
                      onClick={() => { void handleParse(); }}
                    >
                      {!parsing && ((parseMeta || confirmModalSeed) ? <RefreshCw size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />)}
                      <span>
                        {parsing
                          ? '正在识别…'
                          : scrapeFallbackActive
                            ? '用粘贴内容重新解析'
                            : (parseMeta || confirmModalSeed)
                              ? '重新识别'
                              : '开始识别'}
                      </span>
                    </Button>
                  </div>
                </div>

                {parseError && (
                  <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>{parseError}</span>
                  </div>
                )}
              </div>

              {confirmInModal && confirmModalSeed && (
                <div className="tweet-ai-draft-reopen-bar" role="status">
                  <span className="tweet-ai-draft-reopen-icon" aria-hidden="true">
                    <CheckCircle2 size={14} />
                  </span>
                  <span className="tweet-ai-draft-reopen-text">
                    已识别完成 · 草稿已保留，重新打开无需再次消耗额度
                  </span>
                  <div className="tweet-ai-draft-reopen-actions">
                    <Button
                      variant="tonal"
                      size="sm"
                      scene={scene}
                      disabled={disabled}
                      onClick={() => setConfirmModalOpen(true)}
                    >
                      查看识别草稿
                    </Button>
                    <button
                      type="button"
                      className="tweet-ai-inline-link tweet-ai-draft-reopen-clear"
                      disabled={disabled}
                      onClick={() => {
                        setConfirmModalOpen(false);
                        setConfirmModalSeed(null);
                      }}
                    >
                      清空草稿
                    </button>
                  </div>
                </div>
              )}

              {/* Step 2: Editable Confirmation Card */}
              {!confirmInModal && parseMeta && (
                <div className="tweet-ai-confirm-card">
                  <div className="tweet-ai-confirm-header">
                    <div className="tweet-ai-confirm-title-group">
                      <h3>识别结果确认（可先编辑再带入）</h3>
                      <div className="tweet-ai-confirm-badges">
                        <span className="tweet-ai-meta-badge">
                          {TWEET_AI_MODEL_LABELS[parseMeta.modelId]}
                        </span>
                        {parseMeta.cacheHit ? (
                          <span className="tweet-ai-meta-badge tweet-ai-meta-badge--ok">
                            命中品书缓存 · 0 额度
                          </span>
                        ) : (
                          <span className="tweet-ai-meta-badge">
                            {formatTweetAiScrapeSourceLabel(parseMeta.scrapeSourceTier)}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="tweet-ai-inline-link tweet-ai-clear-draft-btn"
                      disabled={applying}
                      onClick={clearDraftResources}
                    >
                      清空结果
                    </button>
                  </div>

                  {/* Booth & Circle Metadata Section */}
                  <div className="tweet-ai-confirm-section">
                    <div className="tweet-ai-section-head">
                      <h4>摊位与社团信息</h4>
                      {!boothContext?.lockLocation && draftBoothCode.trim() && (
                        <span
                          className={`tweet-ai-match-badge${resolvedBoothState.matched ? ' tweet-ai-match-badge--ok' : ''}`}
                        >
                          {resolvedBoothState.matched ? '已匹配现有摊位' : '将按当前定位带入'}
                        </span>
                      )}
                    </div>

                    {boothContext?.lockLocation ? (
                      <div className="tweet-ai-locked-location">
                        <Lock size={13} aria-hidden="true" />
                        <span>目标摊位：{boothContext.lockedLocationLabel || draftBoothCode || '当前编辑摊位'}</span>
                      </div>
                    ) : (
                      <div className="tweet-ai-location-grid">
                        {availableDays.length > 0 && (
                          <label className="tweet-ai-confirm-field">
                            <span>举办日</span>
                            <select
                              value={draftEventDay ?? '__none__'}
                              disabled={disabled || applying}
                              onChange={event => handleDraftDayChange(event.currentTarget.value)}
                            >
                              {!availableDays.includes(null) && draftEventDay === null && (
                                <option value="__none__">请选择日期</option>
                              )}
                              {availableDays.map((day, idx) => (
                                <option key={day ?? '__none__'} value={day ?? '__none__'}>
                                  {formatShortDay(day, idx)}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        {availableHalls.length > 0 && (
                          <label className="tweet-ai-confirm-field">
                            <span>展厅</span>
                            <select
                              value={draftHallId}
                              disabled={disabled || applying}
                              onChange={event => handleDraftHallChange(event.currentTarget.value)}
                            >
                              <option value="">选择展厅</option>
                              {availableHalls.map(hall => (
                                <option key={`${hall.day ?? '__none__'}:${hall.id}`} value={hall.id}>
                                  {hall.venueName ? `${hall.venueName} · ${hall.name}` : hall.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        <label className="tweet-ai-confirm-field">
                          <span>摊位号</span>
                          <input
                            type="text"
                            value={draftBoothCode}
                            maxLength={40}
                            disabled={disabled || applying}
                            placeholder="如 シ01ab"
                            onChange={event => setDraftBoothCode(event.currentTarget.value)}
                          />
                        </label>
                      </div>
                    )}

                    <div className="tweet-ai-meta-grid">
                      <label className="tweet-ai-confirm-field">
                        <span>社团名</span>
                        <input
                          type="text"
                          value={draftCircleName}
                          maxLength={200}
                          disabled={disabled || applying}
                          placeholder="识别到的社团名"
                          onChange={event => setDraftCircleName(event.currentTarget.value)}
                        />
                        {fillIfEmptyHint && resolvedBoothState.existingBoothName && (
                          <span className="tweet-ai-fill-hint">
                            该摊位已有社团名「{resolvedBoothState.existingBoothName}」，提交时保留原值不覆盖
                          </span>
                        )}
                      </label>

                      <label className="tweet-ai-confirm-field">
                        <span>摊位信息链接</span>
                        <input
                          type="text"
                          value={draftBoothInfoUrl}
                          maxLength={2048}
                          disabled={disabled || applying}
                          placeholder="https://x.com/... 或 Booth / 网页链接"
                          onChange={event => {
                            setDraftBoothInfoUrl(event.currentTarget.value);
                            setApplyError(null);
                          }}
                        />
                        {fillIfEmptyHint && resolvedBoothState.existingBoothInfoUrl && (
                          <span className="tweet-ai-fill-hint">
                            该摊位已有信息链接，提交时保留原值不覆盖
                          </span>
                        )}
                      </label>
                    </div>

                    {!hideBoothNotice && (
                      <label className="tweet-ai-confirm-field">
                        <span>全摊限购 / 注意事项</span>
                        <input
                          type="text"
                          value={draftBoothNotice}
                          maxLength={300}
                          disabled={disabled || applying}
                          placeholder="全摊限购规则或购买注意事项（将并入备注）"
                          onChange={event => setDraftBoothNotice(event.currentTarget.value)}
                        />
                      </label>
                    )}
                  </div>

                  {/* Catalog Source Images Section */}
                  {(sourceImages.length > 0 || resolvedBoothState.targetHasCatalogImages) && (
                    <div className="tweet-ai-confirm-section">
                      <div className="tweet-ai-section-head">
                        <h4>品书原图（确认时才上传）</h4>
                        <div className="tweet-ai-section-tools">
                          {removedCatalogCount > 0 && (
                            <button
                              type="button"
                              className="tweet-ai-inline-link"
                              disabled={disabled || applying}
                              onClick={restoreAllCatalogSourceImages}
                            >
                              恢复已剔除的 {removedCatalogCount} 张
                            </button>
                          )}
                          <label
                            className="tweet-ai-checkbox-line"
                            data-disabled={catalogCheckboxState.disabled ? '' : undefined}
                          >
                            <input
                              type="checkbox"
                              checked={catalogCheckboxState.checked}
                              disabled={disabled || applying || catalogCheckboxState.disabled}
                              onChange={event => setCatalogUploadPref(event.currentTarget.checked)}
                            />
                            <span>
                              将该图上传至品书图栏位
                              {!catalogCheckboxState.disabled && activeCatalogImages.length > 0
                                ? `（${activeCatalogImages.length} 张）`
                                : ''}
                            </span>
                          </label>
                        </div>
                      </div>

                      {activeCatalogImages.length > 0 && (
                        <ul className="tweet-ai-image-strip">
                          {activeCatalogImages.map(img => (
                            <li key={img.index} className="tweet-ai-image-tile" title={img.label || `品书图 ${img.index + 1}`}>
                              <img src={img.previewUrl} alt={img.label || `品书图 ${img.index + 1}`} />
                              <span className="tweet-ai-image-badge">{img.label || `图 ${img.index + 1}`}</span>
                              <button
                                type="button"
                                className="tweet-ai-image-remove"
                                aria-label={`剔除品书原图 ${img.label || img.index + 1}`}
                                title="剔除此图（不上传至品书图栏位）"
                                disabled={disabled || applying}
                                onClick={() => removeCatalogSourceImage(img.index)}
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}

                      {catalogDisabledHint ? (
                        <p className="tweet-ai-catalog-reason" role="status">
                          <Info size={13} aria-hidden="true" />
                          <span>{catalogDisabledHint}</span>
                        </p>
                      ) : fillIfEmptyHint ? (
                        <p className="tweet-ai-fill-hint">
                          仅当目标摊位尚无品书图时补录，已有品书图时自动跳过
                        </p>
                      ) : null}
                    </div>
                  )}

                  {/* Products List Section */}
                  {mode !== 'booth_metadata_only' && (
                    <div className="tweet-ai-confirm-section">
                      <div className="tweet-ai-section-head">
                        <div className="tweet-ai-section-title-group">
                          <h4>识别商品清单</h4>
                          <span className="tweet-ai-count-pill ui-num">
                            已选 {selectedProductRows.length}/{draftProducts.length}
                          </span>
                        </div>
                        <div className="tweet-ai-section-tools">
                          {draftProducts.length > 0 && (
                            <button
                              type="button"
                              className="tweet-ai-inline-link"
                              disabled={disabled || applying}
                              onClick={handleToggleAllProducts}
                            >
                              {draftProducts.every(p => p.selected) ? '全不选' : '全选'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="tweet-ai-inline-link"
                            disabled={disabled || applying}
                            onClick={handleAddManualProductRow}
                          >
                            <Plus size={13} aria-hidden="true" />
                            <span>加一行</span>
                          </button>
                        </div>
                      </div>

                      <p className="tweet-ai-limit-notice">
                        <Info size={13} aria-hidden="true" />
                        <span>限购文字将自动并入备注，不会误填至单价上限；纯文字商品保持无图，不塞入整张品书图。</span>
                      </p>

                      {draftProducts.length === 0 ? (
                        <div className="tweet-ai-products-empty">
                          未识别到具体商品，可点击「加一行」手动补充，或直接仅带入摊位信息。
                        </div>
                      ) : (
                        <ul className="tweet-ai-product-list">
                          {draftProducts.map((row, idx) => (
                            <li
                              key={row.id}
                              className="tweet-ai-product-card"
                              data-selected={row.selected ? '' : undefined}
                            >
                              <div className="tweet-ai-product-lead">
                                <label className="tweet-ai-product-check" aria-label={`勾选商品 ${row.name || idx + 1}`}>
                                  <input
                                    type="checkbox"
                                    checked={row.selected}
                                    disabled={disabled || applying}
                                    onChange={event => updateProductRow(row.id, { selected: event.currentTarget.checked })}
                                  />
                                </label>

                                <div className="tweet-ai-product-thumb-slot">
                                  {row.cropping ? (
                                    <div className="tweet-ai-product-thumb tweet-ai-product-thumb--loading" aria-label="正在裁切单品缩略图">
                                      <span className="tweet-ai-spinner" aria-hidden="true" />
                                    </div>
                                  ) : row.croppedPreviewUrl ? (
                                    <div className="tweet-ai-product-thumb-wrap">
                                      <button
                                        type="button"
                                        className="tweet-ai-product-thumb"
                                        title="点击微调单品裁切框"
                                        aria-label={`微调「${row.name || `商品 ${idx + 1}`}」的单品裁切区域`}
                                        disabled={disabled || applying || cropModalSourceImages.length === 0}
                                        onClick={() => setCropModalProductId(row.id)}
                                      >
                                        <img src={row.croppedPreviewUrl} alt={row.name || `单品 ${idx + 1}`} />
                                        <span className="tweet-ai-product-thumb-edit">
                                          <Crop size={11} aria-hidden="true" />
                                          <span>微调</span>
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="tweet-ai-product-thumb-remove"
                                        aria-label={`移除「${row.name || `商品 ${idx + 1}`}」的单品裁切图`}
                                        title="移除单品裁切图"
                                        disabled={disabled || applying}
                                        onClick={() => removeProductCrop(row.id)}
                                      >
                                        <X size={11} aria-hidden="true" />
                                      </button>
                                    </div>
                                  ) : cropModalSourceImages.length > 0 ? (
                                    <button
                                      type="button"
                                      className="tweet-ai-product-thumb tweet-ai-product-thumb--empty"
                                      title="纯文字商品 · 点击从品书图手动框选裁切"
                                      aria-label={`为「${row.name || `商品 ${idx + 1}`}」手动框选单品图`}
                                      disabled={disabled || applying}
                                      onClick={() => setCropModalProductId(row.id)}
                                    >
                                      <Crop size={14} aria-hidden="true" />
                                      <span>框选</span>
                                    </button>
                                  ) : (
                                    <div
                                      className="tweet-ai-product-thumb tweet-ai-product-thumb--none"
                                      title="纯文字商品（无单品配图）"
                                    >
                                      <span>无图</span>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="tweet-ai-product-fields">
                                <div className="tweet-ai-product-name-row">
                                  <input
                                    type="text"
                                    className="tweet-ai-product-name-input"
                                    value={row.name}
                                    maxLength={200}
                                    disabled={disabled || applying}
                                    placeholder="商品名称"
                                    aria-label={`第 ${idx + 1} 项商品名称`}
                                    onChange={event => updateProductRow(row.id, { name: event.currentTarget.value })}
                                  />
                                  <button
                                    type="button"
                                    className="tweet-ai-row-delete"
                                    aria-label={`删除第 ${idx + 1} 项商品`}
                                    title="移除此行"
                                    disabled={disabled || applying}
                                    onClick={() => {
                                      revokeTrackedUrl(row.croppedPreviewUrl);
                                      setDraftProducts(prev => prev.filter(item => item.id !== row.id));
                                    }}
                                  >
                                    <Trash2 size={13} aria-hidden="true" />
                                  </button>
                                </div>

                                <div
                                  className={`tweet-ai-product-metrics${hideReferencePrice ? ' tweet-ai-product-metrics--no-price' : ''}`}
                                >
                                  {!hideReferencePrice && (
                                    <label className="tweet-ai-mini-field">
                                      <span>参考单价</span>
                                      <input
                                        type="number"
                                        inputMode="numeric"
                                        min={0}
                                        step={1}
                                        value={row.priceText}
                                        disabled={disabled || applying}
                                        placeholder="可空"
                                        className="ui-num"
                                        onChange={event => updateProductRow(row.id, { priceText: event.currentTarget.value })}
                                      />
                                    </label>
                                  )}

                                  <label className="tweet-ai-mini-field">
                                    <span>数量</span>
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      min={1}
                                      max={1000000}
                                      step={1}
                                      value={row.quantityText}
                                      disabled={disabled || applying}
                                      className="ui-num"
                                      onChange={event => updateProductRow(row.id, { quantityText: event.currentTarget.value })}
                                    />
                                  </label>

                                  <label className="tweet-ai-mini-field tweet-ai-mini-field--limit">
                                    <span>限购备注</span>
                                    <input
                                      type="text"
                                      value={row.purchaseLimitText}
                                      maxLength={120}
                                      disabled={disabled || applying}
                                      placeholder="将并入备注，非单价上限"
                                      onChange={event => updateProductRow(row.id, { purchaseLimitText: event.currentTarget.value })}
                                    />
                                  </label>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {applyError && (
                    <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>{applyError}</span>
                    </div>
                  )}

                  <div className="tweet-ai-confirm-footer">
                    {mode !== 'booth_metadata_only' && (
                      <span className="tweet-ai-confirm-footer-summary ui-num" aria-live="polite">
                        已选 {selectedProductRows.length}/{draftProducts.length} 项
                        {catalogCheckboxState.checked && activeCatalogImages.length > 0
                          ? ` · 含品书原图 ${activeCatalogImages.length} 张`
                          : ''}
                      </span>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      scene={scene}
                      disabled={applying}
                      onClick={clearDraftResources}
                    >
                      放弃草稿
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      scene={scene}
                      loading={applying || croppingCount > 0}
                      disabled={disabled || applying || croppingCount > 0}
                      onClick={() => { void handleConfirmApply(); }}
                    >
                      {!applying && croppingCount === 0 && <Check size={14} aria-hidden="true" />}
                      <span>{confirmButtonText}</span>
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <TweetAiCropModal
        open={cropModalProduct !== null}
        productName={cropModalProduct?.name ?? ''}
        sourceImages={cropModalSourceImages}
        initialCropBox={cropModalProduct?.cropBox ?? null}
        originalAiCropBox={cropModalProduct?.originalAiCropBox ?? null}
        scene={scene}
        onConfirm={handleCropModalConfirm}
        onClose={() => setCropModalProductId(null)}
      />
    </section>
  );

  if (!confirmInModal) {
    return panelSection;
  }

  return (
    <>
      {panelSection}
      {confirmModalElement}
    </>
  );
}

export default TweetAiAutofillPanel;
