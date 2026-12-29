import { useMemo, useState, useEffect, useId, useRef } from 'react';
import {
  type CustomerPortalCatalogHall, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, precompressCustomerPortalDemandImage,
} from '../../lib/customer-portal.ts';
import { splitTaskEntryBoothInput } from '../../lib/task-entry-booth.ts';
import { portalBoothIndex, portalCatalogIndex } from '../../lib/customer-portal/portal-booth-dictionary-cache.ts';
import { defaultPriorityForAllowed, type DemandPriority } from '../../domain/priority.ts';
import { checkDemandImageInput } from '../../lib/field-task-location.ts';
import type { TweetAiAuthScope } from '../../lib/tweet-ai-autofill.ts';
import {
  computePortalFillIfEmptyState, resolveCatalogBoothStateForAi,
} from '../../lib/tweet-ai-entry-adapters.ts';
import type { TweetAiBoothContext } from '../TweetAiAutofillPanel.tsx';
import { parsePriceMinorInputStrict, type TweetAiDirectSubmitContext } from '../tweet-ai/autofill-model.ts';
import { blankProduct, initialPortalPriority } from '../../lib/customer-portal-mobile.ts';
import { useMobileSheetHost } from '../MobileBottomSheet.tsx';
import {
  type ProductDraft, type LocalCatalogDraft, type PortalAddAttempt, type AddDemandFormProps, noDay,
  nameOrder, normalizeDigits, revokeLocalImages,
} from './portal-model.ts';
import { hasPortalScopeRestriction, resolvePortalScopeAutoSelect } from './portal-scope.ts';
import { usePortalMessages } from '../../i18n/portal.ts';

export function usePortalBoothInput(hall: CustomerPortalCatalogHall | undefined, initial: {
  code?: string; boothId?: string; partnerId?: string;
}) {
  const { t } = usePortalMessages();
  const [value, setValue] = useState(initial.code ?? '');
  const [chosen, setChosen] = useState(() => initial.boothId
    ? { id: initial.boothId, partnerId: initial.partnerId } : undefined);
  const input = splitTaskEntryBoothInput(value);
  const index = hall && portalBoothIndex(hall.booths);
  const candidates = useMemo(() => index?.candidates(input.code, hall?.numbering), [index, input.code, hall?.numbering]);
  const pair = candidates?.joined;
  const joined = pair && (!chosen || (pair.left.id === chosen.id && (!chosen.partnerId || chosen.partnerId === pair.right.id)))
    ? pair : undefined;
  const booth = candidates?.joinedRequested ? joined?.left : chosen ? index?.byId(chosen.id) : candidates?.match;
  const code = joined?.code ?? booth?.code ?? input.code.trim();
  const occupied = joined ? [joined.left, joined.right].filter(half => half.hasIndependentTasks) : [];
  let locationError: string | undefined;
  if (candidates?.joinedRequested && !joined) locationError = t('errJoinedNeedsPair');
  else if (occupied.length) locationError = t('errJoinedHalfOccupied', { codes: occupied.map(half => half.code).join('、') });
  else if (!joined && booth?.joinedBooth?.hasTasks) {
    locationError = t('errBoothAlreadyJoined', { code: booth.code, joinedCode: booth.joinedBooth.code });
  }
  return {
    value, code, booth, joined, locationError,
    hideOptions: candidates?.joinedRequested || Boolean(booth && input.suffix),
    suggestions: candidates?.suggestions.map(row => ({ key: row.id, label: row.code })) ?? [],
    change(next: string) {
      setValue(next);
      if (splitTaskEntryBoothInput(next).code !== input.code) setChosen(undefined);
    },
    choose(option: { key: string; label: string }) {
      const active = index?.byId(option.key)?.joinedBooth;
      if (active?.hasTasks && active.boothIds.length === 2) {
        setChosen({ id: active.boothIds[0], partnerId: active.boothIds[1] });
        setValue(active.code);
      } else {
        setChosen({ id: option.key, partnerId: undefined });
        setValue(option.label + input.suffix);
      }
    },
    confirm() {
      if (!booth) return;
      setChosen({ id: booth.id, partnerId: joined?.right.id });
      setValue(code);
    },
    reset(next = '') { setValue(next); setChosen(undefined); },
  };
}

