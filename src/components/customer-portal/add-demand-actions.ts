import {
  CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, CustomerPortalOverlapError, CustomerPortalPolicyError,
  CustomerPortalReadOnlyError, CustomerPortalQuotaError, precompressCustomerPortalDemandImage,
} from '../../lib/customer-portal.ts';
import { portalCatalogIndex } from '../../lib/customer-portal/portal-booth-dictionary-cache.ts';
import { checkDemandImageInput } from '../../lib/field-task-location.ts';
import {
  aiSwitchLabel, buildPortalProductsFromAi, mergePortalAiProducts, mergeBoothNoticeIntoNote, mergePurchaseLimitsIntoOrderNote,
  resolveCatalogBoothStateForAi, resolveEntryTargetLocationFromAi, finalizePortalSubmissionDraft,
  isAiLocationAllowed, matchActivityHallByName, preparePortalSubmissionWithUploads, resolveAiEntryWithDayLoading,
} from '../../lib/tweet-ai-entry-adapters.ts';
import type { TweetAiApplyPayload } from '../TweetAiAutofillPanel.tsx';
import { isAbortError } from '../tweet-ai/autofill-model.ts';
import {
  type LocalCatalogDraft, type AddDemandFormProps, MAX_PRODUCTS, revokeLocalImages, validatePortalOrder,
} from './portal-model.ts';
import {
  detectPortalAiScopeMismatch, formatPortalScopeSummaryText,
  type PortalAiScopeMismatch, type PortalScopeRestriction,
} from './portal-scope.ts';
import type { AddDemandDraft } from './useAddDemandDraft.ts';
import { defaultPriorityForAllowed, type DemandPriority } from '../../domain/priority.ts';
import type { FormEvent } from 'react';
import { operationId } from '../../lib/id.ts';
import { nextPortalAddDraft } from '../../lib/customer-portal-mobile.ts';
import { getLocale, type SupportedLocale } from '../../i18n/index.ts';
import { getPortalTranslator, portalDayLabel } from '../../i18n/portal.ts';

/** Distinguish incomplete or ambiguous matches from a confirmed scope violation. */
function findAiScopeMismatch(
  scope: PortalScopeRestriction,
  state: AddDemandDraft,
  payload: TweetAiApplyPayload,
  resolved: ReturnType<typeof resolveEntryTargetLocationFromAi>,
  openHalls: Parameters<typeof resolveCatalogBoothStateForAi>[0],
): PortalAiScopeMismatch | null {
  // Use the same numeric boundaries here and in the locator, even for an unmatched code.
  const named = matchActivityHallByName(scope.allowedHalls ?? [], payload.hallName);
  const mismatch = detectPortalAiScopeMismatch({
    scope, payload: !payload.hallId && named.length ? { ...payload, hallName: named[0].name } : payload,
    matched: resolved.matched, lockedDayBlocked: resolved.lockedDayBlocked,
    usableHallIds: state.usableHalls.map(hall => hall.id),
  });
  if (mismatch?.kind !== 'day_out_of_scope' && !payload.hallId && payload.hallName?.trim()
    && scope.allowedHalls && !named.length) {
    return { kind: 'hall_out_of_scope', detectedHall: payload.hallName };
  }
  if (mismatch?.kind === 'booth_out_of_scope') {
    const boothMayBeOpen = openHalls.some(hall => {
      if (hall.boothsLoaded === false) return true;
      const hit = resolveCatalogBoothStateForAi([hall], { eventDay: null, hallId: null, boothCode: mismatch.detectedBoothCode });
      return Boolean(hit && (hit.matched || (hit.candidates?.length ?? 0) > 0));
    });
    return boothMayBeOpen ? null : mismatch;
  }
  if (mismatch?.kind === 'general_out_of_scope') {
    const locationIsOpen = resolved.day !== null || resolved.hallId !== null
      || (!payload.eventDay && matchActivityHallByName(state.usableHalls, payload.hallName).length > 0);
    return locationIsOpen ? null : mismatch;
  }
  return mismatch;
}

