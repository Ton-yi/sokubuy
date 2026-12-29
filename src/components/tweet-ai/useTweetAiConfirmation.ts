import { useEffect, useMemo, useRef, useState } from 'react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { useAiCrossDayBooth } from './useAiCrossDayBooth.ts';
import { matchActivityHallByName } from '../../lib/tweet-ai-entry-adapters.ts';
import { normalizeBoothInfoUrl } from '../../lib/booth-info-url.ts';
import type { TweetAiBoothCandidate, TweetAiBoothMatch, TweetAiCropBox } from '../../lib/tweet-ai-autofill.ts';
import { resolveCatalogUploadCheckboxState } from '../../lib/tweet-ai-cropper.ts';
import type { TweetAiSourceImage } from '../TweetAiCropModal.tsx';
import {
  type TweetAiConfirmedProduct, type TweetAiApplyPayload, type EditableProductRow, type TweetAiBoothContext,
  collectAiBoothCandidates, decodeCrossDayHallValue, inAiScope, reconcileAiLocation, resolveAiDraftBooth, suggestAiBooth,
  resolveConfirmedBoothNotice, refreshAiBoothMatch, parsePriceMinorInputStrict, parseQuantityInputStrict, formatErrorMessage, type PanelOptions,
} from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiRecognition } from './useTweetAiRecognition.ts';

type LocationDraft = Pick<TweetAiSession['draft'],
  'parseMeta' | 'draftEventDay' | 'draftHallId' | 'draftHallName' | 'draftBoothCode' |
  'setDraftEventDay' | 'setDraftHallId' | 'setDraftHallName' | 'setDraftBoothCode' | 'setApplyError'>;

