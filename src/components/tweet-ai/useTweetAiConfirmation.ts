import { useEffect, useMemo, useRef } from 'react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { useAiCrossDayBooth } from './useAiCrossDayBooth.ts';
import { normalizeBoothInfoUrl } from '../../lib/booth-info-url.ts';
import type { TweetAiBoothCandidate, TweetAiBoothMatch, TweetAiCropBox } from '../../lib/tweet-ai-autofill.ts';
import { resolveCatalogUploadCheckboxState } from '../../lib/tweet-ai-cropper.ts';
import type { TweetAiSourceImage } from '../TweetAiCropModal.tsx';
import {
  type TweetAiConfirmedProduct, type TweetAiApplyPayload, type EditableProductRow,
  resolveConfirmedBoothNotice, refreshAiBoothMatch, parsePriceMinorInputStrict, parseQuantityInputStrict, formatErrorMessage, type PanelOptions,
} from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiRecognition } from './useTweetAiRecognition.ts';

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
    parseMeta, sourceImages, setSourceImages, draftEventDay, setDraftEventDay, draftHallId, setDraftHallId,
    draftHallName, setDraftHallName, draftBoothCode, setDraftBoothCode, draftCircleName, draftBoothInfoUrl, draftBoothNotice, includeBoothNotice,
    draftProducts, setDraftProducts, catalogUploadPref, cropModalProductId, setCropModalProductId,
    setApplyError, applying, setApplying,
  } = session.draft;
  // A portal poll may replace the catalog with only the underlying form's day loaded.
  useEffect(() => {
    if (parseMeta) void boothContext?.ensureDayLoaded?.(draftEventDay);
  }, [parseMeta, boothContext, draftEventDay]);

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
    void boothContext?.ensureDayLoaded?.(nextDay);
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
      void boothContext?.ensureDayLoaded?.(found.day);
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
    if (direct && !canDirectSubmit) return;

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

    const resolvedHall = availableHalls.find(h => h.id === draftHallId)
      ?? boothContext?.halls?.find(h => h.id === draftHallId && (draftEventDay === null || h.day === draftEventDay))
      ?? boothContext?.halls?.find(h => h.id === draftHallId);

    const uploadCatalog = catalogCheckboxState.checked && activeCatalogImages.length > 0;
    const payload: TweetAiApplyPayload = {
      ...(syncBoothToEventDays.length ? { syncBoothToEventDays } : {}),
      ...(crossDay.source ? { crossDaySource: crossDay.source } : {}),
      eventDay: draftEventDay,
      hallId: draftHallId || null,
      hallName: resolvedHall?.name ?? draftHallName ?? null,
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
      const current = optionsRef.current;
      if (!session.resources.mountedRef.current || current.disabled) return;
      const confirmed = refreshAiBoothMatch(current.boothContext, payload, hydrated);
      if (direct) {
        if (!directAllowed(current, confirmed.boothMatch)) return;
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

  const autoSwitchedHallName: string | null = null;
  const boothCandidates: readonly TweetAiBoothCandidate[] = [];
  const handleDraftBoothCodeChange = (nextCode: string) => {
    setDraftBoothCode(nextCode);
    setApplyError(null);
  };
  const handleSelectBoothCandidate = (_candidate: TweetAiBoothCandidate) => {};

  return {
    crossDay, availableDays, availableHalls, handleDraftDayChange, handleDraftHallChange,
    handleDraftBoothCodeChange, handleSelectBoothCandidate, autoSwitchedHallName, boothCandidates, resolvedBoothState,
    activeCatalogImages, effectiveAllowCatalogUpload, catalogCheckboxState, catalogDisabledHint,
    removeCatalogSourceImage, restoreAllCatalogSourceImages, updateProductRow, removeProductCrop,
    handleAddManualProductRow, handleToggleAllProducts, cropModalProduct, cropModalSourceImages,
    handleCropModalConfirm, selectedProductRows, croppingCount, canDirectSubmit,
    handleConfirmApply: () => confirm(false), handleDirectSubmit: () => confirm(true),
  };
}

export type TweetAiConfirmation = ReturnType<typeof useTweetAiConfirmation>;
