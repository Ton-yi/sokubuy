import {
  CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, CustomerPortalOverlapError, CustomerPortalPolicyError,
  CustomerPortalReadOnlyError, precompressCustomerPortalDemandImage,
} from '../../lib/customer-portal.ts';
import { checkDemandImageInput } from '../../lib/field-task-location.ts';
import {
  buildPortalProductsFromAi, mergeBoothNoticeIntoNote, mergePurchaseLimitsIntoOrderNote,
  resolveCatalogBoothStateForAi, resolveEntryTargetLocationFromAi, finalizePortalSubmissionDraft,
  preparePortalSubmissionWithUploads,
} from '../../lib/tweet-ai-entry-adapters.ts';
import type { TweetAiApplyPayload } from '../TweetAiAutofillPanel.tsx';
import {
  type LocalCatalogDraft, type AddDemandFormProps, MAX_PRODUCTS, revokeLocalImages, parseAmount,
} from './portal-model.ts';
import {
  detectPortalAiScopeMismatch, formatPortalScopeSummaryText, matchesScopeHallName,
  type PortalAiScopeMismatch, type PortalScopeRestriction,
} from './portal-scope.ts';
import type { AddDemandDraft } from './useAddDemandDraft.ts';
import { defaultPriorityForAllowed, type DemandPriority } from '../../domain/priority.ts';
import type { FormEvent } from 'react';
import { operationId } from '../../lib/id.ts';
import { nextPortalAddDraft } from '../../lib/customer-portal-mobile.ts';
import { getLocale, type SupportedLocale } from '../../i18n/index.ts';
import { getPortalTranslator, portalDayLabel, portalFieldLabels } from '../../i18n/portal.ts';

/**
 * Scope mismatch for an unmatched AI result, minus the cases where the location is merely incomplete:
 * booth dictionaries still loading, a code found in several open halls, or an open day/hall without a booth.
 */
function findAiScopeMismatch(
  scope: PortalScopeRestriction,
  state: AddDemandDraft,
  payload: TweetAiApplyPayload,
  resolved: ReturnType<typeof resolveEntryTargetLocationFromAi>,
  openHalls: Parameters<typeof resolveCatalogBoothStateForAi>[0],
): PortalAiScopeMismatch | null {
  const mismatch = detectPortalAiScopeMismatch({
    scope,
    payload,
    matched: resolved.matched,
    lockedDayBlocked: Boolean(resolved.lockedDayBlocked),
    usableHallIds: state.usableHalls.map(hall => hall.id),
  });
  if (mismatch?.kind === 'booth_out_of_scope') {
    const boothMayBeOpen = openHalls.some(hall => hall.boothsLoaded === false || resolveCatalogBoothStateForAi(
      [hall], { eventDay: null, hallId: null, boothCode: mismatch.detectedBoothCode },
    ) !== null);
    return boothMayBeOpen ? null : mismatch;
  }
  if (mismatch?.kind === 'general_out_of_scope') {
    const locationIsOpen = resolved.day !== null || resolved.hallId !== null
      || (!payload.eventDay && state.usableHalls.some(hall => matchesScopeHallName(payload.hallName, hall)));
    return locationIsOpen ? null : mismatch;
  }
  return mismatch;
}

function aiScopeNotice(
  mismatch: PortalAiScopeMismatch,
  scope: PortalScopeRestriction,
  days: readonly string[],
  locale: SupportedLocale,
): string {
  const t = getPortalTranslator(locale);
  const scopeText = formatPortalScopeSummaryText(scope, days, locale);
  switch (mismatch.kind) {
    case 'day_out_of_scope':
      return t('aiScopeDayOutOfRangeNotice', { day: portalDayLabel(mismatch.detectedDay, days, locale), scope: scopeText });
    case 'hall_out_of_scope':
      return t('aiScopeHallOutOfRangeNotice', { hall: mismatch.detectedHall, scope: scopeText });
    case 'booth_out_of_scope':
      return t('aiScopeBoothOutOfRangeNotice', { code: mismatch.detectedBoothCode, scope: scopeText });
    case 'general_out_of_scope':
      return t('aiScopeUnmatchedGeneralNotice', { scope: scopeText });
  }
}

