import { TweetAiCatalogImages } from './tweet-ai/TweetAiCatalogImages.tsx';
import { CrossDayBoothSyncControls } from './CrossDayBoothSyncControls.tsx';
import { useAiCrossDayBooth } from './tweet-ai/useAiCrossDayBooth.ts';
import {
  TweetAiDualConfirmView,
  type TweetAiDualProductActions,
} from './tweet-ai/TweetAiDualConfirmView.tsx';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { Sparkles } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import { normalizeBoothInfoUrl } from '../lib/booth-info-url.ts';
import {
  TWEET_AI_MODEL_LABELS,
  decodeFetchedTweetImageToFile,
  formatTweetAiScrapeSourceLabel,
  type TweetAiBoothMatch,
  type TweetAiCropBox,
} from '../lib/tweet-ai-autofill.ts';
import {
  cropImageFileByBox,
  resolveCatalogUploadCheckboxState,
} from '../lib/tweet-ai-cropper.ts';
import type { TweetAiConfirmSeed } from '../lib/task-ai-quick-bar.ts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/index.ts';
import {
  formatErrorMessage,
  isAbortError,
  parsePriceMinorInputStrict,
  parseQuantityInputStrict,
  resolveConfirmedBoothNotice,
  initialAiDraftLocation,
  refreshAiBoothMatch,
} from './tweet-ai/autofill-model.ts';
import type {
  EditableProductRow,
  ParseSuccessMeta,
  SourceCatalogImage,
  TweetAiApplyPayload,
  TweetAiBoothContext,
  TweetAiConfirmedProduct,
} from './tweet-ai/autofill-model.ts';
import { TweetAiCropModal, type TweetAiSourceImage } from './TweetAiCropModal.tsx';
import './tweet-ai-autofill.css';

export type { TweetAiConfirmSeed } from '../lib/task-ai-quick-bar.ts';

export type TweetAiConfirmModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  seed: TweetAiConfirmSeed | null;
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
  disabled?: boolean;
  onConfirm: (payload: TweetAiApplyPayload) => void | boolean | Promise<void | boolean>;
  onDiscard: () => void;
};