export function useAiLocationConfirmation(boothContext: TweetAiBoothContext | undefined, draft: LocationDraft) {
  const {
    parseMeta, draftEventDay, draftHallId, draftHallName, draftBoothCode,
    setDraftEventDay, setDraftHallId, setDraftHallName, setDraftBoothCode, setApplyError,
  } = draft;
  const [autoSwitchedHallName, setAutoSwitchedHallName] = useState<string | null>(null);
  const manualLocation = useRef(false);
  const baselineLocation = useRef({ eventDay: draftEventDay, hallId: draftHallId, hallName: draftHallName });
  const autoSynced = useRef(false);
  const lastCode = useRef(draftBoothCode);

  const availableDays = useMemo(() => {
    const days = [...(boothContext?.days ?? [])];
    if (draftEventDay && !days.includes(draftEventDay)) days.push(draftEventDay);
    return days;
  }, [boothContext?.days, draftEventDay]);
  const availableHalls = useMemo(() => {
    const all = boothContext?.halls ?? [];
    return draftEventDay === null ? all : all.filter(h => h.day === draftEventDay);
  }, [boothContext?.halls, draftEventDay]);

  const location = { eventDay: draftEventDay, hallId: draftHallId || null, hallName: draftHallName };
  const trimmedCode = draftBoothCode.trim();
  const live = useMemo(() => resolveAiDraftBooth(boothContext, {
    eventDay: draftEventDay, hallId: draftHallId || null, hallName: draftHallName, boothCode: trimmedCode || null,
  }), [boothContext, draftEventDay, draftHallId, draftHallName, trimmedCode]);
  const locked = Boolean(boothContext?.lockLocation);
  const server = parseMeta?.serverBoothMatch;
  const sameAsServer = parseMeta && parseMeta.initialEventDay === draftEventDay
    && (parseMeta.initialHallId ?? '') === draftHallId
    && (parseMeta.initialBoothCode ?? '').toLowerCase() === trimmedCode.toLowerCase();
  const hit = live?.boothMatch ?? (server && (locked || (sameAsServer && inAiScope(boothContext, server))) ? server : null);
  const boothMatch = !locked && manualLocation.current && hit?.matched
    && (hit.hallId !== location.hallId || hit.eventDay !== draftEventDay)
    ? suggestAiBooth(hit, { ...location, boothCode: trimmedCode }, boothContext?.halls) : hit;
  const resolvedBoothState = {
    boothMatch,
    matched: locked || Boolean(boothMatch?.matched),
    targetHasCatalogImages: Boolean(locked ? boothContext?.lockedHasCatalogImages : boothMatch?.hasCatalogImages),
    existingBoothName: boothMatch?.existingBoothName ?? null,
    existingBoothInfoUrl: boothMatch?.existingBoothInfoUrl ?? null,
  };
  const boothCandidates = collectAiBoothCandidates(boothContext, boothMatch, parseMeta, trimmedCode);

  function selectDay(day: string | null) {
    setDraftEventDay(day);
    void boothContext?.ensureDayLoaded?.(day);
  }

  function showLocation(target: typeof baselineLocation.current) {
    setDraftHallId(target.hallId);
    setDraftHallName(target.hallName);
    selectDay(target.eventDay);
  }

  function markManualLocation(target: typeof baselineLocation.current) {
    manualLocation.current = true;
    baselineLocation.current = target;
    setApplyError(null);
    setAutoSwitchedHallName(null);
    showLocation(target);
  }

  function handleDraftDayChange(value: string) {
    const nextDay = value === '__none__' ? null : value;
    const all = boothContext?.halls ?? [];
    if (!all.length) return markManualLocation({ eventDay: nextDay, hallId: draftHallId, hallName: draftHallName });
    const choices = nextDay === null ? all : all.filter(h => h.day === nextDay);
    const named = matchActivityHallByName(choices, draftHallName);
    const hall = choices.find(h => h.id === draftHallId)
      ?? (named.length === 1 ? named[0] : choices.length === 1 ? choices[0] : undefined);
    markManualLocation({ eventDay: nextDay, hallId: hall?.id ?? '', hallName: hall?.name ?? null });
  }

  function handleDraftHallChange(nextHallValue: string) {
    const { day, hallId } = decodeCrossDayHallValue(nextHallValue);
    const selectedDay = day ?? draftEventDay;
    const hall = boothContext?.halls?.find(h => h.id === hallId && (selectedDay === null || h.day === selectedDay));
    markManualLocation({ eventDay: selectedDay ?? hall?.day ?? null, hallId, hallName: hall?.name ?? null });
  }

  function handleSelectBoothCandidate(candidate: TweetAiBoothCandidate) {
    if (locked || !inAiScope(boothContext, candidate)) return;
    lastCode.current = candidate.boothCode;
    markManualLocation({ eventDay: candidate.eventDay, hallId: candidate.hallId ?? '', hallName: candidate.hallName });
    setDraftBoothCode(candidate.boothCode);
  }

  function showAutomaticLocation(target: typeof baselineLocation.current) {
    autoSynced.current = true;
    setAutoSwitchedHallName(target.hallName);
    showLocation(target);
  }

  function lookupEditedCode(nextCode: string) {
    lastCode.current = nextCode;
    manualLocation.current = false;
    setApplyError(null);
    const baseline = baselineLocation.current;
    const result = resolveAiDraftBooth(boothContext, {
      ...baseline, hallId: baseline.hallId || null, boothCode: nextCode.trim() || null,
    });
    if (result?.switchTo) return showAutomaticLocation(result.switchTo);
    autoSynced.current = false;
    setAutoSwitchedHallName(null);
    if (draftEventDay !== baseline.eventDay || draftHallId !== baseline.hallId) showLocation(baseline);
  }

  function handleDraftBoothCodeChange(nextCode: string) {
    setDraftBoothCode(nextCode);
    lookupEditedCode(nextCode);
  }

  useEffect(() => {
    manualLocation.current = false;
    autoSynced.current = false;
    baselineLocation.current = { eventDay: draftEventDay, hallId: draftHallId, hallName: draftHallName };
    lastCode.current = draftBoothCode;
    setAutoSwitchedHallName(null);
  }, [parseMeta]);

  useEffect(() => {
    if (!parseMeta) return;
    // Some inline callers edit the draft directly. Handle these edits just like the modal input.
    if (lastCode.current !== draftBoothCode) {
      lookupEditedCode(draftBoothCode);
    } else if (!manualLocation.current && !autoSynced.current && live?.autoSwitched && live.switchTo) {
      showAutomaticLocation(live.switchTo);
    }
  }, [parseMeta, draftBoothCode, live]);

  // A portal poll may replace the catalog with only the underlying form's day loaded.
  useEffect(() => {
    if (parseMeta && inAiScope(boothContext, { eventDay: draftEventDay })) {
      void boothContext?.ensureDayLoaded?.(draftEventDay);
    }
  }, [parseMeta, boothContext, draftEventDay]);

  return {
    availableDays, availableHalls, handleDraftDayChange, handleDraftHallChange, showAutomaticLocation, manualLocation,
    handleDraftBoothCodeChange, handleSelectBoothCandidate, autoSwitchedHallName, boothCandidates, resolvedBoothState,
  };
}