export function applyPortalDemandAi(
  props: AddDemandFormProps,
  state: AddDemandDraft,
  payload: TweetAiApplyPayload,
) {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const {
    catalog, effectiveAi, frozenDays,
  } = props;
  const {
    setFeedback, dayOptions, day, setDay, hallId, setHallId, field, setNote, setDraftBoothName,
    setDraftBoothInfoUrl, pendingCatalogFiles, setPendingCatalogFiles, setCatalogFileError, products,
    setProducts, setError, nextId, showRef, showNote, fillState,
  } = state;
  setError('');
  setCatalogFileError('');
  const notices: string[] = [];
  const portalCatalog = catalog.forAi(payload.boothCode, payload.boothMatch?.boothId, payload.boothMatch?.joinedBoothId);
  const resolved = resolveEntryTargetLocationFromAi(portalCatalog.halls, payload, {
    lockedDays: frozenDays,
    portalCatalog,
  });
  const scope: PortalScopeRestriction = { allowedEventDays: props.allowedEventDays, allowedHalls: props.allowedHalls };
  const scopeMismatch = !resolved.matched && !resolved.lockedDayBlocked
    ? findAiScopeMismatch(scope, state, payload, resolved, portalCatalog.halls) : null;
  if (scopeMismatch) notices.push(aiScopeNotice(scopeMismatch, scope, props.days, locale));
  state.setFeedbackTone(scopeMismatch ? 'warn' : 'info');

  let targetExistingName: string | null = fillState.existingBoothName;
  let targetExistingUrl: string | null = fillState.existingBoothInfoUrl;
  let targetHasCatalogImages = fillState.hasCatalogImages;
  let targetChanged = false;

  if (resolved.matched && resolved.hallId && resolved.boothCode) {
    targetChanged = (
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
  } else {
    if (resolved.lockedDayBlocked) {
      notices.push(t('aiLockedDayNotice'));
    } else if (resolved.hallId) {
      targetChanged = resolved.hallId !== hallId || resolved.day !== day || Boolean(field.booth);
      setDay(resolved.day);
      setHallId(resolved.hallId);
      // Never carry an out-of-scope code into an open hall, where it could match a different booth.
      field.reset(scopeMismatch ? '' : resolved.boothCode ?? '');
      if (payload.boothCode && !scopeMismatch) notices.push(t('aiCheckBoothCodeNotice', { code: payload.boothCode }));
    } else if (resolved.day !== null && dayOptions.includes(resolved.day)) {
      const nextHalls = catalog.byDay.get(resolved.day) ?? [];
      const nextHallId = nextHalls.length === 1 ? nextHalls[0].id : '';
      targetChanged = resolved.day !== day || nextHallId !== hallId || Boolean(field.booth);
      setDay(resolved.day);
      setHallId(nextHallId);
      field.reset();
      if (payload.boothCode && !scopeMismatch) notices.push(t('aiSelectHallBoothNotice', { code: payload.boothCode }));
    } else if (payload.boothCode && !scopeMismatch) {
      notices.push(t('aiBoothUnmatchedNotice', { code: payload.boothCode }));
    }
  }

  // Strictly fill-if-empty for booth metadata; preserve manually staged fields on the same booth when AI omits them.
  const nextAiCircleName = payload.circleName?.trim() ?? '';
  const nextAiBoothUrl = payload.boothInfoUrl?.trim() ?? '';
  if (targetExistingName) {
    setDraftBoothName('');
  } else if (nextAiCircleName) {
    setDraftBoothName(nextAiCircleName);
  } else if (targetChanged) {
    setDraftBoothName('');
  }

  if (targetExistingUrl) {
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
    const existingCroppedFiles = new Set(products.flatMap(item => (item.croppedImages ?? []).map(img => img.file)));
    const { products: nextProducts, truncatedCount } = buildPortalProductsFromAi(products, payload.products, {
      showRef,
      allocateId: () => nextId.current++,
      createPreviewUrl: file => URL.createObjectURL(file),
      maxProducts: MAX_PRODUCTS,
    });
    for (const item of nextProducts) {
      for (const img of item.croppedImages ?? []) {
        if (!existingCroppedFiles.has(img.file)) {
          void precompressCustomerPortalDemandImage(img.file, 'add');
        }
      }
    }
    if (truncatedCount > 0) {
      notices.push(t('aiProductsTruncatedNotice', { max: MAX_PRODUCTS, count: nextProducts.length }));
    }
    setProducts(nextProducts);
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

export async function directSubmitPortalDemandAi(
  props: AddDemandFormProps,
  state: AddDemandDraft,
  payload: TweetAiApplyPayload,
): Promise<boolean> {
  await applyPortalDemandAi(props, state, payload);
  return false;
}

export async function submitPortalDemand(
  props: AddDemandFormProps,
  state: AddDemandDraft,
  event: FormEvent<HTMLFormElement>,
) {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const fieldLabels = portalFieldLabels(locale);
  const {
    sessionKey, sessions, draft, fieldPolicy, allowedPriorities, actions, onAdded,
  } = props;
  const {
    boothInput, setFeedback, day, hallId, hall, field, priority, setPriority, note, setNote, demandImages,
    setDemandImages, draftBoothName, setDraftBoothName, draftBoothInfoUrl, setDraftBoothInfoUrl,
    pendingCatalogFiles, setPendingCatalogFiles, setCatalogFileError, products, setProducts, setBusy,
    setError, nextId, submitting, formLocked, request, attempt, dirtyReporter, showRef, showMax,
    showPriority, showNote, fillState, setAttempt, setSessionSubmitting,
  } = state;
  event.preventDefault();
  if (formLocked || submitting.current) return;
  const keepOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
  setFeedback('');
  state.setFeedbackTone('info');
  setError('');
  setCatalogFileError('');
  let validatedItems: {
    name: string;
    quantity: number;
    referenceUnitPriceMinor?: number | null;
    maxUnitPriceMinor?: number | null;
    croppedFiles: File[];
  }[];
  let targetBoothId: string;
  let targetJoinedBoothId: string | undefined;
  try {
    if (!hall) throw new Error(t('errSelectDayHall'));
    if (!field.booth) throw new Error(t('errSelectBoothFromMap'));
    if (field.locationError) throw new Error(field.locationError);
    if (showPriority && fieldPolicy.priority === 'required' && (!priority || !allowedPriorities.includes(priority))) {
      throw new Error(t('errRequiredSelectField', { field: fieldLabels.priority }));
    }
    if (showNote && fieldPolicy.note === 'required' && !note.trim()) {
      throw new Error(t('errRequiredField', { field: fieldLabels.note }));
    }
    targetBoothId = field.booth.id;
    targetJoinedBoothId = field.joined ? field.joined.right.id : undefined;
    validatedItems = products.map((product, index) => {
      const multi = products.length > 1;
      const itemIndex = index + 1;
      const fieldLabel = (field: string) => multi ? t('indexedFieldLabel', { index: itemIndex, field }) : field;
      const name = product.name.trim();
      if (!name) throw new Error(multi ? t('errIndexedItemNameRequired', { index: itemIndex }) : t('errItemNameRequired'));
      const quantity = parseAmount(product.quantity, fieldLabel(fieldLabels.quantity), 1, 1_000_000, locale);
      if (quantity == null) throw new Error(multi ? t('errIndexedItemQtyRequired', { index: itemIndex }) : t('errItemQtyRequired'));
      const item: {
        name: string;
        quantity: number;
        referenceUnitPriceMinor?: number | null;
        maxUnitPriceMinor?: number | null;
        croppedFiles: File[];
      } = {
        name,
        quantity,
        croppedFiles: (product.croppedImages ?? []).map(img => img.file),
      };
      if (showRef) {
        const ref = parseAmount(product.price, fieldLabel(fieldLabels.reference), 0, Number.MAX_SAFE_INTEGER, locale);
        if (fieldPolicy.referenceUnitPriceMinor === 'required' && ref == null) {
          throw new Error(multi ? t('errIndexedItemRefRequired', { index: itemIndex }) : t('errItemRefRequired'));
        }
        item.referenceUnitPriceMinor = ref;
      }
      if (showMax) {
        const cap = parseAmount(product.cap, fieldLabel(fieldLabels.max), 0, Number.MAX_SAFE_INTEGER, locale);
        if (fieldPolicy.maxUnitPriceMinor === 'required' && cap == null) {
          throw new Error(multi ? t('errIndexedItemCapRequired', { index: itemIndex }) : t('errItemCapRequired'));
        }
        item.maxUnitPriceMinor = cap;
      }
      return item;
    });
  } catch (cause) {
    setError(cause instanceof Error ? cause.message : t('errCheckInput'));
    return;
  }

  const controller = new AbortController();
  request.current = controller;
  submitting.current = true;
  setBusy(true);
  let rpcSucceeded = false;
  let rpcDispatched = false;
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
  const reusableAttempt = attempt.current?.draftKey === draftKey ? attempt.current : undefined;
  if (attempt.current && !reusableAttempt) {
    // Draft changed since a previous uncertain attempt: discard any unreferenced staged uploads before rebuilding.
    draft.retain(demandImages);
    setAttempt(undefined);
  }
  try {
    const prepared = reusableAttempt?.prepared ?? await preparePortalSubmissionWithUploads({
      boothId: targetBoothId,
      joinedBoothId: targetJoinedBoothId,
      priority: effectivePriority,
      note: effectiveNote,
      sharedDemandImages: demandImages,
      items: validatedItems,
      pendingCatalogFiles: fillState.canFillCatalogImages ? pendingCatalogFiles.map(img => img.file) : [],
      canFillBoothName: fillState.canFillBoothName,
      draftBoothName,
      canFillBoothInfoUrl: fillState.canFillBoothInfoUrl,
      draftBoothInfoUrl,
      canFillCatalogImages: fillState.canFillCatalogImages,
      uploadDemandImage: actions.uploadDemandImage,
      draft,
      signal: controller.signal,
    });
    const payload = JSON.stringify(prepared.submission);
    const id = reusableAttempt && reusableAttempt.payload === payload ? reusableAttempt.id : operationId();
    setAttempt({ draftKey, payload, id, prepared });
    rpcDispatched = true;
    const result = await actions.add(prepared.submission, id, controller.signal);
    const { catalogSkippedAlreadyExists } = finalizePortalSubmissionDraft({
      draft,
      sharedDemandImages: demandImages,
      prepared,
      result,
    });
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
    const confirmedRejection =
      cause instanceof CustomerPortalConflictError ||
      cause instanceof CustomerPortalLockedError ||
      cause instanceof CustomerPortalPolicyError ||
      cause instanceof CustomerPortalAccessError ||
      cause instanceof CustomerPortalReadOnlyError ||
      cause instanceof CustomerPortalOverlapError;
    if (!rpcDispatched || confirmedRejection) {
      // Reclaim newly uploaded files only when the RPC never ran or returned a definitive rejection;
      // preserve prepared paths & operationId across ambiguous timeouts/network drops so retry replays idempotently.
      draft.retain(demandImages);
      setAttempt(undefined);
    }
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