export function TweetAiConfirmModal({
  open,
  onOpenChange,
  seed,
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
  disabled = false,
  onConfirm,
  onDiscard,
}: TweetAiConfirmModalProps): ReactElement {
  const { locale, t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const lastSeedIdRef = useRef<number | null>(null);
  const nextProductIdRef = useRef(1);
  const mountedRef = useRef(true);
  const trackedUrlsRef = useRef<Set<string>>(new Set());
  const activeCropAbortRef = useRef<AbortController | null>(null);
  const cropGenByProductRef = useRef<Map<number, number>>(new Map());
  const boothContextRef = useRef(boothContext);
  boothContextRef.current = boothContext;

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

  const draftProductsRef = useRef<EditableProductRow[]>(draftProducts);
  draftProductsRef.current = draftProducts;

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeCropAbortRef.current?.abort();
      cropGenByProductRef.current.clear();
      revokeAllTrackedUrls();
    };
  }, [revokeAllTrackedUrls]);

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

  // Seed lifecycle: initialize only when seed.id changes, reset when seed is null
  useEffect(() => {
    if (!seed) {
      activeCropAbortRef.current?.abort();
      activeCropAbortRef.current = null;
      cropGenByProductRef.current.clear();
      revokeAllTrackedUrls();
      setSourceImages([]);
      setDraftEventDay(null);
      setDraftHallId('');
      setDraftHallName(null);
      setDraftBoothCode('');
      setDraftCircleName('');
      setDraftBoothInfoUrl('');
      setDraftBoothNotice('');
      setDraftProducts([]);
      setCatalogUploadPref(null);
      setApplyError(null);
      setApplying(false);
      setCropModalProductId(null);
      setParseMeta(null);
      lastSeedIdRef.current = null;
      return;
    }
    if (seed.id === lastSeedIdRef.current) return;

    activeCropAbortRef.current?.abort();
    cropGenByProductRef.current.clear();
    revokeAllTrackedUrls();

    const { result, manualFiles, fallbackBoothInfoUrl, hasPersonalPurchaseNote } = seed;

    const mergedSourceImages: SourceCatalogImage[] = [];
    for (let i = 0; i < manualFiles.length; i += 1) {
      const file = manualFiles[i];
      mergedSourceImages.push({
        index: i,
        file,
        previewUrl: trackObjectUrl(file),
        origin: 'manual',
        label: file.name ? tRef.current('aiUploadedImageIndexed', { index: i + 1 }) : tRef.current('aiCatalogImageIndexed', { index: i + 1 }),
        removed: false,
      });
    }
    for (const fetched of result.fetchedImages) {
      try {
        const decodedFile = decodeFetchedTweetImageToFile(fetched, 'tweet-catalog');
        const fetchedLabelPrefix = result.scrapeSourceTier === 'generic_web'
          ? tRef.current('aiSourceWebImage')
          : result.scrapeSourceTier === 'direct_image'
            ? tRef.current('aiSourceDirectImage')
            : tRef.current('aiSourceTweetImage');
        mergedSourceImages.push({
          index: fetched.index,
          file: decodedFile,
          previewUrl: trackObjectUrl(decodedFile),
          origin: 'fetched',
          label: `${fetchedLabelPrefix} ${fetched.index + 1}`,
          removed: false,
        });
      } catch {
        // Skip malformed image entry without failing the whole seed.
      }
    }
    mergedSourceImages.sort((a, b) => a.index - b.index);

    const sourceByIndex = new Map<number, SourceCatalogImage>(
      mergedSourceImages.map(img => [img.index, img]),
    );

    const { eventDay, hallId, hallName, nextBoothCode, serverBoothMatch } = initialAiDraftLocation(boothContextRef.current, result);
    void boothContextRef.current?.ensureDayLoaded?.(eventDay);
    const nextBoothInfoUrl = result.tweet?.url ?? fallbackBoothInfoUrl ?? '';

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
    setIncludeBoothNotice(aiBoothNoteEnabled);
    setDraftProducts(initialProducts);
    setCatalogUploadPref(null);
    setApplyError(null);
    setApplying(false);
    setCropModalProductId(null);
    setParseMeta({
      cacheHit: result.cacheHit,
      scrapeSourceTier: result.scrapeSourceTier,
      modelId: result.modelId,
      includeVision: result.includeVision,
      hasPersonalPurchaseNote,
      initialEventDay: eventDay,
      initialHallId: hallId || null,
      initialBoothCode: nextBoothCode.trim() || null,
      serverBoothMatch,
    });
    lastSeedIdRef.current = seed.id;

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
  }, [
    seed,
    aiBoothNoteEnabled,
    trackObjectUrl,
    revokeAllTrackedUrls,
    runCropForProduct,
  ]);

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
    return all.filter(h => h.day === draftEventDay);
  }, [boothContext?.halls, draftEventDay]);

  const handleDraftDayChange = (nextDayValue: string) => {
    const nextDay = nextDayValue === '__none__' ? null : nextDayValue;
    setDraftEventDay(nextDay);
    void boothContext?.ensureDayLoaded?.(nextDay);
    setApplyError(null);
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
    setApplyError(null);
    const found = availableHalls.find(h => h.id === nextHallId);
    setDraftHallName(found?.name ?? null);
    if (draftEventDay === null && found?.day) {
      setDraftEventDay(found.day);
      void boothContext?.ensureDayLoaded?.(found.day);
    }
  };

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
    const resolvedHall = availableHalls.find(h => h.id === draftHallId);
    const effectiveHallId = resolvedHall ? resolvedHall.id : (boothContext?.halls?.length ? null : (draftHallId || null));
    const resolvedHallName = resolvedHall?.name ?? (effectiveHallId ? draftHallName : null);

    if (boothContext?.resolveBoothState) {
      const live = boothContext.resolveBoothState({
        eventDay: draftEventDay,
        hallId: effectiveHallId,
        boothCode: trimmedCode,
      });
      if (live) {
        const boothMatch: TweetAiBoothMatch = {
          matched: live.matched,
          boothId: live.boothId ?? null,
          joinedBoothId: live.joinedBoothId ?? null,
          hallId: effectiveHallId,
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

  const crossDay = useAiCrossDayBooth(boothContext?.crossDay, open ? parseMeta : null, resolvedBoothState.boothMatch,
    draftEventDay, draftHallId, { setDraftCircleName, setDraftBoothInfoUrl, setDraftBoothNotice, setIncludeBoothNotice, setCatalogUploadPref });
  const syncBoothToEventDays = crossDay.controls.selected;
  const activeCatalogImages = useMemo(
    () => sourceImages.filter(img => !img.removed),
    [sourceImages],
  );

  const effectiveAllowCatalogUpload = Boolean(allowCatalogImageUpload ?? true);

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
    if (resolvedBoothState.targetHasCatalogImages) return catalogCheckboxState.reason;
    if (!effectiveAllowCatalogUpload && catalogUploadDisabledReason) return catalogUploadDisabledReason;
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

  const handleConfirm = async () => {
    if (!parseMeta || applying || disabled || croppingCount > 0) return;

    const confirmedProducts: TweetAiConfirmedProduct[] = [];
    if (mode !== 'booth_metadata_only') {
      for (let idx = 0; idx < selectedProductRows.length; idx += 1) {
        const row = selectedProductRows[idx]!;
        const trimmedName = row.name.trim();
        if (!trimmedName && !requireTaskProducts && selectedProductRows.length === 1) continue;
        if (!trimmedName) {
          setApplyError(t('aiCheckedRowNameRequired', { index: idx + 1 }));
          return;
        }
        const parsedQty = parseQuantityInputStrict(row.quantityText, locale);
        if (!parsedQty.ok) {
          setApplyError(t('aiProductRowFieldError', { index: idx + 1, name: trimmedName, error: parsedQty.error }));
          return;
        }
        let parsedPriceMinor: number | null = null;
        if (!hideReferencePrice) {
          const parsedPrice = parsePriceMinorInputStrict(row.priceText, locale);
          if (!parsedPrice.ok) {
            setApplyError(t('aiProductRowFieldError', { index: idx + 1, name: trimmedName, error: parsedPrice.error }));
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
      setApplyError(t('aiInvalidBoothUrl'));
      return;
    }

    const resolvedHall = availableHalls.find(h => h.id === draftHallId);
    if (!boothContext?.lockLocation && draftHallId && (boothContext?.halls?.length ?? 0) > 0 && !resolvedHall) {
      setApplyError(t('aiHallDayMismatch'));
      return;
    }

    const effectiveHallId = resolvedHall ? resolvedHall.id : (boothContext?.halls?.length ? null : (draftHallId || null));
    const effectiveHallName = resolvedHall?.name ?? (effectiveHallId ? draftHallName : null);

    const uploadCatalog = catalogCheckboxState.checked && activeCatalogImages.length > 0;
    const payload: TweetAiApplyPayload = {
      ...(syncBoothToEventDays.length ? { syncBoothToEventDays } : {}),
      ...(crossDay.source ? { crossDaySource: crossDay.source } : {}),
      eventDay: draftEventDay,
      hallId: effectiveHallId,
      hallName: effectiveHallName,
      boothCode: draftBoothCode.trim() || null,
      circleName: draftCircleName.trim() || null,
      boothInfoUrl: normalizedBoothUrl,
      boothNotice: resolveConfirmedBoothNotice(draftBoothNotice, !hideBoothNotice && includeBoothNotice),
      products: confirmedProducts,
      catalogImageFiles: uploadCatalog ? activeCatalogImages.map(img => img.file) : [],
      uploadCatalogImages: uploadCatalog,
      boothMatch: resolvedBoothState.boothMatch,
      hasPersonalPurchaseNote: parseMeta.hasPersonalPurchaseNote,
    };

    setApplying(true);
    setApplyError(null);
    try {
      const hydrated = await boothContext?.ensureDayLoaded?.(draftEventDay);
      if (!mountedRef.current) return;
      const outcome = await onConfirm(refreshAiBoothMatch(boothContextRef.current, payload, hydrated));
      if (outcome === false) {
        onOpenChange(false);
      }
    } catch (error) {
      setApplyError(formatErrorMessage(error, t('aiApplyFormFailed')));
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  };

  const productActions: TweetAiDualProductActions = {
    onPatch: updateProductRow,
    onOpenCropModal: setCropModalProductId,
    onRemoveCrop: removeProductCrop,
    onDelete: row => {
      cropGenByProductRef.current.delete(row.id);
      revokeTrackedUrl(row.croppedPreviewUrl);
      setDraftProducts(prev => prev.filter(item => item.id !== row.id));
    },
    onAdd: handleAddManualProductRow,
    onToggleAll: handleToggleAllProducts,
  };

  return (
    <Dialog
      open={Boolean(open && seed)}
      onOpenChange={nextOpen => {
        if (!nextOpen && cropModalProduct !== null) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        size="xl"
        scene={scene}
        closeLabel={t('aiCloseConfirmAria')}
        className={`tweet-ai-confirm-dialog${mode === 'booth_metadata_only' ? ' tweet-ai-confirm-dialog--booth-only' : ''}`}
      >
        <DialogHeader className="tweet-ai-confirm-dialog-header">
          <div className="tweet-ai-confirm-dialog-title-row">
            <DialogTitle className="tweet-ai-confirm-dialog-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>{t('aiConfirmHeading')}</span>
            </DialogTitle>
            {parseMeta && (
              <div className="tweet-ai-confirm-badges">
                <span className="tweet-ai-meta-badge">
                  {TWEET_AI_MODEL_LABELS[parseMeta.modelId]}
                </span>
                {parseMeta.cacheHit ? (
                  <span className="tweet-ai-meta-badge tweet-ai-meta-badge--ok">
                    {t('aiCacheHitBadge')}
                  </span>
                ) : (
                  <span className="tweet-ai-meta-badge">
                    {formatTweetAiScrapeSourceLabel(parseMeta.scrapeSourceTier)}
                  </span>
                )}
              </div>
            )}
          </div>
          <DialogDescription className="tweet-ai-confirm-dialog-desc">
            {t('aiConfirmSubtitle')}
          </DialogDescription>
          <div className="tweet-ai-confirm-dialog-head-actions">
            <button
              type="button"
              className="tweet-ai-inline-link tweet-ai-clear-draft-btn"
              disabled={applying}
              onClick={onDiscard}
            >
              {t('aiClearResultBtn')}
            </button>
          </div>
        </DialogHeader>

        <TweetAiDualConfirmView
          layout="modal"
          mode={mode}
          scene={scene}
          disabled={disabled}
          applying={applying}
          confirmReady={parseMeta !== null}
          fillIfEmptyHint={fillIfEmptyHint}
          hideReferencePrice={hideReferencePrice}
          requireTaskProducts={requireTaskProducts}
          confirmLabel={confirmLabel}
          croppingCount={croppingCount}
          applyError={applyError}
          booth={{
            context: boothContext,
            days: availableDays,
            halls: availableHalls,
            day: draftEventDay,
            hallId: draftHallId,
            hallName: draftHallName,
            code: draftBoothCode,
            circleName: draftCircleName,
            infoUrl: draftBoothInfoUrl,
            notice: draftBoothNotice,
            includeNotice: includeBoothNotice,
            hideNotice: hideBoothNotice,
            matched: resolvedBoothState.matched,
            existingName: resolvedBoothState.existingBoothName,
            existingInfoUrl: resolvedBoothState.existingBoothInfoUrl,
            onDayChange: handleDraftDayChange,
            onHallChange: handleDraftHallChange,
            onCodeChange: setDraftBoothCode,
            onCircleNameChange: setDraftCircleName,
            onInfoUrlChange: url => {
              setDraftBoothInfoUrl(url);
              setApplyError(null);
            },
            onNoticeChange: setDraftBoothNotice,
            onIncludeNoticeChange: setIncludeBoothNotice,
          }}
          crossDayControls={(
            <>
              <CrossDayBoothSyncControls {...crossDay.controls} disabled={disabled || applying} />
              <datalist id={crossDay.listId}>{crossDay.products.map(p => <option key={p.name} value={p.name} />)}</datalist>
            </>
          )}
          catalog={{
            images: activeCatalogImages,
            totalCount: sourceImages.length,
            targetHasImages: resolvedBoothState.targetHasCatalogImages,
            checkbox: catalogCheckboxState,
            hint: catalogDisabledHint,
            strip: (
              <TweetAiCatalogImages images={activeCatalogImages} disabled={disabled || applying}
                onRemove={removeCatalogSourceImage} />
            ),
            onUploadChange: setCatalogUploadPref,
            onRestoreAll: restoreAllCatalogSourceImages,
          }}
          products={{
            rows: draftProducts,
            canCrop: cropModalSourceImages.length > 0,
            listId: crossDay.products.length ? crossDay.listId : undefined,
            actions: productActions,
          }}
          onDiscard={onDiscard}
          onCancel={() => onOpenChange(false)}
          onConfirm={() => { void handleConfirm(); }}
        />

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
      </DialogContent>
    </Dialog>
  );
}

export default TweetAiConfirmModal;
