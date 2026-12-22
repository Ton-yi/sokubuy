import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import {
  fetchTweetAiCapabilities, readPreferredTweetAiModel, rememberTweetAiModel, resolveTweetAiModel, subscribeTweetAiModel,
  type TweetAiAuthScope, type TweetAiCapabilities,
  type TweetAiQuotaSummary,
} from '../../lib/tweet-ai-autofill.ts';
import { detectPublicAutofillUrlInText } from '../../lib/tweet-ai-cropper.ts';
import type { TweetAiConfirmSeed } from '../../lib/task-ai-quick-bar.ts';
import {
  type LocalManualImage, type SourceCatalogImage, type EditableProductRow, type ParseSuccessMeta,
  MAX_MANUAL_IMAGES, FALLBACK_OVERRIDE_CAPABILITIES, isAbortError, formatErrorMessage,
  type PanelOptions,
} from './autofill-model.ts';

export function useTweetAiSession(options: PanelOptions) {
  const { t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const {
    client, scope, capabilitiesOverride, parseOverride, initialTweetUrl, autoOpenKey, disabled,
    defaultExpanded, expandedProp, onExpandedChange, onDraftStateChange, hideHeader, handoffSeed,
    onDirtyChange,
  } = options;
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

  const preferredModel = useSyncExternalStore(subscribeTweetAiModel, readPreferredTweetAiModel, () => null);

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
  const [includeBoothNotice, setIncludeBoothNotice] = useState(false);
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
        setCapabilitiesError(formatErrorMessage(error, tRef.current('aiConfigLoadFailed')));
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

  const selectedModelId = resolveTweetAiModel(effectiveCapabilities?.models ?? [], preferredModel)?.id ?? null;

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
        setManualImageWarning(t('aiMaxManualImagesNotice', { max: MAX_MANUAL_IMAGES }));
        return prev;
      }
      const accepted = valid.slice(0, remaining);
      setManualImageWarning(valid.length > remaining ? t('aiMaxManualImagesReached', { max: MAX_MANUAL_IMAGES }) : null);
      const created: LocalManualImage[] = accepted.map(file => ({
        id: nextImageIdRef.current++,
        file,
        previewUrl: trackObjectUrl(file),
      }));
      return [...prev, ...created];
    });
  }, [trackObjectUrl, t]);

  const removeManualImage = useCallback((id: number) => {
    setManualImageWarning(null);
    setManualImages(prev => {
      const target = prev.find(item => item.id === id);
      if (target) revokeTrackedUrl(target.previewUrl);
      return prev.filter(item => item.id !== id);
    });
  }, [revokeTrackedUrl]);

  return {
    controls: {
      urlInputId, noteInputId, manualTextId, panelRef, urlInputRef, manualFileInputRef, scopeRef,
      canRunCloud, hasOverrideCap, hasParseOverride, expanded, setExpandedState, hasDraft,
    },
    resources: {
      nextProductIdRef, nextConfirmSeedIdRef, activeParseAbortRef, activeCropAbortRef, trackObjectUrl,
      revokeTrackedUrl, mountedRef, cropGenByProductRef, draftProductsRef, clearDraftResources,
    },
    capabilities: {
      setFetchedCapabilities, loadingCapabilities, capabilitiesError, setCapabilitiesError,
      setCapabilitiesRetryCount, setLatestQuota, selectedModelId, setSelectedModelId: rememberTweetAiModel, activeQuota,
      effectiveCapabilities,
    },
    input: {
      tweetUrlInput, setTweetUrlInput, userPurchaseNote, setUserPurchaseNote, manualSectionOpen,
      setManualSectionOpen, manualText, setManualText, manualImages, manualImageWarning, manualDragOver,
      setManualDragOver, manualDragDepthRef, scrapeFallbackActive, setScrapeFallbackActive,
      preservedTweetUrl, setPreservedTweetUrl, scrapeFallbackMessage, setScrapeFallbackMessage, parsing,
      setParsing, parseError, setParseError, addManualImageFiles, removeManualImage, detectedTweetUrl,
    },
    draft: {
      parseMeta, setParseMeta, sourceImages, setSourceImages, draftEventDay, setDraftEventDay, draftHallId,
      setDraftHallId, draftHallName, setDraftHallName, draftBoothCode, setDraftBoothCode, draftCircleName,
      setDraftCircleName, draftBoothInfoUrl, setDraftBoothInfoUrl, draftBoothNotice, setDraftBoothNotice, includeBoothNotice, setIncludeBoothNotice,
      draftProducts, setDraftProducts, catalogUploadPref, setCatalogUploadPref, cropModalProductId,
      setCropModalProductId, applyError, setApplyError, applying, setApplying, confirmModalSeed,
      setConfirmModalSeed, confirmModalOpen, setConfirmModalOpen,
    },
  };
}

export type TweetAiSession = ReturnType<typeof useTweetAiSession>;