function aiScopeNotice(
  mismatch: PortalAiScopeMismatch, scope: PortalScopeRestriction, days: readonly string[], locale: SupportedLocale,
  displayCode: (code: string) => string,
): string {
  const t = getPortalTranslator(locale);
  const scopeText = formatPortalScopeSummaryText(scope, days, locale);
  switch (mismatch.kind) {
    case 'day_out_of_scope':
      return t('aiScopeDayOutOfRangeNotice', { day: portalDayLabel(mismatch.detectedDay, days, locale), scope: scopeText });
    case 'hall_out_of_scope':
      return t('aiScopeHallOutOfRangeNotice', { hall: mismatch.detectedHall, scope: scopeText });
    case 'booth_out_of_scope':
      return t('aiScopeBoothOutOfRangeNotice', { code: displayCode(mismatch.detectedBoothCode), scope: scopeText });
    case 'general_out_of_scope':
      return t('aiScopeUnmatchedGeneralNotice', { scope: scopeText });
  }
}

async function resolvePortalAiTarget(props: AddDemandFormProps, state: AddDemandDraft, payload: TweetAiApplyPayload) {
  const { field, hall, day } = state;
  const preserve = !payload.boothCode?.trim() && !payload.boothMatch?.matched
    && isAiLocationAllowed(payload, props) && !props.frozenDays.includes(payload.eventDay)
    && Boolean(field.booth && !field.locationError && hall);
  const target = preserve && hall
    ? { ...payload, eventDay: day, hallId: hall.id, hallName: hall.name, boothCode: field.code, boothMatch: null }
    : payload;
  const verifiedDay = target.boothMatch?.matched && isAiLocationAllowed(target.boothMatch, props)
    ? target.boothMatch.eventDay : null;
  const options = { lockedDays: props.frozenDays, allowedEventDays: props.allowedEventDays, allowedHalls: props.allowedHalls };
  return resolveAiEntryWithDayLoading(target, {
    ...options, preserve, targetDay: target.eventDay ?? verifiedDay ?? day, ensureDayLoaded: props.actions.ensureDayLoaded,
  }, fresh => {
    const catalog = fresh ? portalCatalogIndex(fresh, props.frozenDays) : props.catalog;
    const portalCatalog = catalog.forAi(target.boothCode, target.boothMatch?.boothId, target.boothMatch?.joinedBoothId);
    const resolved = resolveEntryTargetLocationFromAi(portalCatalog.halls, target, { ...options, portalCatalog });
    return { target, preserve, catalog, halls: catalog.usable, portalCatalog, resolved };
  });
}

