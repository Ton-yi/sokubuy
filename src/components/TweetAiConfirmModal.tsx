import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import {
  AlertTriangle,
  Check,
  Crop,
  Info,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { normalizeBoothInfoUrl } from '../lib/booth-info-url.ts';
import {
  TWEET_AI_MODEL_LABELS,
  decodeFetchedTweetImageToFile,
  formatTweetAiScrapeSourceLabel,
  type TweetAiBoothMatch,
  type TweetAiCropBox,
  type TweetAiModelId,
} from '../lib/tweet-ai-autofill.ts';
import {
  cropImageFileByBox,
  resolveCatalogUploadCheckboxState,
} from '../lib/tweet-ai-cropper.ts';
import type { TweetAiConfirmSeed } from '../lib/task-ai-quick-bar.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/index.ts';
import type {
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
  confirmLabel?: string;
  scene?: AppearanceScene;
  disabled?: boolean;
  onConfirm: (payload: TweetAiApplyPayload) => void | boolean | Promise<void | boolean>;
  onDiscard: () => void;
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

const MAX_CONFIRMED_PRICE_MINOR = 1_000_000_000;
const MAX_CONFIRMED_QUANTITY = 1_000_000;

function parsePriceMinorInputStrict(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: '参考单价须为非负整数（或留空）。' };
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
  if (!trimmed || !/^\d+$/.test(trimmed)) return { ok: false, error: '需求数量须为正整数。' };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CONFIRMED_QUANTITY) {
    return { ok: false, error: `需求数量须为 1 至 ${MAX_CONFIRMED_QUANTITY} 的整数。` };
  }
  return { ok: true, value };
}

