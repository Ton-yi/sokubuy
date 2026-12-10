import { selectablePrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import {
  BoothManagementConflictError, createBoothManagementWriter, shouldRunUnmappedOrderEditStep,
  type BoothManagementDraft, type BoothManagementItem, type ManagedTaskSaveMeta,
} from '../lib/booth-management.ts';
import { mergeBoothExistingProducts, resolveBoothCatalogProducts } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { taskCatalogImages } from '../lib/field-task-images.ts';
import { inlineAddSubmitButtonLabel, taskEntryAmount } from '../lib/task-management-stage-8l.ts';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  checkDemandImageInput, demandImagePath, ManagedTaskEditConflictError, mapWithConcurrency, MissingTaskImageError,
  precompressDemandImage, prepareDemandImage, saveTaskLocation, UPLOAD_IMAGE_CONCURRENCY, uploadPreparedDemandImage,
  type ManagedTaskEditCommand,
} from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { evaluateBoothUrlDraft, resolveManagedTaskBoothKey, resolveManagedTaskSavePlan, selectDemandGroupSiblings } from '../lib/task-booth-shared.ts';
import { createTaskEntryWriter, TaskEntryConflictError, type TaskEntryCatalog, type TaskEntryDraft, type TaskEntryHall } from '../lib/task-entry.ts';
import { summarizeTaskEntryProducts } from '../lib/task-entry-ux.ts';
import { loadManagedTasks, type ManagedTask, type TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import ManagedProductFields, { CustomerOrderNoteField, managedProductChanges, managedProductLocked, managedProductValues, managementImageValue, sameManagementPictures, type ManagedProductValues, type ManagementPicture } from './ManagedProductFields.tsx';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import { BoothCircleLinkField, BoothSharedNoteDrawer, type PendingCatalogImage } from './TaskBoothSharedFields.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import './task-entry.css';

type Props = {
  priorityMode?: EventPriorityMode;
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
};

type AppendedProduct = ManagedProductValues & { id: number };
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

export default function ManagedTaskEditor({ priorityMode = 'three_tier', scope, task, catalog, days, lockedDays, disabled, soleBoothTask, boothTasks, revision, onDelete, dayLabel, onSaved, onRefresh, onDirtyChange }: Props) {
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
  const [appended, setAppended] = useState<AppendedProduct[]>([]);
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
  const needsMatch = (locationChanged || nameChanged) && !booth.booth && !unmatchedDateOnly;
  const locationError = locationChanged || nameChanged ? booth.error || (needsMatch ? '请选择目标展厅地图上的摊位。' : '') : '';
  const targetLocked = locationChanged && !!lockedDays?.includes(day);
  const boothValid = Boolean(booth.booth && !booth.locationError);
  const targetBoothMapped = Boolean(booth.booth && !booth.locationError);
  const originalValues = managedProductValues(row);
  let patch: ReturnType<typeof managedProductChanges> = {};
  let invalid = '';
  try { patch = managedProductChanges(row, originalValues, values); }
  catch (cause) { invalid = cause instanceof Error ? cause.message : '请核对商品资料。'; }
  const imagesChanged = !sameManagementPictures(noteImages, (row.orderNoteImages ?? []).map(managementImageValue));

  // ── 同单兄弟任务：客户与优先级须在同摊同单保持一致 ──
  const demandGroupSiblings = selectDemandGroupSiblings(base, boothTasks);
  const demandGroupLocked = managedProductLocked(task) || demandGroupSiblings.some(managedProductLocked);
  const priorityLocked = demandGroupLocked;
  const orderFieldsDisabledByBooth = locationChanged && !booth.booth && !unmatchedDateOnly;
  const customerLocked = demandGroupLocked || orderFieldsDisabledByBooth;
  const customerTyped = customerName !== row.customerName;
  const customerError = !customerLocked && customerTyped && !customerName.trim() ? '请输入客户名。' : '';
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
  const boothUrlError = canEditBoothMeta && supportsBoothInfoUrl && boothUrlEval && !boothUrlEval.valid ? boothUrlEval.error : null;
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

  const hasEdits = productChanged || orderChanged || boothMetaChanged || Boolean(boothUrlError) || Boolean(customerError);
  const changed = hasEdits || appended.length > 0;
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
  const customerSuggestions = useMemo(() => {
    const query = customerName.trim().toLocaleLowerCase();
    const names = catalog?.customers ?? [];
    return (query ? names.filter(name => name.toLocaleLowerCase().includes(query)) : names)
      .slice(0, 50).map(name => ({ key: name, label: name }));
  }, [catalog?.customers, customerName]);
  const customerIsNew = !!customerName.trim() && customerChanged
    && !(catalog?.customers ?? []).some(name => name.trim() === customerName.trim());
  const productSummary = summarizeTaskEntryProducts([values, ...appended].map(item => ({
    name: item.itemName, price: item.referencePrice, quantity: item.quantity,
  })));
  const showProductSummary = appended.length > 0 || productSummary.totalOverflow || (productSummary.knownTotalMinor ?? 0) > 0;

  function addProduct() {
    clearAttempt();
    const id = nextProduct.current++;
    setAppended(items => [...items, { id, itemName: '', referencePrice: '', maxPrice: '', quantity: '1', productImages: [] }]);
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
    setUrlAnnouncement('已自动识别并收纳摊位链接');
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
      if (accepted.length >= room) { problem = `品书图最多 ${maxCatalogImages} 张。`; break; }
      try {
        checkDemandImageInput(file);
        accepted.push({ id: nextCatalogImage.current++, file });
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : '无法使用此图片。';
      }
    }
    setCatalogError(problem);
    if (!accepted.length) return;
    const profile = catalogImagesHd ? 'catalog' : 'default';
    accepted.forEach(item => { void precompressDemandImage(item.file, { profile }); });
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
    if (booth.nameChangeUnconfirmed) throw new Error('请先确认更新社团名。');
    if (targetLocked || (locationLocked && (locationChanged || nameChanged))) throw new Error('此任务的位置受结算保护。');
    const steps: SaveStep[] = [];
    const uploads = new Map<File, { path: string; prepared: File; uploaded: boolean }>();
    async function uploadPictures(images: ManagementPicture[], signal: AbortSignal) {
      const paths: string[] = [];
      const toUpload: { path: string; prepared: File; entry: { path: string; prepared: File; uploaded: boolean } }[] = [];
      const seenPaths = new Set<string>();
      for (const image of images) {
        if (typeof image === 'string') { paths.push(image); continue; }
        let upload = uploads.get(image);
        if (!upload) {
          const prepared = await prepareDemandImage(image, signal, { hd: productImagesHd });
          const path = demandImagePath(scope, row.taskId, prepared, operationId());
          upload = { path, prepared, uploaded: false };
          uploads.set(image, upload);
        }
        paths.push(upload.path);
        if (!upload.uploaded && !seenPaths.has(upload.path)) {
          seenPaths.add(upload.path);
          toUpload.push({ path: upload.path, prepared: upload.prepared, entry: upload });
        }
      }
      await mapWithConcurrency(toUpload, UPLOAD_IMAGE_CONCURRENCY, async ({ path, prepared, entry }) => {
        await uploadPreparedDemandImage(scope, path, prepared, signal);
        entry.uploaded = true;
      }, signal);
      return paths;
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
    let eventChangesCount = 0;

    function attachBoothMeta(draft: BoothManagementDraft, includeUrl: boolean) {
      if (includeUrl && boothInfoUrlChanged) draft.boothInfoUrl = nextBoothInfoUrl;
      if (boothNoteChanged) draft.boothNote = { text: nextBoothNoteText };
      if (catalogImagesChanged) {
        draft.catalogImages = [...nextCatalogPictures];
        draft.catalogImagesHd = nextCatalogImagesHd;
      }
    }

    function applyOrder(item: BoothManagementItem) {
      item.noteImages = (row.orderNoteImages ?? []).map(managementImageValue);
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
      const hasRegularChange = plan.includeBoothMetaInPreMove || plan.includeProductInPreMove
        || (plan.includeOrderInPreMove && (customerChanged || priorityChanged || noteTextChanged));
      steps.push({ label: plan.includeOrderInPreMove ? '订单资料' : '摊位资料', run: async signal => {
        if (plan.includeProductInPreMove && productImages) { item.productImages = productImages; item.productImagesHd = productImagesHd; }
        if (plan.includeOrderInPreMove && imagesChanged) { item.noteImages = noteImages; item.noteImagesHd = noteImagesHd; }
        lastRevision = await writeBooth(draft, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal);
        eventChangesCount += (hasRegularChange ? 1 : 0) + (plan.includeOrderInPreMove && imagesChanged ? 1 : 0);
      } });
    }
    if (plan.runReloadBeforeLocation) steps.push({ label: '核对摊位', run: async signal => {
      const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
      const updated = latest.tasks.find(item => item.row.taskId === row.taskId);
      if (!updated || updated.row.eventBoothId !== row.eventBoothId || updated.row.eventDay !== row.eventDay) {
        throw new ManagedTaskEditConflictError('任务位置刚刚有更新，请核对后再保存。');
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
      steps.push({ label: '商品与位置', run: async signal => {
        command.items[0].version = version;
        if (!plan.includeProductInPreMove && productImages) command.productImages = await uploadPictures(productImages, signal);
        try {
          const rev = await withFieldRequestDeadline(signal, deadline => saveTaskLocation(scope, command, id, deadline));
          if (rev) lastRevision = rev;
          eventChangesCount += 1;
        } catch (cause) {
          if (cause instanceof MissingTaskImageError) {
            for (const upload of uploads.values()) upload.uploaded = false;
          }
          throw cause;
        }
      } });
    }
    if (plan.runPostMoveBoothStep) {
      const writeBooth = createBoothManagementWriter(scope);
      const hasRegularPostMove = boothNoteChanged || catalogImagesChanged || plan.includeBoothInfoUrlInPostMove
        || (plan.includeOrderInPostMove && (customerChanged || priorityChanged || noteTextChanged));
      steps.push({ label: '目标摊位资料', run: async signal => {
        const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
        const movedTask = latest.tasks.find(item => item.row.taskId === row.taskId);
        if (!movedTask || movedTask.row.boothIsMapped === false) {
          throw new ManagedTaskEditConflictError('任务位置刚刚有更新，请核对后再保存。');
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
          if (imagesChanged) { item.noteImages = noteImages; item.noteImagesHd = noteImagesHd; }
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
        eventChangesCount += (hasRegularPostMove ? 1 : 0) + (plan.includeOrderInPostMove && imagesChanged ? 1 : 0);
      } });
    }
    if (runUnmappedOrderStep) {
      const writeBooth = createBoothManagementWriter(scope);
      const hasRegularUnmapped = customerChanged || priorityChanged || noteTextChanged;
      steps.push({ label: '订单资料', run: async signal => {
        let targetBoothId = row.eventBoothId;
        let targetRevision = revision;
        let targetVersion = version;
        let targetSiblings = demandGroupSiblings;
        if (plan.runLocationStep) {
          const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
          const updated = latest.tasks.find(item => item.row.taskId === row.taskId);
          if (!updated) throw new ManagedTaskEditConflictError('任务资料刚刚有更新，请核对后再保存。');
          targetBoothId = updated.row.eventBoothId;
          targetRevision = latest.snapshot.revision;
          targetVersion = updated.state.version;
          targetSiblings = selectDemandGroupSiblings(updated, latest.tasks.filter(item => item.row.eventBoothId === targetBoothId));
        }
        const item: BoothManagementItem = { taskId: row.taskId, version: targetVersion };
        applyOrder(item);
        if (imagesChanged) { item.noteImages = noteImages; item.noteImagesHd = noteImagesHd; }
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
        eventChangesCount += (hasRegularUnmapped ? 1 : 0) + (imagesChanged ? 1 : 0);
      } });
    }
    if (appended.length) {
      if (!canAppend || !booth.booth) throw new Error('请选择可添加任务的地图摊位。');
      const writeEntry = createTaskEntryWriter(scope);
      const appendPriority = priorityLocked ? row.priority : priority;
      const draft: TaskEntryDraft = { boothId: booth.booth.id, joinedBoothId: booth.joined?.right.id,
        ...(plan.useAnchorForAppended ? { anchorTaskId: row.taskId, customerId: row.orderNoteCustomerId } : {}),
        customerName: customerChanged ? nextCustomerName : row.customerName,
        priority: selectablePrioritiesForEventMode(priorityMode).includes(appendPriority) ? appendPriority : 'normal', items: appended.map((item, index) => {
          const name = item.itemName.trim();
          if (!name) throw new Error(`请输入追加商品 ${index + 1} 的名称。`);
          return { name, quantity: taskEntryAmount(item.quantity, '需求数量', 1, 1_000_000)!,
            referenceUnitPriceMinor: taskEntryAmount(item.referencePrice, '参考单价', 0),
            maxUnitPriceMinor: taskEntryAmount(item.maxPrice, '单价上限', 0),
            productImagesHd: item.productImagesHd, productImages: item.productImages.filter((image): image is File => typeof image !== 'string') };
        }) };
      steps.push({ label: '追加商品', run: async signal => {
        await writeEntry(draft, signal);
        lastRevision = undefined;
        eventChangesCount += 1;
      } });
    }
    const catalogAffected = locationChanged || nameChanged || boothMetaChanged || customerIsNew || appended.length > 0;
    const markCatalogStale = !catalogAffected && (product.itemName !== undefined || product.referenceUnitPriceMinor !== undefined);
    return {
      steps,
      completed: [],
      getMeta: () => ({
        catalogAffected,
        markCatalogStale,
        revision: lastRevision,
        eventChangesCount: Math.max(1, eventChangesCount),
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
      setError((completed ? `已完成：${completed}。` : '') + (cause instanceof Error ? cause.message : '商品资料暂时无法保存。'));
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
  const dayField = showDays && <label className="task-entry-day-field">活动日<select value={day ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
    clearAttempt();
    setSelectedDay(event.target.value || null);
    setSelectedHall(undefined);
    setUrlExpanded(false);
    setCircleExpanded(false);
    setCatalogError('');
    booth.reset(booth.value);
  }}>
    {(sourceDay === null || !day) && <option value="">未指定日期</option>}
    {days.map(date => <option key={date} value={date} disabled={date !== sourceDay && lockedDays?.includes(date)}>{dayLabel(date)}</option>)}
  </select></label>;
  const hallField = showHalls && <label className="task-entry-hall-field">展厅<select value={hall?.id ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
    clearAttempt();
    setSelectedHall(event.target.value);
    setUrlExpanded(false);
    setCircleExpanded(false);
    setCatalogError('');
    booth.reset(booth.value);
  }}>
    {!hall && <option value="">选择展厅</option>}
    {halls.map(item => <option key={item.id} value={item.id}>{hallLabel(item)}</option>)}
  </select></label>;
  const singleHallBar = singleHallLabel && <div className="task-entry-single-hall-bar" title={`展厅：${singleHallLabel}`}>
    <span className="task-entry-single-hall-bar__label">展厅</span>
    <span className="task-entry-single-hall-bar__value">{singleHallLabel}</span>
  </div>;
  return <form ref={formRef} className="booth-edit task-management-item-editor" aria-label="编辑商品" onSubmit={submit}>
    {/* ① 定位头：活动日＋展厅并排 → 摊位号＋社团名同行（下方全宽链接框） */}
    <div className="task-entry task-management-item-editor-location">
      {showDays && (showHalls || singleHallBar)
        ? <div className="task-management-item-editor-day-hall">{dayField}{showHalls ? hallField : singleHallBar}</div>
        : <>{dayField}{hallField}{!showDays && singleHallBar}</>}
      <BoothCircleLinkField
        boothValid={showCircleField}
        boothSlot={<TaskBoothInput field={booth} label="摊位号" required={false} hideCircleNamePreview hideNameConfirm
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
      {locationLocked && !locked && <p className="booth-edit-hint">此任务的摊位和日期受结算保护。</p>}
    </div>

    {/* ② 同摊共享备注与品书图抽屉 */}
    <BoothSharedNoteDrawer
      scope={scope}
      boothValid={drawerBoothValid}
      unselectedHint={unmappedReadonly ? '未匹配地图摊位，匹配后可编辑同摊备注与品书图' : '选摊位后可查看或补充同摊备注与品书图'}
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
        for (const image of pendingCatalogImages) {
          void precompressDemandImage(image.file, { profile: hd ? 'catalog' : 'default' });
        }
        updateBoothNoteDraft({ hd });
      }}
      expanded={boothNoteExpanded}
      onExpandedChange={setBoothNoteExpanded}
      imageError={catalogError || undefined}
      scene={mobileSheet.scene}
    />

    {/* ③ 本客需求区：客户＋优先级自适应同行 */}
    <div className="task-entry-customer task-entry-demand-start task-management-item-editor-demand task-demand-pair-scope">
      <div className="task-demand-pair" data-priority-mode={priorityMode}>
        <TaskEntryCombobox label="客户" value={customerName} maxLength={200} placeholder="输入或选择客户名"
          disabled={inputsDisabled || customerLocked}
          suggestions={customerSuggestions}
          emptyText="输入客户名可新增"
          newValueHint={customerIsNew ? `保存时添加「${customerName.trim()}」` : undefined}
          message={customerError || undefined}
          onChange={next => { clearAttempt(); setCustomerName(next); }}
          onChoose={option => { clearAttempt(); setCustomerName(option.label); }} />
        <TaskPriorityPicker mode={priorityMode} value={priority} originalValue={row.priority}
          disabled={inputsDisabled || priorityLocked || orderFieldsDisabledByBooth}
          onChange={next => {
            clearAttempt();
            setPriority(next);
          }} />
        {demandGroupLocked && !locked && <p className="booth-edit-hint task-demand-pair__full">已有购买结果或结算保护，客户与优先级已锁定。</p>}
      </div>
    </div>
    <div className="task-entry-products">
      <section className="task-entry-product" aria-label={appended.length ? '商品 1' : '商品'}>
        {appended.length > 0 && <div className="task-entry-product-title"><span>商品 1</span></div>}
        <ManagedProductFields scope={scope} row={row} value={values} disabled={inputsDisabled} lockDemand={managedProductLocked(task)}
          existingProducts={boothExistingProducts}
          onChange={change => { clearAttempt(); setValues(previous => ({ ...previous, ...change })); }} />
      </section>
      {appended.map((product, index) => <section key={product.id} className="task-entry-product" aria-label={`追加商品 ${index + 1}`}>
        <div className="task-entry-product-title">
          <span>追加商品 {index + 1}</span>
          <span className="task-entry-product-title-actions">
            <button type="button" className="task-entry-icon task-entry-remove-product" disabled={inputsDisabled}
              aria-label={`移除追加商品 ${index + 1}`} title="移除商品"
              onClick={() => { clearAttempt(); setAppended(items => items.filter(item => item.id !== product.id)); }}>
              <X size={14} aria-hidden="true" />
            </button>
          </span>
        </div>
        <ManagedProductFields scope={scope} row={row} value={product} autoFocus disabled={inputsDisabled} lockDemand={false}
          existingProducts={boothExistingProducts}
          onChange={change => { clearAttempt(); setAppended(items => items.map(item => item.id === product.id ? { ...item, ...change } : item)); }} />
      </section>)}
      {((canAppend && !managedProductLocked(task)) || showProductSummary) && <div className="task-entry-products-footer">
        {canAppend && !managedProductLocked(task) && <button type="button" className="task-entry-add-product"
          disabled={inputsDisabled || appended.length >= maxAppended} onClick={addProduct}>
          <Plus size={15} aria-hidden="true" />
          <span>再加一项商品</span>
        </button>}
        {showProductSummary && <p className="task-entry-products-summary">
          共 <span className="ui-mono">{productSummary.itemCount}</span> 项 · {productSummary.totalOverflow
            ? '参考合计超出显示范围'
            : <>参考合计 <span className="ui-mono">{formatYen(productSummary.knownTotalMinor ?? 0)}</span></>}
          {productSummary.unknownPriceCount > 0 && <span className="task-entry-products-summary-pending">
            （<span className="ui-mono">{productSummary.unknownPriceCount}</span> 项待定）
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
    {!!row.importedOrderNote?.images.length && <FieldDemandGallery {...scope} images={row.importedOrderNote.images} label="导入的订单备注图" />}

    {(stale || (!busy && !!attempt.current?.completed.length)) && <div className="task-management-inline-error" role="status">
      <p>任务资料有更新。当前输入已保留。</p>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={rebase}>载入最新资料</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {/* ④ 底部操作栏 */}
    <footer className="booth-edit-actions">
      <Button variant="danger" size="sm" disabled={busy || stale} onClick={onDelete}>删除此任务…</Button>
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy}
        disabled={disabled || locked || busy || (!attempt.current && (stale || !changed || !!locationError || !!booth.nameChangeUnconfirmed || targetLocked))}>
        {busy ? '正在保存…' : inlineAddSubmitButtonLabel(hasEdits, appended.length)}
      </Button>
    </footer>
  </form>;
}