export async function applyPortalDemandAi(
  props: AddDemandFormProps, state: AddDemandDraft, payload: TweetAiApplyPayload,
  displayCode = (code: string) => code,
): Promise<void> {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const { effectiveAi } = props;
  const {
    setFeedback, dayOptions, day, setDay, hallId, setHallId, field, setNote, setDraftBoothName,
    setDraftBoothInfoUrl, pendingCatalogFiles, setPendingCatalogFiles, setCatalogFileError, onAiProductsMerged,
    setProducts, setError, nextId, showRef, showNote, fillState,
  } = state;
  setError('');
  setCatalogFileError('');
  const notices: string[] = [];
  const { catalog, portalCatalog, resolved, preserve } = await resolvePortalAiTarget(props, state, payload);
  const scope: PortalScopeRestriction = { allowedEventDays: props.allowedEventDays, allowedHalls: props.allowedHalls };
  const scopeMismatch = !preserve && !resolved.matched && !resolved.lockedDayBlocked
    ? findAiScopeMismatch(scope, state, payload, resolved, portalCatalog.halls) : null;
  if (scopeMismatch) notices.push(aiScopeNotice(scopeMismatch, scope, props.days, locale, displayCode));
  if (scopeMismatch?.kind === 'day_out_of_scope' || scopeMismatch?.kind === 'hall_out_of_scope' || resolved.lockedDayBlocked) {
    // Keep the existing draft intact. Merging just the items would silently target the previous booth.
    state.setFeedbackTone('warn');
    setFeedback(resolved.lockedDayBlocked ? t('aiLockedDayNotice') : notices.join(' '));
    return;
  }
  state.setFeedbackTone(scopeMismatch ? 'warn' : 'info');

  let targetExistingName: string | null = fillState.existingBoothName;
  let targetExistingUrl: string | null = fillState.existingBoothInfoUrl;
  let targetHasCatalogImages = fillState.hasCatalogImages;
  let targetChanged = false;

  if (resolved.matched && resolved.hallId && resolved.boothCode) {
    if (resolved.autoSwitchedHall) {
      notices.push(t('aiAutoSwitchedHallNotice', { hall: aiSwitchLabel(resolved, day) }));
    }
    targetChanged = !preserve && (
      resolved.boothId !== (field.booth?.id ?? null)
      || (resolved.partnerBoothId ?? null) !== (field.joined?.right.id ?? null)
      || resolved.hallId !== hallId
      || resolved.day !== day
    );
    if (targetChanged) {
      setDay(resolved.day);
      setHallId(resolved.hallId);
      field.reset(resolved.boothCode);
    }
    targetExistingName = resolved.existingBoothName;
    targetExistingUrl = resolved.existingBoothInfoUrl;
    targetHasCatalogImages = resolved.hasCatalogImages;
  } else if (!preserve) {
    if (resolved.hallId) {
      targetChanged = resolved.hallId !== hallId || resolved.day !== day || Boolean(field.booth);
      setDay(resolved.day);
      setHallId(resolved.hallId);
      // Never carry an out-of-scope code into an open hall, where it could match a different booth.
      field.reset(scopeMismatch ? '' : resolved.boothCode ?? '');
      if (payload.boothCode && !scopeMismatch) notices.push(t('aiCheckBoothCodeNotice', { code: displayCode(payload.boothCode) }));
    } else if (resolved.day !== null && dayOptions.includes(resolved.day)) {
      const nextHalls = catalog.byDay.get(resolved.day) ?? [];
      const nextHallId = nextHalls.length === 1 ? nextHalls[0].id : '';
      targetChanged = resolved.day !== day || nextHallId !== hallId || Boolean(field.booth);
      setDay(resolved.day);
      setHallId(nextHallId);
      field.reset();
      if (payload.boothCode && !scopeMismatch) notices.push(t('aiSelectHallBoothNotice', { code: displayCode(payload.boothCode) }));
    } else if (payload.boothCode && !scopeMismatch) {
      notices.push(t('aiBoothUnmatchedNotice', { code: displayCode(payload.boothCode) }));
    }
  }

  // Strictly fill-if-empty for booth metadata; preserve manually staged fields on the same booth when AI omits them.
  const nextAiCircleName = payload.circleName?.trim() ?? '';
  const nextAiBoothUrl = payload.boothInfoUrl?.trim() ?? '';
  if (targetExistingName?.trim()) {
    setDraftBoothName('');
  } else if (nextAiCircleName) {
    setDraftBoothName(nextAiCircleName);
  } else if (targetChanged) {
    setDraftBoothName('');
  }

  if (targetExistingUrl?.trim()) {
    setDraftBoothInfoUrl('');
  } else if (nextAiBoothUrl) {
    setDraftBoothInfoUrl(nextAiBoothUrl);
  } else if (targetChanged) {
    setDraftBoothInfoUrl('');
  }

  const canStageAiCatalog = effectiveAi.allowCatalogImageUpload
    && !targetHasCatalogImages
    && payload.uploadCatalogImages
    && payload.catalogImageFiles.length > 0;
  if (canStageAiCatalog) {
    revokeLocalImages(pendingCatalogFiles);
    const stagedCatalog: LocalCatalogDraft[] = [];
    for (const file of payload.catalogImageFiles) {
      if (stagedCatalog.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES) break;
      try {
        checkDemandImageInput(file);
        void precompressCustomerPortalDemandImage(file, 'catalog');
        stagedCatalog.push({ id: nextId.current++, file, previewUrl: URL.createObjectURL(file) });
      } catch {
        // Skip invalid files safely.
      }
    }
    setPendingCatalogFiles(stagedCatalog);
  } else if (!effectiveAi.allowCatalogImageUpload || targetHasCatalogImages || targetChanged) {
    revokeLocalImages(pendingCatalogFiles);
    setPendingCatalogFiles([]);
  }

  if (payload.products.length > 0) {
    const { products: incoming, truncatedCount } = buildPortalProductsFromAi([], payload.products, {
      showRef, allocateId: () => nextId.current++, createPreviewUrl: file => URL.createObjectURL(file), maxProducts: MAX_PRODUCTS,
    });
    onAiProductsMerged.current = rows => {
      const accepted = new Set(rows);
      for (const row of incoming) {
        if (!accepted.has(row)) revokeLocalImages(row.croppedImages ?? []);
        else for (const img of row.croppedImages ?? []) void precompressCustomerPortalDemandImage(img.file, 'add');
      }
      if (truncatedCount || incoming.some(row => !accepted.has(row))) {
        setFeedback([...notices, t('aiProductsTruncatedNotice', { max: MAX_PRODUCTS, count: rows.length })].join(' '));
      }
    };
    setProducts(previous => mergePortalAiProducts(previous, incoming, MAX_PRODUCTS));
  }

  if (showNote && (payload.boothNotice?.trim() || payload.products.length > 0)) {
    setNote(previous => {
      const withNotice = mergeBoothNoticeIntoNote(previous, payload.boothNotice);
      return payload.products.length > 0
        ? mergePurchaseLimitsIntoOrderNote(withNotice, payload.products)
        : withNotice;
    });
  }

  setFeedback(notices.length ? notices.join(' ') : t('aiAppliedFeedback'));
}