function formatShortDay(day: string | null, index: number): string {
  if (!day) return '未指定日期';
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  const short = match ? `${match[1]}/${match[2]}` : day;
  return `第 ${index + 1} 天 · ${short}`;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  );
}

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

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
  confirmLabel,
  scene,
  disabled = false,
  onConfirm,
  onDiscard,
}: TweetAiConfirmModalProps): ReactElement {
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

  const resolveInitialDayAndHall = useCallback((
    aiDay: string | null,
    aiHallId: string | null,
    aiHallName: string | null,
    match: TweetAiBoothMatch | null,
  ): { eventDay: string | null; hallId: string; hallName: string | null } => {
    const ctx = boothContextRef.current;
    const days = ctx?.days ?? [];
    const halls = ctx?.halls ?? [];

    let eventDay = aiDay ?? match?.eventDay ?? null;
    if (!eventDay && days.length === 1) {
      eventDay = days[0];
    }

    const scopedHalls = eventDay !== null ? halls.filter(h => h.day === eventDay) : halls;

    let hallId = aiHallId ?? match?.hallId ?? '';
    if (hallId && halls.length > 0 && !scopedHalls.some(h => h.id === hallId)) {
      hallId = '';
    }
    if (!hallId && aiHallName && scopedHalls.length > 0) {
      const targetName = aiHallName.trim().toLowerCase();
      const matchedHall = scopedHalls.find(h => h.name.trim().toLowerCase() === targetName);
      if (matchedHall) {
        hallId = matchedHall.id;
        if (!eventDay && matchedHall.day) eventDay = matchedHall.day;
      }
    }
    if (!hallId && scopedHalls.length === 1) {
      hallId = scopedHalls[0].id;
    }
    const matchedHallObj = scopedHalls.find(h => h.id === hallId);
    if (matchedHallObj && !eventDay && matchedHallObj.day) {
      eventDay = matchedHallObj.day;
    }

    return {
      eventDay,
      hallId,
      hallName: matchedHallObj?.name ?? (scopedHalls.length > 0 ? (aiHallName ?? match?.hallName ?? null) : null),
    };
  }, []);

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
        // Skip malformed image entry without failing the whole seed.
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
      serverBoothMatch: result.boothMatch,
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
    trackObjectUrl,
    revokeAllTrackedUrls,
    resolveInitialDayAndHall,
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

  const activeCatalogImages = useMemo(
    () => sourceImages.filter(img => !img.removed),
    [sourceImages],
  );
  const removedCatalogCount = sourceImages.length - activeCatalogImages.length;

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

    const resolvedHall = availableHalls.find(h => h.id === draftHallId);
    if (!boothContext?.lockLocation && draftHallId && (boothContext?.halls?.length ?? 0) > 0 && !resolvedHall) {
      setApplyError('所选展厅不属于当前举办日，请重新选择展厅或切换日期。');
      return;
    }

    const effectiveHallId = resolvedHall ? resolvedHall.id : (boothContext?.halls?.length ? null : (draftHallId || null));
    const effectiveHallName = resolvedHall?.name ?? (effectiveHallId ? draftHallName : null);

    const uploadCatalog = catalogCheckboxState.checked && activeCatalogImages.length > 0;
    const payload: TweetAiApplyPayload = {
      eventDay: draftEventDay,
      hallId: effectiveHallId,
      hallName: effectiveHallName,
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
      const outcome = await onConfirm(payload);
      if (outcome === false) {
        onOpenChange(false);
      }
    } catch (error) {
      setApplyError(formatErrorMessage(error, '带入表单失败，请稍后重试。'));
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  };

  const resolvedConfirmLabel = confirmLabel
    ?? (mode === 'booth_metadata_only' ? '应用摊位信息到表单' : '确认并填入表单');
  const confirmButtonText = croppingCount > 0
    ? `正在裁切单品图 (${croppingCount})…`
    : mode === 'full' && selectedProductRows.length > 0
      ? `${resolvedConfirmLabel}（${selectedProductRows.length} 项）`
      : resolvedConfirmLabel;

  return (
    <Dialog
      open={Boolean(open && seed)}
      onOpenChange={nextOpen => {
        if (!nextOpen && cropModalProduct !== null) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        size="lg"
        scene={scene}
        closeLabel="关闭识别结果确认窗口"
        className="tweet-ai-confirm-dialog"
      >
        <DialogHeader className="tweet-ai-confirm-dialog-header">
          <div className="tweet-ai-confirm-dialog-title-row">
            <DialogTitle className="tweet-ai-confirm-dialog-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>识别结果确认</span>
            </DialogTitle>
            {parseMeta && (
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
            )}
          </div>
          <DialogDescription className="tweet-ai-confirm-dialog-desc">
            核对摊位位置、品书图与商品清单后再填入表单
          </DialogDescription>
          <div className="tweet-ai-confirm-dialog-head-actions">
            <button
              type="button"
              className="tweet-ai-inline-link tweet-ai-clear-draft-btn"
              disabled={applying}
              onClick={onDiscard}
            >
              清空结果
            </button>
          </div>
        </DialogHeader>

        <DialogBody className="tweet-ai-confirm-dialog-body">
          {/* Booth & Circle Metadata */}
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

                {(boothContext?.halls?.length ?? 0) > 0 && (
                  <label className="tweet-ai-confirm-field">
                    <span>展厅</span>
                    <select
                      value={availableHalls.some(h => h.id === draftHallId) ? draftHallId : ''}
                      disabled={disabled || applying || availableHalls.length === 0}
                      onChange={event => handleDraftHallChange(event.currentTarget.value)}
                    >
                      <option value="">{availableHalls.length > 0 ? '选择展厅' : '当日暂无展厅'}</option>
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

          {/* Catalog Source Images */}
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

          {/* Products List */}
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
        </DialogBody>

        <DialogFooter className="tweet-ai-confirm-dialog-footer">
          <span className="tweet-ai-confirm-footer-summary ui-num" aria-live="polite">
            {mode !== 'booth_metadata_only'
              ? `已选 ${selectedProductRows.length}/${draftProducts.length} 项`
              : '仅带入摊位信息'}
            {catalogCheckboxState.checked && activeCatalogImages.length > 0
              ? ` · 含品书原图 ${activeCatalogImages.length} 张`
              : ''}
          </span>
          <div className="tweet-ai-confirm-dialog-footer-actions">
            <Button
              variant="ghost"
              size="sm"
              scene={scene}
              className="tweet-ai-confirm-discard-btn"
              disabled={applying}
              onClick={onDiscard}
            >
              放弃草稿
            </Button>
            <Button
              variant="secondary"
              size="sm"
              scene={scene}
              disabled={applying}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              scene={scene}
              loading={applying || croppingCount > 0}
              disabled={disabled || applying || croppingCount > 0 || !parseMeta}
              onClick={() => { void handleConfirm(); }}
            >
              {!applying && croppingCount === 0 && <Check size={14} aria-hidden="true" />}
              <span>{confirmButtonText}</span>
            </Button>
          </div>
        </DialogFooter>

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
