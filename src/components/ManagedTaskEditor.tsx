import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { type EventPriorityMode } from '../domain/priority.ts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import {
  BoothManagementConflictError, assertUnmappedOrderRevision, createBoothManagementWriter, productPresetChanged, shouldRunUnmappedOrderEditStep,
  type BoothManagementDraft, type BoothManagementItem, type ManagedTaskSaveMeta,
} from '../lib/booth-management.ts';
import { mergeBoothExistingProducts, resolveBoothCatalogProducts } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { customerNameKey, sortCustomerCandidates } from '../lib/customer-selection-memory.ts';
import { classifyCustomerCandidateSource } from '../lib/team-customer-presets.ts';
import { taskCatalogImages } from '../lib/field-task-images.ts';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  catalogDemandImageOptions, checkDemandImageInput, createDemandImagePreparer, demandImagePath, ManagedTaskEditConflictError, MissingTaskImageError,
  precompressDemandImage, saveTaskLocation, uploadPreparedDemandImages,
  type ManagedTaskEditCommand,
} from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { evaluateBoothUrlDraft, resolveManagedTaskBoothKey, resolveManagedTaskSavePlan, selectDemandGroupSiblings } from '../lib/task-booth-shared.ts';
import { createTaskEntryWriter, TaskEntryConflictError, type TaskEntryCatalog, type TaskEntryHall } from '../lib/task-entry.ts';
import {
  filterAvailableCustomerCandidates, getProductSelectedCustomerCount, MAX_MULTI_CUSTOMERS,
  requiresSharedProductDeleteConfirm, summarizeCustomerSlot, summarizeMultiCustomerBooth,
  type EntryCustomerSlot, type SharedBoothProduct,
} from '../lib/task-entry-multi-customer.ts';
import {
  appendManagedExtraCustomer, appendManagedSharedProduct, buildManagedTaskEntryDraft, buildManagedTaskMultiCustomerState,
  managedTaskSubmitLabel, PRIMARY_CUSTOMER_SLOT_ID, PRIMARY_PRODUCT_ID, removeManagedExtraCustomer, removeManagedSharedProduct,
  type ManagedAppendedProduct,
} from '../lib/managed-task-multi-customer.ts';
import { summarizeTaskEntryProducts } from '../lib/task-entry-ux.ts';
import { loadManagedTasks, type ManagedTask, type TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import ManagedProductFields, { CustomerOrderNoteField, managedProductChanges, managedProductLocked, managedProductValues, managementImageValue, sameManagementPictures, type ManagedProductValues, type ManagementPicture } from './ManagedProductFields.tsx';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import { BoothCircleLinkField, BoothSharedNoteDrawer, type PendingCatalogImage } from './TaskBoothSharedFields.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import { ManagedTaskExtraCustomerSection } from './task-entry/ManagedTaskExtraCustomerSection.tsx';
import { MultiCustomerBoothSummary } from './task-entry/MultiCustomerBoothSummary.tsx';
import { MultiCustomerFocusBar } from './task-entry/MultiCustomerFocusBar.tsx';
import { useTasksMessages } from '../i18n/tasks.ts';
import './task-entry.css';

type Props = {
  priorityMode?: EventPriorityMode;
  requireTaskProducts?: boolean;
  scope: TaskManagementScope;
  task: ManagedTask;
  catalog?: TaskEntryCatalog;
  days: readonly string[];
  lockedDays?: readonly (string | null)[];
  disabled: boolean;
  soleBoothTask: boolean;
  boothTasks: readonly ManagedTask[];
  revision: string;
  onDelete: () => void;
  dayLabel: (day: string | null) => string;
  onSaved: (taskId: string, signal: AbortSignal, meta?: ManagedTaskSaveMeta) => Promise<void>;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onEnsureDayLoaded?: (day: string | null) => void;
};

type SaveStep = { label: string; run: (signal: AbortSignal) => Promise<void> };
type Attempt = { steps: SaveStep[]; completed: string[]; getMeta: () => ManagedTaskSaveMeta };
/** 同摊共享备注／品书图草稿，按摊位键分别缓存。 */
type BoothNoteDraft = { text?: string; removed?: readonly string[]; pending?: readonly PendingCatalogImage[]; hd?: boolean };

const noBooths = [] as const;
const noImages: readonly FieldDemandImage[] = [];
const maxCatalogImages = 10;
const maxAppended = 50;
const hallLabel = (hall: TaskEntryHall) => [hall.venueName, hall.name].filter(Boolean).join(' · ');
const catalogImageKey = (image: FieldDemandImage) => image.path || image.url;
const formatYen = (minor: number) => `¥${minor.toLocaleString('ja-JP')}`;

export default function ManagedTaskEditor({ priorityMode = 'three_tier', requireTaskProducts = true, scope, task, catalog, days, lockedDays, disabled, soleBoothTask, boothTasks, revision, onDelete, dayLabel, onSaved, onRefresh, onDirtyChange, onEnsureDayLoaded }: Props) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const [base, setBase] = useState(task);
  const { row, state } = base;
  const formRef = useRef<HTMLFormElement>(null);
  const mobileSheet = useMobileSheetHost(formRef);
  const circleId = useId();
  const notesId = useId();
  const sourceDay = row.eventDay ?? null;
  const sourceHall = catalog?.halls.find(hall => hall.day === sourceDay && (row.eventMapId
    ? hall.mapId === row.eventMapId : hall.name === row.hallName && hall.venueName === row.venueName));
  const [selectedDay, setSelectedDay] = useState<string | null>();
  const [selectedHall, setSelectedHall] = useState<string>();
  const [boothEdited, setBoothEdited] = useState(false);
  const day = selectedDay === undefined ? sourceDay : selectedDay;
  useEffect(() => {
    onEnsureDayLoaded?.(day);
  }, [catalog, day, onEnsureDayLoaded]);
  const halls = catalog?.halls.filter(hall => hall.day === day) ?? [];
  const hall = halls.find(item => item.id === (selectedHall ?? sourceHall?.id))
    ?? halls.find(item => item.name === row.hallName && item.venueName === row.venueName)
    ?? (day !== sourceDay && halls.length === 1 ? halls[0] : undefined);
  const booth = useTaskBoothInput(hall?.booths ?? noBooths, {
    code: row.boothCode,
    boothId: row.boothIsMapped === false ? undefined : row.joinedBoothIds?.[0] ?? row.eventBoothId,
    partnerId: row.joinedBoothIds?.[1],
  }, {
    ignoreIndependentBoothId: soleBoothTask && !row.joinedBoothIds ? row.eventBoothId : undefined,
    ignoreJoinedBoothId: soleBoothTask && row.joinedBoothIds ? row.eventBoothId : undefined,
  }, hall?.numbering);
  const [values, setValues] = useState(() => managedProductValues(row));
  const [customerName, setCustomerName] = useState(row.customerName);
  const [priority, setPriority] = useState(row.priority);
  const [note, setNote] = useState(row.note ?? '');
  const [noteImagesHd, setNoteImagesHd] = useState(false);
  const [noteImages, setNoteImages] = useState<ManagementPicture[]>(() => (row.orderNoteImages ?? []).map(managementImageValue));
  const [appended, setAppended] = useState<ManagedAppendedProduct[]>([]);
  const [extraCustomers, setExtraCustomers] = useState<EntryCustomerSlot[]>([]);
  const [focusedCustomerId, setFocusedCustomerId] = useState<number>(PRIMARY_CUSTOMER_SLOT_ID);
  const [openCaps, setOpenCaps] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmDeleteProductId, setConfirmDeleteProductId] = useState<number | null>(null);
  const extraCustomerInputRef = useRef<HTMLInputElement>(null);
  const [boothUrlDrafts, setBoothUrlDrafts] = useState<Record<string, string>>({});
  const [boothNoteDrafts, setBoothNoteDrafts] = useState<Record<string, BoothNoteDraft>>({});
  const [boothNoteExpanded, setBoothNoteExpanded] = useState(false);
  const [circleExpanded, setCircleExpanded] = useState(false);
  const [urlExpanded, setUrlExpanded] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const urlToastTimer = useRef<number>(undefined);
  const nextProduct = useRef(1);
  const nextCustomer = useRef(1);
  const nextExtraImage = useRef(1);
  const nextCatalogImage = useRef(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const inFlight = useRef<AbortController>(undefined);
  const attempt = useRef<Attempt>(undefined);
  const locked = !!(task.state.settlementFrozen || lockedDays?.includes(task.row.eventDay ?? null));
  const locationLocked = locked || !!task.state.settlementLocationLocked;
  const stale = conflict || task.state.version !== state.version || task.row.eventBoothId !== row.eventBoothId;
  const inputsDisabled = disabled || locked || busy || stale || !!attempt.current?.completed.length;
  const rowIsMapped = row.boothIsMapped !== false;
  const codeChanged = booth.value !== row.boothCode && booth.code !== row.boothCode;
  const hallChanged = !!hall && (sourceHall ? hall.id !== sourceHall.id : hall.name !== row.hallName || hall.venueName !== row.venueName);
  const locationChanged = day !== sourceDay || hallChanged || codeChanged || (boothEdited && !rowIsMapped && !!booth.booth);
  const nameChanged = booth.boothName !== undefined && booth.boothName !== booth.existingBoothName;
  const unmatchedDateOnly = day !== sourceDay && !hallChanged && !codeChanged && !row.joinedBoothIds && !booth.joined && !nameChanged;
  const targetDayLoading = Boolean(locationChanged && hall?.boothsLoaded === false);
  const needsMatch = (locationChanged || nameChanged) && !booth.booth && !unmatchedDateOnly;
  const locationError = targetDayLoading
    ? t('mteLoadingTargetDayBooths')
    : locationChanged || nameChanged ? booth.error || (needsMatch ? t('mteSelectTargetBooth') : '') : '';
  const targetLocked = locationChanged && !!lockedDays?.includes(day);
  const boothValid = Boolean(booth.booth && !booth.locationError);
  const targetBoothMapped = Boolean(booth.booth && !booth.locationError);
  const originalValues = managedProductValues(row);
  let patch: ReturnType<typeof managedProductChanges> = {};
  let invalid = '';
  try { patch = managedProductChanges(row, originalValues, values, requireTaskProducts, locale); }
  catch (cause) { invalid = cause instanceof Error ? cause.message : t('mteCheckProductData'); }
  const imagesChanged = !sameManagementPictures(noteImages, (row.orderNoteImages ?? []).map(managementImageValue));

  // ── 同单兄弟任务：客户与优先级须在同摊同单保持一致 ──
  const demandGroupSiblings = selectDemandGroupSiblings(base, boothTasks);
  const demandGroupLocked = managedProductLocked(task) || demandGroupSiblings.some(managedProductLocked);
  const priorityLocked = demandGroupLocked;
  const orderFieldsDisabledByBooth = locationChanged && !booth.booth && !unmatchedDateOnly;
  const customerLocked = demandGroupLocked || orderFieldsDisabledByBooth;
  const customerTyped = customerName !== row.customerName;
  const customerError = !customerLocked && customerTyped && !customerName.trim() ? t('mteEnterCustomerName') : '';
  const customerChanged = !customerLocked && customerName.trim() !== row.customerName.trim();
  const priorityChanged = priorityMode !== 'off' && !priorityLocked && priority !== row.priority;
  const orderChanged = customerChanged || priorityChanged || note !== (row.note ?? '') || imagesChanged;
  const productFieldsChanged = !!invalid || Object.keys(patch).length > 0;
  const productChanged = productFieldsChanged || locationChanged || nameChanged;

  // ── 同摊共享资料（链接／备注／品书图）：按当前活跃摊位键分别缓存 ──
  const activeBoothKey = resolveManagedTaskBoothKey({
    joinedBoothIds: row.joinedBoothIds,
    eventBoothId: row.eventBoothId,
    locationChanged,
    matchedJoinedIds: booth.joined ? [booth.joined.left.id, booth.joined.right.id] : undefined,
    matchedBoothId: booth.booth?.id,
  });
  const boothMetaEditable = locationChanged ? Boolean(booth.booth && !booth.locationError && !targetLocked) : rowIsMapped;
  const canEditBoothMeta = !disabled && !locked && boothMetaEditable;
  const boothMetaInputsDisabled = inputsDisabled || !boothMetaEditable;
  const supportsBoothInfoUrl = locationChanged
    ? Boolean(booth.booth && Object.hasOwn(booth.booth, 'boothInfoUrl'))
    : (Object.hasOwn(row, 'boothInfoUrl') || Boolean(booth.booth && Object.hasOwn(booth.booth, 'boothInfoUrl')));
  const urlDisabled = boothMetaInputsDisabled || !supportsBoothInfoUrl;
  const baselineBoothInfoUrl = !locationChanged ? (resolveBoothInfoUrl(row) ?? resolveBoothInfoUrl(booth.selected)) : resolveBoothInfoUrl(booth.selected);
  const baselineBoothNoteText = !locationChanged ? (row.boothTaskNote?.text ?? booth.selected?.note?.text ?? '') : (booth.selected?.note?.text ?? '');
  const baselineCatalogImages: readonly FieldDemandImage[] = !locationChanged
    ? taskCatalogImages(row)
    : (booth.selected?.catalogImages ?? booth.selected?.note?.images ?? noImages);
  const urlRaw = activeBoothKey ? boothUrlDrafts[activeBoothKey] : undefined;
  const boothUrlEval = urlRaw === undefined ? undefined : evaluateBoothUrlDraft(urlRaw, baselineBoothInfoUrl);
  const boothUrlError = canEditBoothMeta && supportsBoothInfoUrl && boothUrlEval && !boothUrlEval.valid ? t('burlInvalidUrl') : null;
  const boothInfoUrlChanged = canEditBoothMeta && supportsBoothInfoUrl && !!boothUrlEval?.valid && boothUrlEval.changed;
  const currentBoothInfoUrl = boothUrlEval ? (boothUrlEval.valid ? boothUrlEval.value : null) : baselineBoothInfoUrl;
  const noteDraft = activeBoothKey ? boothNoteDrafts[activeBoothKey] : undefined;
  const boothNoteText = noteDraft?.text ?? baselineBoothNoteText;
  const removedCatalogKeys = noteDraft?.removed ?? [];
  const keptCatalogImages = baselineCatalogImages.filter(image => !removedCatalogKeys.includes(catalogImageKey(image)));
  const pendingCatalogImages = noteDraft?.pending ?? [];
  const catalogImagesHd = noteDraft?.hd ?? true;
  const currentCatalogPictures: ManagementPicture[] = [...keptCatalogImages.map(managementImageValue), ...pendingCatalogImages.map(image => image.file)];
  const baselineCatalogPictures: ManagementPicture[] = baselineCatalogImages.map(managementImageValue);
  const boothNoteChanged = canEditBoothMeta && boothNoteText !== baselineBoothNoteText;
  const catalogImagesChanged = canEditBoothMeta && !sameManagementPictures(currentCatalogPictures, baselineCatalogPictures);
  const boothMetaChanged = boothInfoUrlChanged || boothNoteChanged || catalogImagesChanged;

  const multiCustomer = extraCustomers.length > 0;
  const primaryAppended = useMemo(() => appended.filter(item => item.checkedForPrimary), [appended]);
  const mcProducts = useMemo(() => buildManagedTaskMultiCustomerState({
    primaryCustomerName: '',
    primaryPriority: 'normal',
    primaryOrderNote: '',
    primaryProduct: values,
    appended,
    extraCustomers: [],
    focusedCustomerId: PRIMARY_CUSTOMER_SLOT_ID,
  }).products, [values, appended]);
  const mcState = useMemo(() => {
    const projected = buildManagedTaskMultiCustomerState({
      primaryCustomerName: customerName,
      primaryPriority: priority,
      primaryOrderNote: note,
      primaryProduct: values,
      appended,
      extraCustomers,
      focusedCustomerId,
    });
    return { ...projected, products: mcProducts };
  }, [mcProducts, customerName, priority, note, values, appended, extraCustomers, focusedCustomerId]);
  const customerSummaries = useMemo(
    () => (multiCustomer ? mcState.customers.map((c, idx) => summarizeCustomerSlot(mcState, c, idx, requireTaskProducts)) : []),
    [mcState, multiCustomer, requireTaskProducts],
  );
  const boothSummary = useMemo(
    () => (multiCustomer ? summarizeMultiCustomerBooth(mcState, priorityMode, requireTaskProducts) : null),
    [mcState, multiCustomer, priorityMode, requireTaskProducts],
  );
  const activeExtraSlot = focusedCustomerId === PRIMARY_CUSTOMER_SLOT_ID
    ? null
    : extraCustomers.find(c => c.id === focusedCustomerId) ?? null;
  const activeExtraSummary = activeExtraSlot
    ? customerSummaries.find(s => s.customerId === activeExtraSlot.id)
    : undefined;

  const hasEdits = productChanged || orderChanged || boothMetaChanged || Boolean(boothUrlError) || Boolean(customerError);
  const changed = hasEdits || primaryAppended.length > 0 || extraCustomers.length > 0;
  const canAppend = !!catalog?.canAdd && !!booth.booth && hall?.canAdd !== false && !targetLocked && !booth.error
    && (rowIsMapped || locationChanged);
  const boothExistingProducts = useMemo(() => {
    const targetCatalogItems = booth.booth && !booth.locationError
      ? (booth.selected?.existingProducts ?? resolveBoothCatalogProducts(catalog, {
        boothId: booth.booth.id,
        joinedBoothId: booth.joined?.left.joinedBooth?.id ?? booth.joined?.right.id,
      }))
      : resolveBoothCatalogProducts(catalog, { eventBoothId: row.eventBoothId });
    const siblingRows = locationChanged ? [] : boothTasks.map(item => item.row);
    return mergeBoothExistingProducts({
      catalogProducts: targetCatalogItems,
      rows: siblingRows,
    });
  }, [booth.booth, booth.locationError, booth.selected, booth.joined, catalog, row.eventBoothId, locationChanged, boothTasks]);
  const teamCustomerKeys = useMemo(
    () => new Set((catalog?.teamCustomers ?? []).map(customerNameKey).filter(Boolean)),
    [catalog?.teamCustomers],
  );
  const activeCustomerQuery = activeExtraSlot ? activeExtraSlot.customerName : customerName;
  const customerSuggestions = useMemo(() => {
    const query = activeCustomerQuery.trim().toLocaleLowerCase();
    const allNames = sortCustomerCandidates(catalog?.customers ?? [], new Map(), null, catalog?.teamCustomers);
    const available = multiCustomer
      ? filterAvailableCustomerCandidates(allNames, mcState.customers, mcState.focusedCustomerId)
      : allNames;
    const showSourceTag = teamCustomerKeys.size > 0;
    return (query ? available.filter(name => name.toLocaleLowerCase().includes(query)) : available)
      .slice(0, 50)
      .map(name => {
        if (!showSourceTag) return { key: name, label: name };
        const source = classifyCustomerCandidateSource(name, teamCustomerKeys);
        return source === 'event'
          ? { key: name, label: name, tag: t('teCustomerGroupEvent'), tagTone: 'event' as const }
          : { key: name, label: name, tag: t('teCustomerGroupTeam'), tagTone: 'team' as const };
      });
  }, [catalog?.customers, catalog?.teamCustomers, teamCustomerKeys, activeCustomerQuery, multiCustomer, mcState.customers, mcState.focusedCustomerId, t]);
  const customerIsNew = !!customerName.trim() && customerChanged
    && !(catalog?.customers ?? []).some(name => customerNameKey(name) === customerNameKey(customerName));
  const extraCustomerIsNew = Boolean(activeExtraSlot?.customerName.trim())
    && !(catalog?.customers ?? []).some(name => customerNameKey(name) === customerNameKey(activeExtraSlot!.customerName));
  const productSummary = summarizeTaskEntryProducts([values, ...primaryAppended].map(item => ({
    name: item.itemName, price: item.referencePrice, quantity: item.quantity,
  })));
  const showProductSummary = primaryAppended.length > 0 || productSummary.totalOverflow || productSummary.knownTotalMinor !== null;

  function addProduct() {
    clearAttempt();
    const next = appendManagedSharedProduct(appended, extraCustomers, mcState.focusedCustomerId, nextProduct.current++);
    setAppended(next.appended);
    setExtraCustomers(next.extraCustomers);
  }

  function handleAddCustomer() {
    clearAttempt();
    const next = appendManagedExtraCustomer(mcState, () => nextCustomer.current++, MAX_MULTI_CUSTOMERS);
    setExtraCustomers(next.extraCustomers);
    setFocusedCustomerId(next.focusedCustomerId);
    if (!mobileSheet.inSheet) requestAnimationFrame(() => extraCustomerInputRef.current?.focus());
  }

  function handleRemoveCustomer(targetId: number) {
    clearAttempt();
    const next = removeManagedExtraCustomer(extraCustomers, appended, mcState.focusedCustomerId, targetId);
    setExtraCustomers(next.extraCustomers);
    setAppended(next.appended);
    setFocusedCustomerId(next.focusedCustomerId);
    setOpenCaps(prev => {
      const prefix = `${targetId}:`;
      let mutated = false;
      const copy = new Set<string>();
      for (const key of prev) { if (key.startsWith(prefix)) mutated = true; else copy.add(key); }
      return mutated ? copy : prev;
    });
  }

  function updateExtraSlot(slotId: number, patch: Partial<Omit<EntryCustomerSlot, 'id' | 'selections'>>) {
    clearAttempt();
    setExtraCustomers(prev => prev.map(slot => (slot.id === slotId ? { ...slot, ...patch } : slot)));
  }

  function updateExtraSelection(slotId: number, productId: number, patch: Partial<{ checked: boolean; quantity: string; cap: string }>) {
    clearAttempt();
    setExtraCustomers(prev => prev.map(slot => (slot.id !== slotId ? slot : {
      ...slot,
      selections: {
        ...slot.selections,
        [productId]: { ...(slot.selections[productId] ?? { checked: false, quantity: '1', cap: '' }), ...patch },
      },
    })));
  }

  function updateSharedProductFromExtra(productId: number, patch: Partial<Omit<SharedBoothProduct, 'id'>>) {
    clearAttempt();
    const mapped: Partial<ManagedProductValues> = {
      ...(patch.name !== undefined ? { itemName: patch.name } : {}),
      ...(patch.price !== undefined ? { referencePrice: patch.price } : {}),
      ...(patch.productImagesHd !== undefined ? { productImagesHd: patch.productImagesHd } : {}),
    };
    if (productId === PRIMARY_PRODUCT_ID) {
      if (managedProductLocked(task)) return;
      setValues(prev => ({ ...prev, ...mapped }));
      return;
    }
    setAppended(items => items.map(item => (item.id === productId ? { ...item, ...mapped } : item)));
  }

  function addSharedProductImagesFromExtra(productId: number, files: File[]) {
    if (!files.length || inputsDisabled) return;
    const isPrimary = productId === PRIMARY_PRODUCT_ID;
    if (isPrimary && managedProductLocked(task)) return;
    const currentImages = isPrimary ? values.productImages : (appended.find(i => i.id === productId)?.productImages ?? []);
    const currentHd = isPrimary ? Boolean(values.productImagesHd) : Boolean(appended.find(i => i.id === productId)?.productImagesHd);
    const room = 10 - currentImages.length;
    const accepted: File[] = [];
    let problem = '';
    for (const file of files) {
      if (accepted.length >= room) { problem = t('mteMaxProductImages'); break; }
      try { checkDemandImageInput(file); accepted.push(file); }
      catch (cause) { problem = cause instanceof Error ? cause.message : t('teImgUnusable'); }
    }
    if (accepted.length) {
      accepted.forEach(file => { void precompressDemandImage(file, { profile: 'default', hd: currentHd }); });
      clearAttempt();
      if (isPrimary) setValues(prev => ({ ...prev, productImages: [...prev.productImages, ...accepted] }));
      else setAppended(items => items.map(item => (item.id === productId ? { ...item, productImages: [...item.productImages, ...accepted] } : item)));
    }
    if (problem) setError(problem);
  }

  function removeSharedProductImageFromExtra(productId: number, imageId: number) {
    const isPrimary = productId === PRIMARY_PRODUCT_ID;
    if (isPrimary && managedProductLocked(task)) return;
    const fileIdx = imageId - (productId + 1) * 100 - 1;
    if (fileIdx < 0) return;
    clearAttempt();
    const stripFileAt = (pictures: readonly ManagementPicture[]) => {
      let seen = 0;
      return pictures.filter(pic => {
        if (typeof pic === 'string') return true;
        return seen++ !== fileIdx;
      });
    };
    if (isPrimary) setValues(prev => ({ ...prev, productImages: stripFileAt(prev.productImages) }));
    else setAppended(items => items.map(item => (item.id === productId ? { ...item, productImages: stripFileAt(item.productImages) } : item)));
  }

  function toggleSharedProductImagesHdFromExtra(productId: number, hd: boolean) {
    const isPrimary = productId === PRIMARY_PRODUCT_ID;
    if (isPrimary && managedProductLocked(task)) return;
    const currentImages = isPrimary ? values.productImages : (appended.find(i => i.id === productId)?.productImages ?? []);
    currentImages.forEach(img => { if (typeof img !== 'string') void precompressDemandImage(img, { profile: 'default', hd }); });
    updateSharedProductFromExtra(productId, { productImagesHd: hd });
  }

  function removeSharedProduct(productId: number) {
    clearAttempt();
    setConfirmDeleteProductId(current => (current === productId ? null : current));
    const next = removeManagedSharedProduct(appended, extraCustomers, productId);
    setAppended(next.appended);
    setExtraCustomers(next.extraCustomers);
  }

  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => { onDirtyChangeRef.current?.(changed); }, [changed]);
  useEffect(() => () => {
    inFlight.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    onDirtyChangeRef.current?.(false);
  }, []);

  function rebase() {
    attempt.current = undefined;
    setBase(task);
    setCustomerName(task.row.customerName);
    setPriority(task.row.priority);
    setNote(task.row.note ?? '');
    setNoteImagesHd(false);
    setNoteImages((task.row.orderNoteImages ?? []).map(managementImageValue));
    setValues(managedProductValues(task.row));
    setExtraCustomers([]);
    setFocusedCustomerId(PRIMARY_CUSTOMER_SLOT_ID);
    setAppended(items => items.filter(item => item.checkedForPrimary));
    setOpenCaps(new Set());
    setConfirmDeleteProductId(null);
    setSelectedDay(undefined);
    setSelectedHall(undefined);
    setBoothEdited(false);
    setBoothUrlDrafts({});
    setBoothNoteDrafts({});
    setBoothNoteExpanded(false);
    setCircleExpanded(false);
    setUrlExpanded(false);
    setCatalogError('');
    setUrlAnnouncement('');
    booth.reset(task.row.boothCode);
    setConflict(false);
    setError('');
  }

  function clearAttempt() {
    attempt.current = undefined;
    setError('');
  }

  // ── 链接草稿 ──
  function writeBoothUrlRaw(raw: string) {
    if (!activeBoothKey || urlDisabled) return;
    clearAttempt();
    setBoothUrlDrafts(previous => ({ ...previous, [activeBoothKey]: raw }));
  }

  function triggerUrlFeedback() {
    setUrlPulseKey(previous => previous + 1);
    setUrlAnnouncement(t('teBoothUrlAutoCaptured'));
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      urlToastTimer.current = undefined;
    }, 3200);
  }

  function expandCircleEditor() {
    setCircleExpanded(true);
    requestAnimationFrame(() => document.getElementById(circleId)?.focus());
  }

  function collapseCircleEditor() {
    booth.clearCircleName();
    setCircleExpanded(false);
  }

  // ── 同摊备注／品书图草稿 ──
  function updateBoothNoteDraft(changes: BoothNoteDraft) {
    if (!activeBoothKey || boothMetaInputsDisabled) return;
    clearAttempt();
    setBoothNoteDrafts(previous => ({ ...previous, [activeBoothKey]: { ...previous[activeBoothKey], ...changes } }));
  }

  function addCatalogImages(files: File[]) {
    if (!files.length || boothMetaInputsDisabled) return;
    const room = maxCatalogImages - keptCatalogImages.length - pendingCatalogImages.length;
    const accepted: PendingCatalogImage[] = [];
    let problem = '';
    for (const file of files) {
      if (accepted.length >= room) { problem = t('mteMaxCatalogImages', { max: maxCatalogImages }); break; }
      try {
        checkDemandImageInput(file);
        accepted.push({ id: nextCatalogImage.current++, file });
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : t('teImgUnusable');
      }
    }
    setCatalogError(problem);
    if (!accepted.length) return;
    const precompress = catalogDemandImageOptions(catalogImagesHd);
    accepted.forEach(item => { void precompressDemandImage(item.file, precompress); });
    setBoothNoteExpanded(true);
    updateBoothNoteDraft({ pending: [...pendingCatalogImages, ...accepted] });
  }

  function planSave(): Attempt {
    if (customerError) throw new Error(customerError);
    if (boothUrlError) {
      setUrlExpanded(true);
      throw new Error(boothUrlError);
    }
    if (invalid || locationError) throw new Error(invalid || locationError);
    if (booth.nameChangeUnconfirmed) throw new Error(t('teConfirmCircleRenameRequired'));
    if (targetLocked || (locationLocked && (locationChanged || nameChanged))) throw new Error(t('mteLocationProtected'));
    const steps: SaveStep[] = [];
    const uploads = new Map<File, { path: string; file: File }>();
    const uploaded = new Set<string>();
    const getPrepared = createDemandImagePreparer();
    async function uploadPictures(images: ManagementPicture[], signal: AbortSignal) {
      const files = [...new Set(images.filter(image => typeof image !== 'string'))];
      const entries = await Promise.all(files.map(async image => {
        const existing = uploads.get(image);
        if (existing) return existing;
        const file = await getPrepared(image, signal, 'default', { hd: productImagesHd });
        const entry = { file, path: demandImagePath(scope, row.taskId, file, operationId()) };
        uploads.set(image, entry);
        return entry;
      }));
      await uploadPreparedDemandImages(scope, entries.filter(entry => !uploaded.has(entry.path)), signal, path => uploaded.add(path));
      return images.map(image => typeof image === 'string' ? image : uploads.get(image)!.path);
    }

    const plan = resolveManagedTaskSavePlan({
      rowIsMapped,
      locationChanged,
      nameChanged,
      targetBoothMapped,
      unmatchedDateOnly,
      productFieldsChanged,
      orderChanged,
      customerChanged,
      rowOrderNoteCustomerId: row.orderNoteCustomerId ?? undefined,
      boothInfoUrlChanged,
      boothNoteChanged,
      catalogImagesChanged,
    });
    const runUnmappedOrderStep = shouldRunUnmappedOrderEditStep({
      rowIsMapped,
      orderChanged,
      includeOrderInPreMove: plan.includeOrderInPreMove,
      includeOrderInPostMove: plan.includeOrderInPostMove,
      locationChanged,
      targetBoothMapped,
      unmatchedDateOnly,
    });
    const { productImages, productImagesHd, ...product } = patch;
    const nextCustomerName = customerName.trim();
    const nextBoothInfoUrl = boothUrlEval?.value ?? null;
    const nextCatalogPictures = currentCatalogPictures;
    const nextCatalogImagesHd = catalogImagesHd;
    const nextBoothNoteText = boothNoteText;
    const noteTextChanged = note !== (row.note ?? '');
    let version = state.version;
    let lastRevision: string | undefined;

    function attachBoothMeta(draft: BoothManagementDraft, includeUrl: boolean) {
      if (includeUrl && boothInfoUrlChanged) draft.boothInfoUrl = nextBoothInfoUrl;
      if (boothNoteChanged) draft.boothNote = { text: nextBoothNoteText };
      if (catalogImagesChanged) {
        draft.catalogImages = [...nextCatalogPictures];
        draft.catalogImagesHd = nextCatalogImagesHd;
      }
    }

    function applyOrder(item: BoothManagementItem) {
      if (imagesChanged) { item.noteImages = noteImages; item.noteImagesHd = noteImagesHd; }
      if (noteTextChanged) item.note = note.trim() || null;
      if (customerChanged) item.customerName = nextCustomerName;
      if (priorityChanged) item.priority = priority;
    }

    if (plan.runPreMoveBoothStep) {
      const writeBooth = createBoothManagementWriter(scope);
      const draft: BoothManagementDraft = { boothId: row.eventBoothId, expectedEventRevision: revision };
      if (plan.includeBoothMetaInPreMove) attachBoothMeta(draft, true);
      const item: BoothManagementItem = { taskId: row.taskId, version };
      const items: BoothManagementItem[] = [];
      if (plan.includeOrderInPreMove || plan.includeProductInPreMove) {
        items.push(item);
        if (plan.includeOrderInPreMove) applyOrder(item);
        if (plan.includeProductInPreMove) Object.assign(item, product);
        if (plan.includeOrderInPreMove && (customerChanged || priorityChanged)) {
          // 同摊同单的有效任务须保持客户与优先级一致（SQL task_booth_edit 约束）。
          for (const sibling of demandGroupSiblings) {
            const siblingItem: BoothManagementItem = { taskId: sibling.row.taskId, version: sibling.state.version };
            if (customerChanged) siblingItem.customerName = nextCustomerName;
            if (priorityChanged) siblingItem.priority = priority;
            items.push(siblingItem);
          }
        }
        draft.items = items;
      }
      steps.push({ label: plan.includeOrderInPreMove ? t('mteOrderData') : t('mteBoothData'), run: async signal => {
        if (plan.includeProductInPreMove && productImages) { item.productImages = productImages; item.productImagesHd = productImagesHd; }
        lastRevision = await writeBooth(draft, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal);
      } });
    }
    if (plan.runReloadBeforeLocation) steps.push({ label: t('mteCheckBooth'), run: async signal => {
      const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
      const updated = latest.tasks.find(item => item.row.taskId === row.taskId);
      if (!updated || updated.row.eventBoothId !== row.eventBoothId || updated.row.eventDay !== row.eventDay) {
        throw new ManagedTaskEditConflictError(t('mteLocationUpdatedConflict'));
      }
      version = updated.state.version;
    } });
    if (plan.runLocationStep) {
      const id = operationId();
      const command: ManagedTaskEditCommand = { type: 'edit', items: [{ taskId: row.taskId, version }] };
      if (!plan.includeProductInPreMove && Object.keys(product).length) command.product = product;
      if (locationChanged || nameChanged) {
        command.targetDay = day;
        if (booth.booth) {
          command.targetBoothId = booth.booth.id;
          if (booth.joined) {
            command.targetJoinedBoothId = booth.joined.right.id;
            command.boothCode = booth.code;
          }
        }
      }
      if (nameChanged) {
        command.boothName = booth.boothName;
        command.expectedBoothName = booth.existingBoothName;
      }
      if (plan.includeBoothInfoUrlInLocation) command.boothInfoUrl = nextBoothInfoUrl;
      steps.push({ label: t('mteProductAndLocation'), run: async signal => {
        command.items[0].version = version;
        if (!plan.includeProductInPreMove && productImages) command.productImages = await uploadPictures(productImages, signal);
        try {
          const rev = await withFieldRequestDeadline(signal, deadline => saveTaskLocation(scope, command, id, deadline));
          if (rev) lastRevision = rev;
        } catch (cause) {
          if (cause instanceof MissingTaskImageError) {
            uploaded.clear();
          }
          throw cause;
        }
      } });
    }
    if (plan.runPostMoveBoothStep) {
      const writeBooth = createBoothManagementWriter(scope);
      steps.push({ label: t('mteTargetBoothData'), run: async signal => {
        const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
        const movedTask = latest.tasks.find(item => item.row.taskId === row.taskId);
        if (!movedTask || movedTask.row.boothIsMapped === false) {
          throw new ManagedTaskEditConflictError(t('mteLocationUpdatedConflict'));
        }
        const draft: BoothManagementDraft = { boothId: movedTask.row.eventBoothId, expectedEventRevision: latest.snapshot.revision };
        if (boothNoteChanged) draft.boothNote = { text: nextBoothNoteText };
        if (catalogImagesChanged) {
          draft.catalogImages = [...nextCatalogPictures];
          draft.catalogImagesHd = nextCatalogImagesHd;
        }
        if (plan.includeBoothInfoUrlInPostMove) draft.boothInfoUrl = nextBoothInfoUrl;
        if (plan.includeOrderInPostMove) {
          const item: BoothManagementItem = { taskId: row.taskId, version: movedTask.state.version };
          applyOrder(item);
          const items: BoothManagementItem[] = [item];
          if (customerChanged || priorityChanged) {
            const destBoothTasks = latest.tasks.filter(t => t.row.eventBoothId === movedTask.row.eventBoothId);
            for (const sibling of selectDemandGroupSiblings(movedTask, destBoothTasks)) {
              const siblingItem: BoothManagementItem = { taskId: sibling.row.taskId, version: sibling.state.version };
              if (customerChanged) siblingItem.customerName = nextCustomerName;
              if (priorityChanged) siblingItem.priority = priority;
              items.push(siblingItem);
            }
          }
          draft.items = items;
        }
        lastRevision = await writeBooth(draft, movedTask.row.joinedBoothIds?.[0] ?? movedTask.row.eventBoothId, signal);
      } });
    }
    if (runUnmappedOrderStep) {
      const writeBooth = createBoothManagementWriter(scope);
      steps.push({ label: t('mteOrderData'), run: async signal => {
        let targetBoothId = row.eventBoothId;
        let targetRevision = revision;
        let targetVersion = version;
        let targetSiblings = demandGroupSiblings;
        if (plan.runLocationStep) {
          const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
          const updated = latest.tasks.find(item => item.row.taskId === row.taskId);
          assertUnmappedOrderRevision(lastRevision, latest.snapshot.revision);
          if (!updated) throw new ManagedTaskEditConflictError(t('mteTaskUpdatedConflict'));
          targetBoothId = updated.row.eventBoothId;
          targetRevision = latest.snapshot.revision;
          targetVersion = updated.state.version;
          targetSiblings = selectDemandGroupSiblings(updated, latest.tasks.filter(item => item.row.eventBoothId === targetBoothId));
        }
        const item: BoothManagementItem = { taskId: row.taskId, version: targetVersion };
        applyOrder(item);
        const items: BoothManagementItem[] = [item];
        if (customerChanged || priorityChanged) {
          for (const sibling of targetSiblings) {
            const siblingItem: BoothManagementItem = { taskId: sibling.row.taskId, version: sibling.state.version };
            if (customerChanged) siblingItem.customerName = nextCustomerName;
            if (priorityChanged) siblingItem.priority = priority;
            items.push(siblingItem);
          }
        }
        const draft: BoothManagementDraft = { boothId: targetBoothId, expectedEventRevision: targetRevision, items };
        lastRevision = await writeBooth(draft, targetBoothId, signal);
      } });
    }
    if (primaryAppended.length > 0 || extraCustomers.length > 0) {
      if (!canAppend || !booth.booth) throw new Error(t('mteSelectAddableBooth'));
      const entryDraft = buildManagedTaskEntryDraft({
        boothId: booth.booth.id,
        joinedBoothId: booth.joined?.right.id,
        primaryCustomerName: customerChanged ? nextCustomerName : row.customerName,
        primaryPriority: priorityLocked ? row.priority : priority,
        anchorTaskId: plan.useAnchorForAppended ? row.taskId : undefined,
        anchorCustomerId: plan.useAnchorForAppended ? row.orderNoteCustomerId ?? undefined : undefined,
        primaryProduct: values,
        appended,
        extraCustomers,
        requireTaskProducts,
        priorityMode,
      });
      if (entryDraft) {
        const writeEntry = createTaskEntryWriter(scope);
        steps.push({ label: extraCustomers.length > 0 ? t('mteAddedMultiCustomer') : t('mteAppendedProduct'), run: async signal => {
          await writeEntry(entryDraft, signal);
          lastRevision = undefined;
        } });
      }
    }
    const catalogAffected = locationChanged || nameChanged || boothMetaChanged || customerIsNew || primaryAppended.length > 0 || extraCustomers.length > 0;
    const markCatalogStale = !catalogAffected && productPresetChanged(product);
    return {
      steps,
      completed: [],
      getMeta: () => ({
        catalogAffected,
        markCatalogStale,
        revision: lastRevision,
      }),
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || locked || inFlight.current || (!attempt.current && (stale || !changed))) return;
    const request = new AbortController();
    inFlight.current = request;
    setBusy(true);
    setError('');
    try {
      const current = attempt.current ??= planSave();
      while (current.steps.length) {
        const step = current.steps[0];
        await step.run(request.signal);
        current.completed.push(step.label);
        current.steps.shift();
        request.signal.throwIfAborted();
      }
      await onSaved(row.taskId, request.signal, current.getMeta());
    } catch (cause) {
      if (request.signal.aborted) return;
      const completed = attempt.current?.completed.join('、');
      if (cause instanceof ManagedTaskEditConflictError || cause instanceof BoothManagementConflictError || cause instanceof TaskEntryConflictError) {
        attempt.current = undefined;
        setConflict(true);
      }
      if (completed || !attempt.current) await onRefresh();
      setError((completed ? t('mtePartialCompletedPrefix', { completed }) : '') + (cause instanceof Error ? cause.message : t('mteSaveProductError')));
    } finally {
      inFlight.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const showDays = days.some(date => date !== sourceDay);
  const showHalls = halls.length > 1 || (halls.length > 0 && hallChanged);
  const singleHallLabel = !showHalls && hall ? hallLabel(hall) : '';
  const showCircleField = boothValid || (!locationChanged && rowIsMapped);
  const circleDisabled = inputsDisabled || locationLocked || !booth.booth || Boolean(booth.locationError);
  const circleUntouched = !booth.nameChangeUnconfirmed && !booth.boothName && !booth.nameError;
  const existingBoothName = !locationChanged ? (booth.existingBoothName ?? row.boothName ?? null) : (booth.existingBoothName ?? null);
  const unmappedReadonly = !locationChanged && !rowIsMapped;
  const unmappedHasShared = !!row.boothTaskNote?.text || baselineCatalogImages.length > 0;
  const drawerBoothValid = locationChanged ? boothValid : (rowIsMapped || unmappedHasShared);
  const dayField = showDays && <label className="task-entry-day-field">{t('dtpEventDay')}<select value={day ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
    clearAttempt();
    setSelectedDay(event.target.value || null);
    setSelectedHall(undefined);
    setUrlExpanded(false);
    setCircleExpanded(false);
    setCatalogError('');
    booth.reset(booth.value);
  }}>
    {(sourceDay === null || !day) && <option value="">{t('commonUnspecifiedDay')}</option>}
    {days.map(date => <option key={date} value={date} disabled={date !== sourceDay && lockedDays?.includes(date)}>{dayLabel(date)}</option>)}
  </select></label>;
  const hallField = showHalls && <label className="task-entry-hall-field">{t('teHallLabel')}<select value={hall?.id ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
    clearAttempt();
    setSelectedHall(event.target.value);
    setUrlExpanded(false);
    setCircleExpanded(false);
    setCatalogError('');
    booth.reset(booth.value);
  }}>
    {!hall && <option value="">{t('teSelectHall')}</option>}
    {halls.map(item => <option key={item.id} value={item.id}>{hallLabel(item)}</option>)}
  </select></label>;
  const singleHallBar = singleHallLabel && <div className="task-entry-single-hall-bar" title={t('teSingleHallAria', { label: singleHallLabel })}>
    <span className="task-entry-single-hall-bar__label">{t('teHallLabel')}</span>
    <span className="task-entry-single-hall-bar__value">{singleHallLabel}</span>
  </div>;
  return <form ref={formRef} className="booth-edit task-management-item-editor" aria-label={t('mteEditProductAria')} onSubmit={submit}>
    {/* ① 定位头：活动日＋展厅并排 → 摊位号＋社团名同行（下方全宽链接框） */}
    <div className="task-entry task-management-item-editor-location">
      {showDays && (showHalls || singleHallBar)
        ? <div className="task-management-item-editor-day-hall">{dayField}{showHalls ? hallField : singleHallBar}</div>
        : <>{dayField}{hallField}{!showDays && singleHallBar}</>}
      <BoothCircleLinkField
        boothValid={showCircleField}
        boothSlot={<TaskBoothInput field={booth} label={t('mteBoothCodeLabel')} required={false} hideCircleNamePreview hideNameConfirm
          disabled={inputsDisabled || locationLocked || !hall?.booths.length}
          onChange={() => { setBoothEdited(true); clearAttempt(); }} message={locationError || undefined} />}
        circleId={circleId}
        circleNameValue={booth.circleNameValue}
        existingBoothName={existingBoothName}
        boothName={booth.boothName}
        nameChangeUnconfirmed={booth.nameChangeUnconfirmed}
        boothNameError={booth.nameError}
        circleDisabled={circleDisabled}
        urlDisabled={urlDisabled}
        supportsBoothInfoUrl={supportsBoothInfoUrl}
        urlValue={currentBoothInfoUrl}
        urlRawInput={urlRaw ?? baselineBoothInfoUrl ?? ''}
        urlError={boothUrlError}
        urlExpanded={urlExpanded}
        onUrlExpandedChange={setUrlExpanded}
        onUrlRawChange={writeBoothUrlRaw}
        onUrlClear={() => writeBoothUrlRaw('')}
        onPasteUrlExtracted={url => {
          if (urlDisabled) return;
          writeBoothUrlRaw(url);
          triggerUrlFeedback();
        }}
        urlPulseKey={urlPulseKey}
        urlAnnouncement={urlAnnouncement}
        circleExpanded={circleExpanded}
        onCircleExpandedChange={open => { if (open) expandCircleEditor(); else setCircleExpanded(false); }}
        allowCompact
        circleUntouched={circleUntouched}
        onCircleNameChange={next => { clearAttempt(); booth.setCircleName(next); }}
        onCircleNameCollapse={collapseCircleEditor}
        onConfirmNameChange={() => { clearAttempt(); booth.confirmName(); }}
        scene={mobileSheet.scene}
      />
      {locationLocked && !locked && <p className="booth-edit-hint">{t('mteLocationProtectedNote')}</p>}
    </div>

    {/* ② 同摊共享备注与品书图抽屉 */}
    <BoothSharedNoteDrawer
      scope={scope}
      boothValid={drawerBoothValid}
      unselectedHint={unmappedReadonly ? t('mteUnmappedNoteHint') : t('tePickBoothForNoteHint')}
      editable={canEditBoothMeta && !unmappedReadonly}
      canRemoveExisting
      disabled={inputsDisabled}
      noteId={notesId}
      noteText={boothNoteText}
      onNoteTextChange={text => updateBoothNoteDraft({ text })}
      existingImages={keptCatalogImages}
      onRemoveExistingImage={key => updateBoothNoteDraft({ removed: [...removedCatalogKeys, key] })}
      pendingImages={pendingCatalogImages}
      onAddImages={addCatalogImages}
      onRemovePendingImage={id => {
        setCatalogError('');
        updateBoothNoteDraft({ pending: pendingCatalogImages.filter(image => image.id !== id) });
      }}
      catalogImagesHd={catalogImagesHd}
      onCatalogImagesHdChange={hd => {
        const precompress = catalogDemandImageOptions(hd);
        for (const image of pendingCatalogImages) {
          void precompressDemandImage(image.file, precompress);
        }
        updateBoothNoteDraft({ hd });
      }}
      expanded={boothNoteExpanded}
      onExpandedChange={setBoothNoteExpanded}
      imageError={catalogError || undefined}
      scene={mobileSheet.scene}
    />

    {/* ③ 复数客户聚焦切换条（开启多客模式时显示，原客户不可移除） */}
    {multiCustomer && (
      <MultiCustomerFocusBar
        summaries={customerSummaries}
        focusedCustomerId={mcState.focusedCustomerId}
        disabled={inputsDisabled || !canAppend}
        canAddMore={mcState.customers.length < MAX_MULTI_CUSTOMERS}
        inSheet={mobileSheet.inSheet}
        unremovableCustomerId={PRIMARY_CUSTOMER_SLOT_ID}
        onSelectCustomer={id => setFocusedCustomerId(id)}
        onAddCustomer={handleAddCustomer}
        onRemoveCustomer={handleRemoveCustomer}
      />
    )}

    {activeExtraSlot ? (
      <ManagedTaskExtraCustomerSection
        state={mcState}
        slot={activeExtraSlot}
        displayName={activeExtraSummary?.displayName ?? t('mteNewCustomerFallback')}
        priorityMode={priorityMode}
        requireTaskProducts={requireTaskProducts}
        primaryProductLocked={managedProductLocked(task)}
        primaryProductImageCount={values.productImages.length}
        disabled={inputsDisabled || !canAppend}
        canAddProduct={canAppend}
        scene={mobileSheet.scene}
        inSheet={mobileSheet.inSheet}
        customerInputRef={extraCustomerInputRef}
        customerSuggestions={customerSuggestions}
        customerIsNew={extraCustomerIsNew}
        boothExistingProducts={boothExistingProducts}
        openCaps={openCaps}
        onToggleCapOpen={(key, open) => setOpenCaps(prev => {
          const next = new Set(prev);
          if (open) next.add(key); else next.delete(key);
          return next;
        })}
        onUpdateSlot={patch => updateExtraSlot(activeExtraSlot.id, patch)}
        onToggleProductChecked={(productId, checked) => updateExtraSelection(activeExtraSlot.id, productId, { checked })}
        onUpdateSelection={(productId, patch) => updateExtraSelection(activeExtraSlot.id, productId, patch)}
        onUpdateSharedProduct={updateSharedProductFromExtra}
        onAddSharedProductImages={addSharedProductImagesFromExtra}
        onRemoveSharedProductImage={removeSharedProductImageFromExtra}
        onToggleSharedProductImagesHd={toggleSharedProductImagesHdFromExtra}
        onAddProduct={addProduct}
        onRemoveProduct={removeSharedProduct}
        allocateImageId={() => nextExtraImage.current++}
        onImageError={setError}
      />
    ) : <>
      {/* ③ 本客需求区：客户＋优先级自适应同行 */}
      <div className={multiCustomer ? 'task-entry-customer task-management-item-editor-demand task-demand-pair-scope' : 'task-entry-customer task-entry-demand-start task-management-item-editor-demand task-demand-pair-scope'}>
        <div className="task-demand-pair" data-priority-mode={priorityMode}>
          <TaskEntryCombobox label={t('teCustomerLabel')}
            labelEnd={!multiCustomer && canAppend ? (
              <button
                type="button"
                className="task-entry-customer-add-btn"
                aria-label={t('teAddCustomerBtn')}
                title={t('teAddMultiCustomerTitle')}
                disabled={inputsDisabled || mcState.customers.length >= MAX_MULTI_CUSTOMERS}
                onClick={handleAddCustomer}
              >
                <Plus size={12} aria-hidden="true" />
                <span>{t('teAddCustomerBtn')}</span>
              </button>
            ) : undefined}
            value={customerName} maxLength={200} placeholder={t('teCustomerInputPlaceholder')}
            disabled={inputsDisabled || customerLocked}
            suggestions={customerSuggestions}
            emptyText={t('teCustomerInputHint')}
            newValueHint={customerIsNew ? t('teCustomerNewOnSave', { name: customerName.trim() }) : undefined}
            message={customerError || undefined}
            onChange={next => { clearAttempt(); setCustomerName(next); }}
            onChoose={option => { clearAttempt(); setCustomerName(option.label); }} />
          <TaskPriorityPicker mode={priorityMode} value={priority} originalValue={row.priority}
            disabled={inputsDisabled || priorityLocked || orderFieldsDisabledByBooth}
            onChange={next => {
              clearAttempt();
              setPriority(next);
            }} />
          {demandGroupLocked && !locked && <p className="booth-edit-hint task-demand-pair__full">{t('mteCustomerPriorityLocked')}</p>}
        </div>
      </div>
      <div className="task-entry-products">
        <section className="task-entry-product" aria-label={appended.length ? t('mteProductOne') : t('teMcProductLabel')}>
          {appended.length > 0 && <div className="task-entry-product-title"><span>{t('mteProductOne')}</span></div>}
          <ManagedProductFields requireTaskProducts={requireTaskProducts} scope={scope} row={row} value={values} disabled={inputsDisabled} lockDemand={managedProductLocked(task)}
            existingProducts={boothExistingProducts}
            onChange={change => { clearAttempt(); setValues(previous => ({ ...previous, ...change })); }} />
        </section>
        {appended.map((product, index) => {
          const selectedCount = multiCustomer ? getProductSelectedCustomerCount(mcState, product.id) : 1;
          const needsConfirm = multiCustomer && requiresSharedProductDeleteConfirm(mcState, product.id);
          const confirming = needsConfirm && confirmDeleteProductId === product.id;
          return <section key={product.id} className="task-entry-product"
            data-multi={multiCustomer ? '' : undefined}
            data-unchecked={multiCustomer && !product.checkedForPrimary ? '' : undefined}
            data-confirming={confirming ? '' : undefined}
            aria-label={t('mteAppendProductIndexed', { index: index + 1 })}>
            <div className="task-entry-product-title">
              {multiCustomer ? (
                <span className="mc-product-lead">
                  <label className="mc-product-check" title={product.checkedForPrimary ? t('teMcCustomerChecked') : t('teMcCustomerUnchecked')}>
                    <input
                      type="checkbox"
                      checked={product.checkedForPrimary}
                      disabled={inputsDisabled || managedProductLocked(task)}
                      aria-label={t('mteCustomerCheckAppendAria', { index: index + 1 })}
                      onChange={event => {
                        const nextChecked = event.currentTarget.checked;
                        clearAttempt();
                        setAppended(items => items.map(item => (item.id === product.id ? { ...item, checkedForPrimary: nextChecked } : item)));
                      }}
                    />
                  </label>
                  <span>{t('mteAppendProductIndexed', { index: index + 1 })}</span>
                  {selectedCount >= 2 && <span className="mc-product-shared-pill ui-num">{t('teMcCheckedCountBadge', { count: selectedCount })}</span>}
                </span>
              ) : <span>{t('mteAppendProductIndexed', { index: index + 1 })}</span>}
              <span className="task-entry-product-title-actions">
                <button type="button" className="task-entry-icon task-entry-remove-product" disabled={inputsDisabled}
                  aria-label={t('mteRemoveAppendAria', { index: index + 1 })} title={t('teMcRemoveProductTitle')}
                  aria-expanded={needsConfirm ? confirming : undefined}
                  onClick={() => { if (needsConfirm) setConfirmDeleteProductId(product.id); else removeSharedProduct(product.id); }}>
                  <X size={14} aria-hidden="true" />
                </button>
              </span>
            </div>
            {confirming && (
              <div className="mc-product-delete-confirm" role="alert">
                <p className="mc-product-delete-confirm__text">
                  {t('teMcRemoveConfirmMsg', { count: selectedCount })}
                </p>
                <span className="mc-product-delete-confirm__actions">
                  <button type="button" className="mc-product-delete-confirm__cancel" onClick={() => setConfirmDeleteProductId(null)}>{t('commonCancel')}</button>
                  <button type="button" className="mc-product-delete-confirm__danger" disabled={inputsDisabled} onClick={() => removeSharedProduct(product.id)}>{t('teMcConfirmRemove')}</button>
                </span>
              </div>
            )}
            <ManagedProductFields requireTaskProducts={requireTaskProducts} scope={scope} row={row} value={product} autoFocus={!multiCustomer} disabled={inputsDisabled} lockDemand={false}
              existingProducts={boothExistingProducts}
              onChange={change => { clearAttempt(); setAppended(items => items.map(item => item.id === product.id ? { ...item, ...change } : item)); }} />
          </section>;
        })}
        {((canAppend && !managedProductLocked(task)) || (!multiCustomer && showProductSummary)) && <div className="task-entry-products-footer">
          {canAppend && !managedProductLocked(task) && <button type="button" className="task-entry-add-product"
            disabled={inputsDisabled || appended.length >= maxAppended} onClick={addProduct}>
            <Plus size={15} aria-hidden="true" />
            <span>{t('teAddAnotherProduct')}</span>
          </button>}
          {!multiCustomer && showProductSummary && <p className="task-entry-products-summary">
            {t('teSummaryCountPrefix', { count: productSummary.itemCount })} {productSummary.totalOverflow
              ? t('teRefTotalOverflow')
              : <>{t('teRefTotalLabel')} <span className="ui-mono">{productSummary.knownTotalMinor === null ? '—' : formatYen(productSummary.knownTotalMinor)}</span></>}
            {productSummary.unknownPriceCount > 0 && <span className="task-entry-products-summary-pending">
              {t('teRefTotalUnknownSuffix', { count: productSummary.unknownPriceCount })}
            </span>}
          </p>}
        </div>}
      </div>
      <CustomerOrderNoteField scope={scope} original={row.orderNoteImages ?? []} note={note} noteImages={noteImages} noteImagesHd={noteImagesHd}
        disabled={inputsDisabled || orderFieldsDisabledByBooth} onChange={change => {
          clearAttempt();
          if (change.note !== undefined) setNote(change.note);
          if (change.noteImagesHd !== undefined) setNoteImagesHd(change.noteImagesHd);
          if (change.noteImages) setNoteImages(change.noteImages);
        }} />
      {!!row.importedOrderNote?.images.length && <FieldDemandGallery {...scope} images={row.importedOrderNote.images} label={t('mteImportedOrderNoteImage')} />}
    </>}

    {multiCustomer && boothSummary && (
      <MultiCustomerBoothSummary
        boothCode={displayCode(booth.joined ? booth.code : (booth.booth?.code ?? row.boothCode))}
        boothName={booth.boothName ?? existingBoothName}
        priorityMode={priorityMode}
        summary={boothSummary}
        focusedCustomerId={mcState.focusedCustomerId}
        onFocusCustomer={id => setFocusedCustomerId(id)}
      />
    )}

    {(stale || (!busy && !!attempt.current?.completed.length)) && <div className="task-management-inline-error" role="status">
      <p>{t('mteTaskUpdatedBanner')}</p>
      <Button variant="ghost" size="sm" scene={mobileSheet.scene} disabled={busy} onClick={rebase}>{t('mteLoadLatest')}</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {/* ④ 底部操作栏 */}
    <footer className="booth-edit-actions" data-layout={mobileSheet.inSheet ? 'sheet' : 'desktop'}>
      <Button variant="danger" size="sm" scene={mobileSheet.scene} disabled={busy || stale} onClick={onDelete}>{t('mteDeleteThisTask')}</Button>
      <Button type="submit" variant="primary" size="sm" scene={mobileSheet.scene} loading={busy}
        disabled={disabled || locked || busy || (!attempt.current && (stale || !changed || !!locationError || !!booth.nameChangeUnconfirmed || targetLocked))}>
        {busy ? t('commonSaving') : managedTaskSubmitLabel(hasEdits, primaryAppended.length, extraCustomers.length)}
      </Button>
    </footer>
  </form>;
}