type PortalOrder = Omit<Parameters<typeof preparePortalSubmissionWithUploads>[0],
  'uploadDemandImage' | 'draft' | 'signal' | 'sharedDemandImages'>;

/** Keep the same operation and prepared uploads on an uncertain network result, for either submit path. */
async function sendPortalOrder(
  props: AddDemandFormProps, state: AddDemandDraft, signal: AbortSignal, order: PortalOrder,
  draftKey: string, aiFiles?: readonly File[],
) {
  const { draft, actions } = props;
  const { attempt, setAttempt, demandImages } = state;
  const previous = attempt.current;
  const reuse = previous?.draftKey === draftKey && previous.aiFiles?.length === aiFiles?.length
    && (!aiFiles || aiFiles.every((file, i) => previous.aiFiles?.[i] === file)) ? previous : undefined;
  if (previous && !reuse) {
    draft.retain(demandImages);
    setAttempt(undefined);
  }
  let dispatched = false;
  try {
    const prepared = reuse?.prepared ?? await preparePortalSubmissionWithUploads({
      ...order, sharedDemandImages: demandImages, uploadDemandImage: actions.uploadDemandImage, draft, signal,
    });
    signal.throwIfAborted();
    const payload = JSON.stringify(prepared.submission);
    const id = reuse?.payload === payload ? reuse.id : operationId();
    setAttempt({ draftKey, payload, id, prepared, aiFiles });
    dispatched = true;
    const result = await actions.add(prepared.submission, id, signal);
    const { catalogSkippedAlreadyExists } = finalizePortalSubmissionDraft({
      draft, sharedDemandImages: demandImages, prepared, result,
    });
    return { result, catalogSkippedAlreadyExists };
  } catch (cause) {
    if (!dispatched || cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError
      || cause instanceof CustomerPortalPolicyError || cause instanceof CustomerPortalAccessError
      || cause instanceof CustomerPortalReadOnlyError || cause instanceof CustomerPortalOverlapError
      || cause instanceof CustomerPortalQuotaError) {
      draft.retain(demandImages);
      setAttempt(undefined);
    }
    throw cause;
  }
}