export function useTweetAiConfirmation(options: PanelOptions, session: TweetAiSession, runCropForProduct: TweetAiRecognition['runCropForProduct']) {
  const { locale, t } = useTasksMessages();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const {
    boothContext, mode, allowCatalogImageUpload, catalogUploadDisabledReason, hideReferencePrice,
    hideBoothNotice, disabled,
  } = options;
  const { setExpandedState } = session.controls;
  const {
    nextProductIdRef, activeCropAbortRef, revokeTrackedUrl, cropGenByProductRef, draftProductsRef,
  } = session.resources;
  const { effectiveCapabilities } = session.capabilities;
  const {
    parseMeta, sourceImages, setSourceImages, draftEventDay, draftHallId, draftHallName, draftBoothCode, draftCircleName, draftBoothInfoUrl, draftBoothNotice, includeBoothNotice,
    draftProducts, setDraftProducts, catalogUploadPref, cropModalProductId, setCropModalProductId,
    setApplyError, applying, setApplying,
  } = session.draft;
  const { showAutomaticLocation, manualLocation, ...location } = useAiLocationConfirmation(boothContext, session.draft);
  const { resolvedBoothState } = location;
  const crossDay = useAiCrossDayBooth(boothContext?.crossDay, parseMeta, resolvedBoothState.boothMatch,
    draftEventDay, draftHallId, session.draft);
  const syncBoothToEventDays = crossDay.controls.selected;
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

  function directAllowed(current: PanelOptions, match: TweetAiBoothMatch | null) {
    if (!current.boothContext?.lockLocation
      && (!match?.matched || match.eventDay !== draftEventDay || match.hallId !== (draftHallId || null))) return false;
    return Boolean(current.onDirectSubmit && current.mode !== 'booth_metadata_only' && selectedProductRows.length
      && current.canDirectSubmit?.({
        matched: match?.matched ?? resolvedBoothState.matched, eventDay: draftEventDay, hallId: draftHallId || null,
        boothCode: draftBoothCode.trim() || null, boothId: match?.boothId ?? null,
        joinedBoothId: match?.joinedBoothId ?? null, selectedProducts: selectedProductRows,
        boothNotice: draftBoothNotice, includeBoothNotice: !current.hideBoothNotice && includeBoothNotice,
      }));
  }
  const canDirectSubmit = directAllowed(options, resolvedBoothState.boothMatch);

  const confirm = async (direct: boolean) => {
    if (!parseMeta || applying || disabled || croppingCount > 0) return;
    // A pending lookup may finish during hydration. Known mismatches stay blocked.
    if (direct && !canDirectSubmit && (resolvedBoothState.boothMatch || !boothContext?.ensureDayLoaded)) return;

    const confirmedProducts: TweetAiConfirmedProduct[] = [];
    if (mode !== 'booth_metadata_only') {
      for (let idx = 0; idx < selectedProductRows.length; idx += 1) {
        const row = selectedProductRows[idx]!;
        const trimmedName = row.name.trim();
        if (!trimmedName && !options.requireTaskProducts && selectedProductRows.length === 1) continue;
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

    const effectiveLocation = reconcileAiLocation(boothContext, {
      eventDay: draftEventDay, hallId: draftHallId || null, hallName: draftHallName,
    });
    const uploadCatalog = catalogCheckboxState.checked && activeCatalogImages.length > 0;
    const payload: TweetAiApplyPayload = {
      ...(syncBoothToEventDays.length ? { syncBoothToEventDays } : {}),
      ...(crossDay.source ? { crossDaySource: crossDay.source } : {}),
      ...effectiveLocation,
      ...(!direct && manualLocation.current ? { manualLocation: true } : {}),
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
      const hydrated = await boothContext?.ensureDayLoaded?.(effectiveLocation.eventDay);
      const current = optionsRef.current;
      if (!session.resources.mountedRef.current || current.disabled) return;
      const confirmed = refreshAiBoothMatch(current.boothContext, payload, hydrated);
      if (direct) {
        const match = confirmed.boothMatch;
        if (!match?.matched) return;
        if (confirmed.eventDay !== payload.eventDay || confirmed.hallId !== payload.hallId
          || match.eventDay !== payload.eventDay || match.hallId !== payload.hallId
          || payload.eventDay !== draftEventDay || payload.hallId !== (draftHallId || null)) {
          if (!current.boothContext?.lockLocation) {
            showAutomaticLocation({ eventDay: match.eventDay, hallId: match.hallId ?? '', hallName: match.hallName });
          }
          return;
        }
        if (!directAllowed(current, match)) return;
        if (await current.onDirectSubmit?.(confirmed) === true) setExpandedState(false);
      } else {
        await current.onApply(confirmed);
        setExpandedState(false);
      }
    } catch (error) {
      setApplyError(formatErrorMessage(error, t('aiApplyFormFailed')));
    } finally {
      setApplying(false);
    }
  };

  return {
    crossDay, ...location,
    activeCatalogImages, effectiveAllowCatalogUpload, catalogCheckboxState, catalogDisabledHint,
    removeCatalogSourceImage, restoreAllCatalogSourceImages, updateProductRow, removeProductCrop,
    handleAddManualProductRow, handleToggleAllProducts, cropModalProduct, cropModalSourceImages,
    handleCropModalConfirm, selectedProductRows, croppingCount, canDirectSubmit,
    handleConfirmApply: () => confirm(false), handleDirectSubmit: () => confirm(true),
  };
}

export type TweetAiConfirmation = ReturnType<typeof useTweetAiConfirmation>;