export function useAddDemandDraft(props: AddDemandFormProps) {
  const { t } = usePortalMessages();
  const {
    client, token, sessionKey, sessions, transitioning, catalog, fieldPolicy, effectiveAi, priorityMode,
    allowedPriorities, allowedEventDays, allowedHalls, target, actions, onDirtyChange, detectSourceUrl,
  } = props;
  const formId = useId();
  const savedSession = sessions.current.get(sessionKey);
  const shell = useRef<HTMLDivElement>(null);
  const mobileSheet = useMobileSheetHost(shell);
  const boothInput = useRef<HTMLDivElement>(null);
  const catalogFileInput = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState(savedSession?.feedback ?? '');
  const [feedbackTone, setFeedbackTone] = useState<'info' | 'warn'>(savedSession?.feedbackTone ?? 'info');
  const usableHalls = catalog.usable;
  const dayOptions = useMemo(() => [...catalog.byDay.keys()]
    .sort((a, b) => (a ?? '\uffff').localeCompare(b ?? '\uffff')), [catalog]);
  const autoScope = useMemo(() => resolvePortalScopeAutoSelect({
    catalogDays: dayOptions, allowedEventDays, allowedHalls, usableHalls,
  }), [dayOptions, allowedEventDays, allowedHalls, usableHalls]);
  const targetLocation = target.boothId ? catalog.locate(target.boothId) : undefined;
  const initialHall = catalog.usableHall(target.hallId, target.day)
    ?? (targetLocation && catalog.usableHall(targetLocation.hall.id, targetLocation.hall.day));
  const [day, setDay] = useState<string | null>(() => savedSession ? savedSession.day
    : initialHall ? initialHall.day
      : target.day !== undefined && dayOptions.includes(target.day) ? target.day
        : autoScope.uniqueOpenDay && dayOptions.includes(autoScope.uniqueOpenDay) ? autoScope.uniqueOpenDay
          : dayOptions[0] ?? null);
  const ensureDayLoaded = actions.ensureDayLoaded;
  useEffect(() => {
    ensureDayLoaded?.(day);
  }, [catalog, day, ensureDayLoaded]);
  const halls = useMemo(() => [...(catalog.byDay.get(day) ?? [])]
    .sort((a, b) => nameOrder.compare(a.venueName, b.venueName) || nameOrder.compare(a.name, b.name)), [catalog, day]);
  const [hallId, setHallId] = useState(() => savedSession ? savedSession.hallId
    : initialHall?.id ?? (halls.length === 1 ? halls[0].id
      : autoScope.uniqueOpenHall && halls.some(item => item.id === autoScope.uniqueOpenHall!.id)
        ? autoScope.uniqueOpenHall.id : ''));
  const hall = catalog.usableHall(hallId, day);
  const firstBooth = initialHall === targetLocation?.hall ? targetLocation?.booth : undefined;
  const field = usePortalBoothInput(hall, savedSession ? {
    code: savedSession.boothValue,
    boothId: savedSession.boothId,
    partnerId: savedSession.partnerId,
  } : {
    code: target.joinedBoothCode ?? firstBooth?.code ?? target.boothCode,
    boothId: firstBooth?.id ?? target.boothId,
    partnerId: target.joinedBoothCode ? firstBooth?.joinedBooth?.boothIds[1] : undefined,
  });
  // Reconcile day/hall if a periodic snapshot refresh narrows the mother link's open scope while the draft is open.
  const fieldResetRef = useRef(field.reset);
  fieldResetRef.current = field.reset;
  useEffect(() => {
    if (!dayOptions.length || dayOptions.includes(day)) return;
    const nextDay = autoScope.uniqueOpenDay && dayOptions.includes(autoScope.uniqueOpenDay)
      ? autoScope.uniqueOpenDay
      : dayOptions[0] ?? null;
    const nextHalls = [...(catalog.byDay.get(nextDay) ?? [])];
    const nextHallId = nextHalls.length === 1
      ? nextHalls[0].id
      : autoScope.uniqueOpenHall && nextHalls.some(item => item.id === autoScope.uniqueOpenHall!.id)
        ? autoScope.uniqueOpenHall.id
        : '';
    setDay(nextDay);
    setHallId(nextHallId);
    fieldResetRef.current('');
  }, [catalog, day, dayOptions, autoScope.uniqueOpenDay, autoScope.uniqueOpenHall]);
  useEffect(() => {
    if (!dayOptions.includes(day)) return;
    if (!hallId) {
      const uniqueHallId = halls.length === 1
        ? halls[0].id
        : autoScope.uniqueOpenHall && halls.some(item => item.id === autoScope.uniqueOpenHall!.id)
          ? autoScope.uniqueOpenHall.id
          : '';
      if (uniqueHallId) setHallId(uniqueHallId);
      return;
    }
    if (halls.some(item => item.id === hallId)) return;
    const nextHallId = halls.length === 1
      ? halls[0].id
      : autoScope.uniqueOpenHall && halls.some(item => item.id === autoScope.uniqueOpenHall!.id)
        ? autoScope.uniqueOpenHall.id
        : '';
    setHallId(nextHallId);
    fieldResetRef.current('');
  }, [day, dayOptions, hallId, halls, autoScope.uniqueOpenHall]);
  const priorityInitial = initialPortalPriority(fieldPolicy.priority, allowedPriorities);
  const [priority, setPriority] = useState<DemandPriority | ''>(() => savedSession?.priority ?? priorityInitial);
  const [note, setNote] = useState(() => savedSession?.note ?? '');
  const [demandImages, setDemandImages] = useState<string[]>(() => savedSession?.demandImages ?? []);
  const [draftBoothName, setDraftBoothName] = useState(() => savedSession?.draftBoothName ?? '');
  const [draftBoothInfoUrl, setDraftBoothInfoUrl] = useState(() => savedSession?.draftBoothInfoUrl ?? '');
  const [pendingCatalogFiles, setPendingCatalogFiles] = useState<LocalCatalogDraft[]>(() => savedSession?.pendingCatalogFiles ?? []);
  const [catalogFileError, setCatalogFileError] = useState('');
  const [aiInitialUrl, setAiInitialUrl] = useState<string | null>(null);
  const [aiAutoOpenKey, setAiAutoOpenKey] = useState(0);
  const [aiExpanded, setAiExpanded] = useState(() => Boolean(target.aiExpanded));
  const [aiHasDraft, setAiHasDraft] = useState(false);
  const [dismissedTriggerUrl, setDismissedTriggerUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [products, setProducts] = useState<ProductDraft[]>(() => savedSession?.products ?? [blankProduct(0)]);
  const onAiProductsMerged = useRef<((rows: ProductDraft[]) => void) | null>(null);
  useEffect(() => {
    const finish = onAiProductsMerged.current;
    onAiProductsMerged.current = null;
    finish?.(products);
  }, [products]);
  const [busy, setBusy] = useState(() => Boolean(savedSession?.submitting) || transitioning);
  const [error, setError] = useState(() => savedSession?.error ?? '');
  const nextId = useRef(savedSession?.nextId ?? 1);
  const submitting = useRef(Boolean(savedSession?.submitting) || transitioning);
  const locked = busy || transitioning;
  const formLocked = locked || uploading;
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<PortalAddAttempt>(savedSession?.attempt);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  const current = field.booth && catalog.locate(field.booth.id)?.booth;
  const selected = field.joined
    ? current?.joinedBooth?.boothIds.includes(field.joined.right.id) && current.joinedBooth.boothIds.includes(field.joined.left.id)
      ? current.joinedBooth : undefined
    : current;
  const showRef = fieldPolicy.referenceUnitPriceMinor !== 'hidden';
  const showMax = fieldPolicy.maxUnitPriceMinor !== 'hidden';
  const priorityOff = priorityMode === 'off';
  const showPriority = !priorityOff && fieldPolicy.priority !== 'hidden' && allowedPriorities.length > 0;
  const showNote = fieldPolicy.note !== 'hidden';
  const fillState = useMemo(() => computePortalFillIfEmptyState({
    selectedBooth: selected && !field.locationError ? {
      boothName: selected.boothName ?? null, boothInfoUrl: selected.boothInfoUrl ?? null,
      hasCatalogImages: Boolean(selected.hasCatalogImages),
    } : null,
    allowCatalogImageUpload: effectiveAi.allowCatalogImageUpload,
  }), [selected, field.locationError, effectiveAi.allowCatalogImageUpload]);
  const aiScope = useMemo<TweetAiAuthScope | null>(() => (
    effectiveAi.aiAutofillEnabled && client && token ? { kind: 'customer_portal', token } : null
  ), [effectiveAi.aiAutofillEnabled, client, token]);
  const hasScopeRestriction = hasPortalScopeRestriction({ allowedEventDays, allowedHalls });
  const defaultBoothCode = field.booth && !field.locationError
    ? field.code : hall?.boothsLoaded === false ? field.value.trim() : '';
  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    strictScope: hasScopeRestriction,
    ensureDayLoaded,
    defaultLocation: hall && defaultBoothCode
      ? { eventDay: day, hallId: hall.id, hallName: hall.name, boothCode: defaultBoothCode } : undefined,
    days: dayOptions,
    halls: usableHalls.map(item => ({
      id: item.id,
      day: item.day,
      name: item.name,
      venueName: item.venueName,
      canAdd: item.canAdd,
      boothsLoaded: item.boothsLoaded,
    })),
    resolveBoothState: (query, hydrated) => {
      const active = hydrated && !('customers' in hydrated) ? portalCatalogIndex(hydrated, props.frozenDays) : catalog;
      const portalCatalog = active.forAi(query.boothCode);
      return resolveCatalogBoothStateForAi(portalCatalog.halls, query, { portalCatalog });
    },
  }), [hasScopeRestriction, ensureDayLoaded, defaultBoothCode, day, hall,
    dayOptions, usableHalls, catalog, props.frozenDays]);

  function canDirectSubmitAi(context: TweetAiDirectSubmitContext): boolean {
    const { selectedProducts, eventDay, hallId: targetHall } = context;
    if (productsDirty || boothMetaDirty) return false;
    if (!context.matched || !fieldPolicy.allowAdd || formLocked || submitting.current || !selectedProducts.length
      || props.frozenDays.includes(eventDay) || fieldPolicy.maxUnitPriceMinor === 'required') return false;
    if (targetHall) {
      if (!catalog.usableHall(targetHall, eventDay)) return false;
      const located = context.boothId ? catalog.locate(context.boothId) : undefined;
      if (located && (located.hall.id !== targetHall || located.hall.day !== eventDay)) return false;
    } else {
      if (catalog.byDay.get(eventDay)?.length !== 1) return false;
      const id = context.boothId ?? aiBoothContext.resolveBoothState?.(context)?.boothId;
      const location = id && catalog.locate(id);
      if (!location || location.hall.day !== eventDay || !catalog.usableHall(location.hall.id, eventDay)) return false;
    }
    if (fieldPolicy.referenceUnitPriceMinor === 'required' && !selectedProducts.every(product => {
      const price = parsePriceMinorInputStrict(product.priceText);
      return price.ok && price.value !== null;
    })) return false;
    if (showPriority && fieldPolicy.priority === 'required' && (!priority || !allowedPriorities.includes(priority))) return false;
    if (showNote && fieldPolicy.note === 'required' && !note.trim()
      && !(context.includeBoothNotice && context.boothNotice.trim())
      && !selectedProducts.some(product => product.purchaseLimitText.trim())) return false;
    return true;
  }
  const detectedQuickSourceUrl = useMemo(() => (
    detectSourceUrl(draftBoothInfoUrl)?.canonicalUrl
    ?? detectSourceUrl(draftBoothName)?.canonicalUrl
    ?? null
  ), [draftBoothInfoUrl, draftBoothName]);
  const quickTriggerUrl = aiScope && detectedQuickSourceUrl && detectedQuickSourceUrl !== dismissedTriggerUrl
    ? detectedQuickSourceUrl
    : null;
  useEffect(() => {
    if (!showPriority) return;
    if (fieldPolicy.priority === 'optional' && (priority === '' || !allowedPriorities.includes(priority))) {
      setPriority(defaultPriorityForAllowed(allowedPriorities));
    }
  }, [showPriority, fieldPolicy.priority, priority, allowedPriorities]);
  const priorityDirty = showPriority && priority !== priorityInitial;
  const noteDirty = showNote && Boolean(note.trim());
  const boothMetaDirty = Boolean(
    (fillState.canFillBoothName && draftBoothName.trim())
    || (fillState.canFillBoothInfoUrl && draftBoothInfoUrl.trim())
    || (fillState.canFillCatalogImages && pendingCatalogFiles.length > 0),
  );
  const productsDirty = products.length > 1 || products.some(product => {
    if (product.name.trim()) return true;
    if (normalizeDigits(product.quantity) !== '1') return true;
    if (showRef && normalizeDigits(product.price)) return true;
    if (showMax && normalizeDigits(product.cap)) return true;
    return (product.croppedImages?.length ?? 0) > 0;
  });
  const dirty = productsDirty || priorityDirty || noteDirty || demandImages.length > 0 || boothMetaDirty;

  function setAttempt(next: PortalAddAttempt | undefined) {
    attempt.current = next;
    const current = sessions.current.get(sessionKey);
    if (current) current.attempt = next;
  }

  function setSessionSubmitting(next: boolean) {
    submitting.current = next;
    const current = sessions.current.get(sessionKey);
    if (current) current.submitting = next;
  }

  const boothValue = field.value;
  const selectedBoothId = field.booth?.id;
  const selectedPartnerId = field.joined?.right.id;
  const storedSession = useRef(false);
  useEffect(() => {
    // The owner can discard a session while the form stays mounted. Do not carry
    // the previous order's note, images or retry identity into a new demand.
    if (storedSession.current && !sessions.current.has(sessionKey) && !submitting.current) {
      setNote('');
      setPriority(priorityInitial);
      setDemandImages([]);
      setProducts([blankProduct(nextId.current++)]);
      clearPendingBoothMetadata();
      setAttempt(undefined);
      setError('');
      setFeedback('');
    }
    storedSession.current = true;
  });
  useEffect(() => {
    sessions.current.set(sessionKey, {
      day,
      hallId,
      boothValue,
      feedback,
      feedbackTone,
      boothId: selectedBoothId,
      partnerId: selectedPartnerId,
      draftBoothName,
      draftBoothInfoUrl,
      pendingCatalogFiles,
      priority,
      note,
      demandImages,
      products,
      nextId: nextId.current,
      error,
      submitting: submitting.current || transitioning,
      attempt: attempt.current,
    });
  }, [sessions, sessionKey, day, hallId, boothValue, selectedBoothId, selectedPartnerId, draftBoothName, draftBoothInfoUrl, pendingCatalogFiles, priority, note, products, demandImages, error, feedback, feedbackTone, transitioning]);

  // Follow the only remaining hall after a refresh or day change. A booth typed for a different hall is
  // cleared, because the same code can exist in the new hall and would silently point at the wrong booth.
  useEffect(() => {
    if (locked || halls.length !== 1 || hallId === halls[0].id) return;
    setHallId(halls[0].id);
    if (hallId) {
      field.reset();
      clearPendingBoothMetadata();
    }
  }, [halls, hallId, locked]);

  useEffect(() => { dirtyReporter.current(dirty); }, [dirty]);
  useEffect(() => () => {
    request.current?.abort();
  }, []);

  function clearPendingBoothMetadata() {
    revokeLocalImages(pendingCatalogFiles);
    setDraftBoothName('');
    setDraftBoothInfoUrl('');
    setPendingCatalogFiles([]);
    setCatalogFileError('');
  }

  function selectDay(value: string) {
    const next = value === noDay ? null : value;
    if (next === day) return;
    const nextHalls = catalog.byDay.get(next) ?? [];
    setDay(next);
    setHallId(nextHalls.length === 1 ? nextHalls[0].id : '');
    field.reset();
    clearPendingBoothMetadata();
    setError('');
  }

  function selectHall(id: string) {
    setHallId(id);
    field.reset();
    clearPendingBoothMetadata();
    setError('');
  }

  function updateProduct(id: number, changes: Partial<ProductDraft>) {
    setProducts(previous => previous.map(product => product.id === id ? { ...product, ...changes } : product));
    setError('');
  }

  function removeProduct(productId: number) {
    const targetProduct = products.find(item => item.id === productId);
    revokeLocalImages(targetProduct?.croppedImages);
    setProducts(previous => previous.filter(item => item.id !== productId));
    setError('');
  }

  function removeProductCroppedImage(productId: number, imageId: number) {
    const targetProduct = products.find(item => item.id === productId);
    const targetImg = targetProduct?.croppedImages?.find(img => img.id === imageId);
    if (targetImg) revokeLocalImages([targetImg]);
    setProducts(previous => previous.map(item => (
      item.id === productId
        ? { ...item, croppedImages: (item.croppedImages ?? []).filter(img => img.id !== imageId) }
        : item
    )));
    setError('');
  }

  function addPendingCatalogFiles(files: File[]) {
    if (!files.length || formLocked || !fillState.canFillCatalogImages) return;
    const remaining = CUSTOMER_PORTAL_MAX_CATALOG_IMAGES - pendingCatalogFiles.length;
    if (remaining <= 0) {
      setCatalogFileError(t('errCatalogMaxReached', { max: CUSTOMER_PORTAL_MAX_CATALOG_IMAGES }));
      return;
    }
    if (files.length > remaining) {
      setCatalogFileError(t('errCatalogMaxRemaining', { max: CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, remaining }));
      return;
    }
    try {
      files.forEach(checkDemandImageInput);
    } catch (cause) {
      setCatalogFileError(cause instanceof Error ? cause.message : t('errInvalidImageFile'));
      return;
    }
    files.forEach(file => { void precompressCustomerPortalDemandImage(file, 'catalog'); });
    setCatalogFileError('');
    setError('');
    const staged: LocalCatalogDraft[] = files.map(file => ({
      id: nextId.current++,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setPendingCatalogFiles(previous => [...previous, ...staged]);
  }

  function removePendingCatalogFile(imageId: number) {
    const targetImg = pendingCatalogFiles.find(img => img.id === imageId);
    if (targetImg) revokeLocalImages([targetImg]);
    setPendingCatalogFiles(previous => previous.filter(img => img.id !== imageId));
    setCatalogFileError('');
  }

  return {
    formId, shell, mobileSheet, boothInput, catalogFileInput, feedback, setFeedback, usableHalls,
    dayOptions, day, setDay, halls, hallId, setHallId, hall, field, priority, setPriority, note, setNote,
    demandImages, setDemandImages, draftBoothName, setDraftBoothName, draftBoothInfoUrl,
    setDraftBoothInfoUrl, pendingCatalogFiles, setPendingCatalogFiles, catalogFileError,
    setCatalogFileError, aiInitialUrl, setAiInitialUrl, aiAutoOpenKey, setAiAutoOpenKey, aiExpanded,
    setAiExpanded, aiHasDraft, setAiHasDraft, dismissedTriggerUrl, setDismissedTriggerUrl, setUploading,
    products, setProducts, onAiProductsMerged, setBusy, error, setError, nextId, submitting, locked, formLocked, request,
    attempt, dirtyReporter, selected, showRef, showMax, showPriority, showNote, fillState, aiScope,
    aiBoothContext, quickTriggerUrl, setAttempt, setSessionSubmitting, clearPendingBoothMetadata,
    selectDay, selectHall, updateProduct, removeProduct, removeProductCroppedImage, addPendingCatalogFiles,
    removePendingCatalogFile, feedbackTone, setFeedbackTone,
    hasScopeRestriction: hasPortalScopeRestriction({ allowedEventDays, allowedHalls }), autoScope,
    canDirectSubmitAi,
  };
}

export type AddDemandDraft = ReturnType<typeof useAddDemandDraft>;