export async function directSubmitPortalDemandAi(
  props: AddDemandFormProps, state: AddDemandDraft, payload: TweetAiApplyPayload,
): Promise<boolean> {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const { fieldPolicy, allowedPriorities, frozenDays } = props;
  const { showNote, showPriority, priority, request, setSessionSubmitting, setBusy } = state;
  const controller = new AbortController();
  let succeeded = false;
  try {
    if (!fieldPolicy.allowAdd) throw new CustomerPortalPolicyError();
    if (state.formLocked || state.submitting.current) throw new Error(t('errCheckInput'));
    request.current = controller;
    setSessionSubmitting(true);
    setBusy(true);
    const { target, catalog, portalCatalog, resolved } = await resolvePortalAiTarget(props, state, payload);
    controller.signal.throwIfAborted();
    if (resolved.lockedDayBlocked || frozenDays.includes(resolved.day)) throw new Error(t('aiLockedDayNotice'));
    if (!resolved.matched || !resolved.boothId || !resolved.hallId || !portalCatalog.canAdd
      || !catalog.usableHall(resolved.hallId, resolved.day)
      || resolved.autoSwitchedHall || (target.hallId && target.hallId !== resolved.hallId)
      || (target.eventDay !== null && target.eventDay !== resolved.day)) {
      throw new Error(t('errSelectBoothFromMap'));
    }
    const note = showNote
      ? mergePurchaseLimitsIntoOrderNote(mergeBoothNoticeIntoNote(state.note, payload.boothNotice), payload.products).trim()
      : '';
    const items = validatePortalOrder(props, state, note, payload.products.map(product => ({
      name: product.name, quantity: String(product.quantity), price: String(product.referenceUnitPriceMinor ?? ''), cap: '',
      croppedFiles: product.croppedImageFile ? [product.croppedImageFile] : [],
    })));
    const effectivePriority = priority && allowedPriorities.includes(priority) ? priority : defaultPriorityForAllowed(allowedPriorities);
    const order = {
      boothId: resolved.boothId, joinedBoothId: resolved.partnerBoothId ?? undefined,
      priority: showPriority ? effectivePriority : undefined,
      note: note || undefined, items,
      draftBoothName: payload.circleName?.trim() ?? '', draftBoothInfoUrl: payload.boothInfoUrl?.trim() ?? '',
    };
    // A poll after a lost response can hide catalog uploads that the server already committed.
    // Only the order and product crops identify a retry. Replay the original prepared submission.
    const draftKey = JSON.stringify({ direct: order, demandImages: state.demandImages });
    const files = items.flatMap(item => item.croppedFiles);
    const { result, catalogSkippedAlreadyExists } = await sendPortalOrder(props, state, controller.signal, {
      ...order,
      pendingCatalogFiles: payload.uploadCatalogImages ? payload.catalogImageFiles : [],
      canFillBoothName: !resolved.existingBoothName?.trim(),
      canFillBoothInfoUrl: !resolved.existingBoothInfoUrl?.trim(),
      canFillCatalogImages: props.effectiveAi.allowCatalogImageUpload && !resolved.hasCatalogImages,
    }, draftKey, files);
    succeeded = true;
    if (!controller.signal.aborted) {
      state.dirtyReporter.current(false);
      const suffix = catalogSkippedAlreadyExists ? t('addCatalogSkippedSuffix') : '';
      await props.onAdded(result.taskIds, t('addSuccess', { count: result.taskIds.length, suffix }));
      state.setAttempt(undefined);
    }
    return true;
  } catch (cause) {
    if (controller.signal.aborted || isAbortError(cause)) throw cause;
    throw new Error(props.actions.reportError(cause) || t('errCheckInput'), { cause });
  } finally {
    if (request.current === controller) {
      request.current = undefined;
      if (!succeeded) {
        setSessionSubmitting(false);
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
}

export async function submitPortalDemand(
  props: AddDemandFormProps,
  state: AddDemandDraft,
  event: FormEvent<HTMLFormElement>,
) {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const {
    sessionKey, sessions, fieldPolicy, allowedPriorities, actions, onAdded,
  } = props;
  const {
    boothInput, setFeedback, day, hallId, hall, field, priority, setPriority, note, setNote, demandImages,
    setDemandImages, draftBoothName, setDraftBoothName, draftBoothInfoUrl, setDraftBoothInfoUrl,
    pendingCatalogFiles, setPendingCatalogFiles, setCatalogFileError, products, setProducts, setBusy,
    setError, nextId, submitting, formLocked, request, dirtyReporter,
    showPriority, showNote, fillState, setAttempt, setSessionSubmitting,
  } = state;
  event.preventDefault();
  if (formLocked || submitting.current) return;
  const keepOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
  setFeedback('');
  state.setFeedbackTone('info');
  setError('');
  setCatalogFileError('');
  let validatedItems: ReturnType<typeof validatePortalOrder>;
  let targetBoothId: string;
  let targetJoinedBoothId: string | undefined;
  try {
    if (!hall) throw new Error(t('errSelectDayHall'));
    if (!field.booth) throw new Error(t('errSelectBoothFromMap'));
    if (field.locationError) throw new Error(field.locationError);
    targetBoothId = field.booth.id;
    targetJoinedBoothId = field.joined?.right.id;
    validatedItems = validatePortalOrder(props, state, note, products.map(product => ({
      ...product, croppedFiles: (product.croppedImages ?? []).map(img => img.file),
    })));
  } catch (cause) {
    setError(cause instanceof Error ? cause.message : t('errCheckInput'));
    return;
  }

  const controller = new AbortController();
  request.current = controller;
  submitting.current = true;
  setBusy(true);
  let rpcSucceeded = false;
  const effectivePriority = showPriority
    ? ((priority || defaultPriorityForAllowed(allowedPriorities)) as DemandPriority)
    : undefined;
  const effectiveNote = showNote && note.trim() ? note : undefined;
  // Build retry identity purely from user-controlled draft state (independent of server-refreshed fillState)
  // so reconnect snapshot refreshes after a committed-but-lost response still replay the exact operationId.
  const draftKey = JSON.stringify({
    boothId: targetBoothId,
    joinedBoothId: targetJoinedBoothId ?? null,
    priority: effectivePriority ?? null,
    note: effectiveNote ?? null,
    sharedDemandImages: demandImages,
    draftBoothName: draftBoothName.trim(),
    draftBoothInfoUrl: draftBoothInfoUrl.trim(),
    pendingCatalogIds: pendingCatalogFiles.map(img => img.id),
    items: validatedItems.map((item, idx) => ({
      name: item.name,
      quantity: item.quantity,
      referenceUnitPriceMinor: item.referenceUnitPriceMinor ?? null,
      maxUnitPriceMinor: item.maxUnitPriceMinor ?? null,
      croppedIds: (products[idx]?.croppedImages ?? []).map(img => img.id),
    })),
  });
  try {
    const { result, catalogSkippedAlreadyExists } = await sendPortalOrder(props, state, controller.signal, {
      boothId: targetBoothId,
      joinedBoothId: targetJoinedBoothId,
      priority: effectivePriority,
      note: effectiveNote,
      items: validatedItems,
      pendingCatalogFiles: fillState.canFillCatalogImages ? pendingCatalogFiles.map(img => img.file) : [],
      canFillBoothName: fillState.canFillBoothName,
      draftBoothName,
      canFillBoothInfoUrl: fillState.canFillBoothInfoUrl,
      draftBoothInfoUrl,
      canFillCatalogImages: fillState.canFillCatalogImages,
    }, draftKey);
    if (controller.signal.aborted) return;
    rpcSucceeded = true;
    const catalogSkipSuffix = catalogSkippedAlreadyExists ? t('addCatalogSkippedSuffix') : '';
    if (keepOpen) {
      revokeLocalImages(pendingCatalogFiles);
      for (const product of products) revokeLocalImages(product.croppedImages);
      const reset = nextPortalAddDraft(day, hallId, nextId.current++, fieldPolicy);
      const message = t('addContinueSuccess', { count: result.taskIds.length, suffix: catalogSkipSuffix });
      sessions.current.set(sessionKey, {
        ...reset,
        draftBoothName: '',
        draftBoothInfoUrl: '',
        pendingCatalogFiles: [],
        feedback: message,
        feedbackTone: 'info',
      });
      field.reset();
      setDraftBoothName('');
      setDraftBoothInfoUrl('');
      setPendingCatalogFiles([]);
      setProducts(reset.products);
      setNote(reset.note);
      setDemandImages(reset.demandImages);
      setPriority(reset.priority);
      setError(reset.error);
      setAttempt(reset.attempt);
      setSessionSubmitting(false);
      setBusy(false);
      dirtyReporter.current(reset.dirty);
      setFeedback(message);
      void onAdded(result.taskIds, message, { keepOpen: true });
      requestAnimationFrame(() => boothInput.current?.querySelector('input')?.focus());
      return;
    }
    setSessionSubmitting(true);
    dirtyReporter.current(false);
    await onAdded(result.taskIds, t('addSuccess', { count: result.taskIds.length, suffix: catalogSkipSuffix }));
    if (controller.signal.aborted) return;
    setAttempt(undefined);
  } catch (cause) {
    if (controller.signal.aborted) return;
    setError(actions.reportError(cause));
  } finally {
    if (request.current === controller) request.current = undefined;
    if (!rpcSucceeded) {
      setSessionSubmitting(false);
      if (!controller.signal.aborted) setBusy(false);
    }
  }
}
