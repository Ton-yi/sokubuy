import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { type EventPriorityMode } from '../domain/priority.ts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { ArrowUpRight, ChevronRight, Lock, Plus, Sparkles, X } from 'lucide-react';
import {
  catalogFinderImageToFile, catalogReviewDetails, catalogTargetMatches, findBoothCatalog, type FindBoothCatalogRequest,
} from '../lib/booth-catalog-finder.ts';
import { normalizeBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { BoothManagementConflictError, type BoothManagementDraft, type BoothManagementItem } from '../lib/booth-management.ts';
import { mergeBoothExistingProducts, type BoothExistingProduct, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import type { DemandPriority, FieldDemandImage } from '../lib/cloud-demand.ts';
import { classifyTasksForDeletion, customerGroupKey, customerOrderPictures, groupBoothTasksByCustomer } from '../lib/task-management-stage-8l.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { catalogDemandImageOptions, checkDemandImageInput, precompressDemandImage } from '../lib/field-task-location.ts';
import { evaluateBoothUrlDraft } from '../lib/task-booth-shared.ts';
import { managedTaskStatus, type ManagedTask, type TaskManagementScope } from '../lib/task-management.ts';
import { computeBoothEditorMetadataUpdate, detectPublicAutofillUrlFromInput } from '../lib/tweet-ai-entry-adapters.ts';
import { Button } from '../ui/index.ts';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import ManagedProductFields, { CustomerOrderNoteField, managedProductChanges, managedProductLocked, managedProductValues,
  managementImageValue, sameManagementPictures, type ManagedProductValues, type ManagementPicture } from './ManagedProductFields.tsx';
import { BoothCircleLinkField, BoothSharedNoteDrawer, type PendingCatalogImage } from './TaskBoothSharedFields.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger,
  TweetUrlQuickTrigger,
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import { CrossDayBoothSyncControls, reusablePaths, useCrossDayBooths } from './CrossDayBoothSyncControls.tsx';
import type { CrossDayBoothCandidate, TaskEntryHall } from '../lib/task-entry.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { getTasksTranslator, tasksPurchaseStatusLabel, useTasksMessages } from '../i18n/tasks.ts';
import './booth-management-editor.css';

type Props = {
  priorityMode?: EventPriorityMode;
  aiBoothNoteEnabled?: boolean;
  requireTaskProducts?: boolean;
  scope: TaskManagementScope;
  tasks: readonly ManagedTask[];
  halls?: readonly TaskEntryHall[];
  revision: string;
  writable: boolean;
  /** 本摊位目录侧已登记的现有商品（通常来自活动摊位目录），与当前编辑中的任务条目合并作为商品名下拉候选。 */
  catalogProducts?: readonly BoothExistingProductSource[];
  onSave: (draft: BoothManagementDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
  onDelete: (tasks: readonly ManagedTask[]) => void;
  onOpenTask: (taskId: string) => void;
  onAddDemand?: () => void;
  onAiAddDemands?: (payload: TweetAiApplyPayload) => void;
  onAiApplied?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** 已锁定（结算保护）的活动日；这些日期的需求不显示单项删除入口。 */
  lockedDays?: readonly (string | null)[];
};

type ItemValues = ManagedProductValues;
type OrderNoteValues = { note: string; noteImagesHd?: boolean; noteImages: ManagementPicture[] };
type CustomerValues = OrderNoteValues & { customerName: string; priority: DemandPriority | '' };
type Values = {
  boothName: string;
  boothInfoUrl: string;
  boothNote: string;
  catalogImages: ManagementPicture[];
  finder?: { files: File[]; sourceUrl: string | null; circle: string };
  syncBoothToEventDays?: string[];
  crossDayProducts?: BoothExistingProductSource[];
  /** 新增品书图是否高清上传（默认 true）；仅在品书图有变动时随草稿发送。 */
  catalogImagesHd?: boolean;
  customers: Record<string, CustomerValues>;
  items: Record<string, ItemValues>;
};
type CustomerGroup = { id: string; tasks: ManagedTask[]; locked: boolean; pictures: ReturnType<typeof customerOrderPictures> };
type Snapshot = { signature: string; tasks: readonly ManagedTask[]; groups: CustomerGroup[]; values: Values };
type Editing = { base: Snapshot; values: Values };
type ChangesResult = { draft?: BoothManagementDraft; invalid?: string; invalidTaskId?: string; invalidCustomerGroupId?: string; invalidBoothUrl?: boolean };

const yenFormatter = new Intl.NumberFormat('ja-JP');
const maxCatalogImages = 10;
const catalogImageKey = (image: FieldDemandImage) => image.path || image.url;
const countsTowardCatalogLimit = (image: ManagementPicture) => typeof image !== 'string'
  || image.startsWith('portal/') || (!image.includes('://') && image.split('/')[3] === 'note');

function snapshot(tasks: readonly ManagedTask[]): Snapshot {
  const first = tasks[0]?.row;
  const boothInfoUrl = resolveBoothInfoUrl(first) ?? '';
  const catalogImages = first ? taskCatalogImages(first).map(managementImageValue) : [];
  const customers: Values['customers'] = Object.create(null);
  const items: Values['items'] = {};
  const groups = groupBoothTasksByCustomer(tasks).map(group => {
    const notes = new Set<string>();
    const priorities = new Set<DemandPriority>();
    const pictures = customerOrderPictures(group.tasks);
    for (const { row } of group.tasks) {
      if (row.note) notes.add(row.note);
      priorities.add(row.priority);
      items[row.taskId] = managedProductValues(row);
    }
    customers[group.key] = { customerName: group.customerName, priority: priorities.size === 1 ? group.priority : '',
      note: [...notes].join('\n'), noteImages: pictures.images.map(managementImageValue) };
    return { id: group.key, tasks: group.tasks, locked: group.tasks.some(managedProductLocked), pictures };
  });
  return {
    signature: JSON.stringify([first?.eventBoothId, first?.boothName, boothInfoUrl, first?.boothTaskNote?.version, catalogImages,
      tasks.map(({ row, state }) => [row.taskId, state.version, managedProductLocked({ row, state }), state.settlementFrozen]).sort()]),
    tasks,
    groups,
    values: {
      boothName: first?.boothName ?? '',
      boothInfoUrl,
      boothNote: first?.boothTaskNote?.text ?? '',
      catalogImages,
      customers,
      items,
    },
  };
}

function evaluateChanges(
  { base, values }: Editing,
  revision: string,
  priorityMode: EventPriorityMode,
  requireTaskProducts: boolean,
  locale: SupportedLocale,
): ChangesResult {
  const t = getTasksTranslator(locale);
  const before = base.values;
  const draft: BoothManagementDraft = { boothId: base.tasks[0].row.eventBoothId, expectedEventRevision: revision };
  const finder = values.finder;
  if (finder && (finder.files.some(file => values.catalogImages.includes(file)) || finder.sourceUrl === values.boothInfoUrl)) {
    if (finder.circle !== values.boothName.trim()) return { invalid: t('cfTargetChanged') };
    const row = base.tasks[0].row;
    draft.catalogGuard = {
      boothCode: row.boothCode, boothName: before.boothName.trim() || null,
      boothInfoUrl: before.boothInfoUrl || null, eventDay: row.eventDay ?? null,
    };
  }
  try {
    if (values.boothName !== before.boothName) {
      if ([...values.boothName].length > 200) throw new Error(t('bmeCircleMaxLen'));
      draft.boothName = values.boothName.trim() ? values.boothName : null;
    }
    const nextUrl = values.boothInfoUrl.trim();
    const prevUrl = before.boothInfoUrl.trim();
    if (nextUrl !== prevUrl) {
      if (!nextUrl) draft.boothInfoUrl = null;
      else {
        const normalized = normalizeBoothInfoUrl(nextUrl);
        if (!normalized) return { invalid: t('bmeInvalidUrl'), invalidBoothUrl: true };
        draft.boothInfoUrl = normalized;
      }
    }
    if (values.boothNote !== before.boothNote) draft.boothNote = { text: values.boothNote };
    if (!sameManagementPictures(values.catalogImages, before.catalogImages)) {
      if (values.catalogImages.filter(countsTowardCatalogLimit).length > maxCatalogImages) {
        return { invalid: t('bmeMaxCatalogImages', { max: maxCatalogImages }) };
      }
      draft.catalogImages = values.catalogImages;
      // createBoothManagementWriter 会在发送 RPC 前剥离此字段并用于压缩配置。
      draft.catalogImagesHd = values.catalogImagesHd ?? true;
    }
  } catch (cause) {
    return { invalid: cause instanceof Error ? cause.message : t('bmeCheckBoothData') };
  }
  const groupsByKey = new Map(base.groups.map(group => [group.id, group]));
  const items: BoothManagementItem[] = [];
  for (const { row, state } of base.tasks) {
    const item = values.items[row.taskId];
    const original = before.items[row.taskId];
    const customerKey = customerGroupKey(row);
    const group = groupsByKey.get(customerKey)!;
    const customer = values.customers[customerKey];
    const previousCustomer = before.customers[customerKey];
    let patch: BoothManagementItem;
    try {
      patch = { taskId: row.taskId, version: state.version, ...managedProductChanges(row, original, item, requireTaskProducts, locale) };
    } catch (cause) {
      return { invalid: cause instanceof Error ? cause.message : t('bmeCheckTaskData'), invalidTaskId: row.taskId };
    }
    if (customer.customerName.trim() !== previousCustomer.customerName.trim()) {
      if (!customer.customerName.trim()) {
        return { invalid: t('bmeEnterCustomerName'), invalidCustomerGroupId: customerKey };
      }
      patch.customerName = customer.customerName.trim();
    }
    if (priorityMode !== 'off' && !group.locked && customer.priority && customer.priority !== previousCustomer.priority) patch.priority = customer.priority;
    if (customer.note !== previousCustomer.note) patch.note = customer.note.trim() || null;
    if (!sameManagementPictures(customer.noteImages, previousCustomer.noteImages)) {
      // Retained Storage paths belong to their original task. Upload each new file for each task.
      const own = (row.orderNoteImages ?? []).map(managementImageValue);
      const next = group.pictures.forTask(row.taskId, customer.noteImages);
      if (!sameManagementPictures(next, own)) {
        patch.noteImages = next;
        if (customer.noteImagesHd) patch.noteImagesHd = true;
      }
    }
    if ((patch.note !== undefined || patch.priority) && !patch.noteImages) {
      patch.noteImages = (row.orderNoteImages ?? []).map(managementImageValue);
    }
    if (Object.keys(patch).length > 2) items.push(patch);
  }
  if (items.length > 200) return { invalid: t('bmeMaxDemandsPerSave') };
  if (items.length) draft.items = items;
  if (values.syncBoothToEventDays?.length) draft.syncBoothToEventDays = values.syncBoothToEventDays;
  const hasBoothChange = draft.boothName !== undefined || draft.boothInfoUrl !== undefined || draft.boothNote || draft.catalogImages || draft.items || draft.syncBoothToEventDays;
  return { draft: hasBoothChange ? draft : undefined };
}

function itemIsDirty(current: ItemValues, original: ItemValues): boolean {
  return current.itemName.trim() !== original.itemName.trim()
    || current.quantity !== original.quantity
    || current.referencePrice !== original.referencePrice
    || current.maxPrice !== original.maxPrice
    || !sameManagementPictures(current.productImages, original.productImages);
}

function formatPriceLine(item: ItemValues): string {
  const qtyRaw = item.quantity.normalize('NFKC').trim();
  const qtyDisplay = qtyRaw.length ? qtyRaw : '0';
  const priceRaw = item.referencePrice.normalize('NFKC').trim();
  if (!priceRaw) return `× ${qtyDisplay}`;
  if (/^\d+$/.test(priceRaw)) {
    const value = Number(priceRaw);
    if (Number.isSafeInteger(value)) return `¥${yenFormatter.format(value)} × ${qtyDisplay}`;
  }
  return `${priceRaw} × ${qtyDisplay}`;
}

function ItemEditor({ requireTaskProducts, scope, task, item, writable, dirty, expanded, existingProducts, lockedDays, onToggle, onChange, onOpenTask, onDelete, navigationDisabled }: {
  requireTaskProducts: boolean;
  scope: TaskManagementScope;
  lockedDays?: readonly (string | null)[];
  task: ManagedTask;
  item: ItemValues;
  writable: boolean;
  dirty: boolean;
  expanded: boolean;
  existingProducts: readonly BoothExistingProduct[];
  onToggle: () => void;
  onChange: (values: Partial<ItemValues>) => void;
  onOpenTask: (taskId: string) => void;
  onDelete: () => void;
  navigationDisabled: boolean;
}) {
  const { locale, t } = useTasksMessages();
  const { row, state } = task;
  const locked = managedProductLocked(task);
  const noteDisabled = !writable || !!state.settlementFrozen;
  const taskStatus = managedTaskStatus(task);
  const bodyId = `booth-edit-item-body-${row.taskId}`;
  const displayName = item.itemName.trim() || t('commonPureBoothTask');
  return <fieldset className="booth-edit-item" data-task-id={row.taskId}>
    <div className="booth-edit-item-bar">
      <button type="button" className="booth-edit-item-summary" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
        <ChevronRight size={14} className="booth-edit-item-chevron" aria-hidden="true" />
        <strong className="booth-edit-item-name">{displayName}</strong>
        <span className="booth-edit-item-price ui-mono">{formatPriceLine(item)}</span>
        <span className="task-management-status booth-edit-item-status" data-status={taskStatus}>{tasksPurchaseStatusLabel(taskStatus, locale)}</span>
        {dirty && <span className="booth-edit-item-dirty" title={t('bmeUnsavedChanges')} aria-label={t('bmeUnsavedChanges')} />}
        {locked && <span className="booth-edit-item-lock" title={t('bmeDemandLocked')}><Lock size={13} aria-hidden="true" /></span>}
      </button>
      <button type="button" className="booth-edit-item-jump" disabled={navigationDisabled}
        aria-label={t('bmeOpenTaskDetailAria', { name: displayName })} title={t('tmDetailTitle')} onClick={() => onOpenTask(row.taskId)}>
        <ArrowUpRight size={14} aria-hidden="true" />
        <span className="booth-edit-item-jump-label">{t('bmeDetailShort')}</span>
      </button>
    </div>
    {expanded && <div className="booth-edit-item-body" id={bodyId}>
      {locked && <p className="booth-edit-hint">{state.settlementFrozen || state.settlementLocationLocked ? t('bmeLockReasonSettlement') : t('bmeLockReasonPurchased')}{t('bmeLockSuffix')}</p>}
      <ManagedProductFields requireTaskProducts={requireTaskProducts} scope={scope} row={row} value={item} disabled={noteDisabled} lockDemand={locked} existingProducts={existingProducts} onChange={onChange} />
      {classifyTasksForDeletion([task], lockedDays).canDeleteAll && <Button variant="danger" size="sm" disabled={navigationDisabled} onClick={onDelete}>{t('bmeDeleteDemand')}</Button>}
      {row.boothCustomerNote && <p className="booth-edit-hint">{row.boothCustomerNote}</p>}
    </div>}
  </fieldset>;
}

export default function BoothManagementEditor({ priorityMode = 'three_tier', aiBoothNoteEnabled = false, requireTaskProducts = true, scope, tasks, halls, revision, writable, catalogProducts, onSave, onClose, onDelete, onOpenTask, onAddDemand, onAiAddDemands, onAiApplied, onDirtyChange, lockedDays }: Props) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const circleInputId = useId();
  const notesId = useId();
  const latest = useMemo(() => snapshot(tasks), [tasks]);
  const [urlExpanded, setUrlExpanded] = useState(false);
  const [boothNoteExpanded, setBoothNoteExpanded] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  /** 待上传品书图 File → 稳定数字 ID，避免重渲染时缩略图键抖动。 */
  const pendingImageIds = useRef(new WeakMap<File, number>());
  const nextPendingImageId = useRef(1);
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [aiInitialUrl, setAiInitialUrl] = useState<string | null>(null);
  const [aiAutoOpenKey, setAiAutoOpenKey] = useState(0);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiHasDraft, setAiHasDraft] = useState(false);
  const [dismissedTriggerUrl, setDismissedTriggerUrl] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [findingCatalog, setFindingCatalog] = useState(false);
  const catalogFinderAbort = useRef<AbortController>(undefined);
  const finderTargetRef = useRef<(FindBoothCatalogRequest & { boothId: string; signature: string }) | null>(null);
  const [pendingAiDemands, setPendingAiDemands] = useState<{
    payload: TweetAiApplyPayload;
    metadataSaved: boolean;
  } | null>(null);
  const [expandedTaskIds, setExpandedTaskIds] = useState<Set<string>>(() => new Set());
  const request = useRef<AbortController>(undefined);
  const shell = useRef<HTMLDivElement>(null);
  const mobileSheet = useMobileSheetHost(shell);
  const attempted = useRef<BoothManagementDraft>(undefined);
  const urlToastTimer = useRef<number>(undefined);
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => () => {
    request.current?.abort();
    catalogFinderAbort.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    onDirtyChangeRef.current?.(false);
  }, []);

  function triggerUrlFeedback() {
    setUrlPulseKey(previous => previous + 1);
    setUrlAnnouncement(t('teBoothUrlAutoCaptured'));
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      urlToastTimer.current = undefined;
    }, 3200);
  }

  const base = editing?.base ?? latest;
  const values = editing?.values ?? latest.values;
  const first = base.tasks[0]?.row;
  const stale = !!editing && editing.base.signature !== latest.signature;
  const canEdit = writable && !base.tasks.some(({ state }) => state.settlementFrozen);
  const lockedTarget = { day: first?.eventDay, hallId: halls?.find(h => h.mapId === first?.eventMapId)?.id,
    boothId: first?.eventBoothId, joined: !!first?.joinedBoothIds, partnerCode: first?.joinedBoothCodes?.[1] };
  const crossDay = useCrossDayBooths({ scope, halls, lockedDays }, lockedTarget);
  const syncBoothToEventDays = values.syncBoothToEventDays?.filter(d => crossDay.days.includes(d)) ?? [];
  let draft: BoothManagementDraft | undefined;
  let invalid = '';
  let invalidTaskId: string | undefined;
  let invalidCustomerGroupId: string | undefined;
  let invalidBoothUrl = false;
  if (editing) {
    const result = evaluateChanges({ ...editing, values: { ...values, syncBoothToEventDays } }, revision, priorityMode, requireTaskProducts, locale);
    draft = result.draft;
    invalid = result.invalid ?? '';
    invalidTaskId = result.invalidTaskId;
    invalidCustomerGroupId = result.invalidCustomerGroupId;
    invalidBoothUrl = !!result.invalidBoothUrl;
  }
  const dirty = !!draft || !!invalid;

  useEffect(() => { onDirtyChangeRef.current?.(dirty); }, [dirty]);

  const taskProductRows = useMemo(() => base.tasks.map(task => {
    const current = values.items[task.row.taskId];
    const rawPrice = current?.referencePrice.normalize('NFKC').trim() ?? '';
    const referenceUnitPriceMinor = current
      ? (rawPrice && /^\d+$/u.test(rawPrice) && Number.isSafeInteger(Number(rawPrice)) ? Number(rawPrice) : null)
      : task.row.referenceUnitPriceMinor;
    return {
      taskId: task.row.taskId,
      itemName: current?.itemName ?? task.row.itemName,
      referenceUnitPriceMinor,
      maxUnitPriceMinor: task.row.maxUnitPriceMinor,
      customerDemandId: task.row.customerDemandId,
    };
  }), [base.tasks, values.items]);

  const existingProductsByTaskId = useMemo(() => {
    const map = new Map<string, BoothExistingProduct[]>();
    for (const task of base.tasks) {
      map.set(task.row.taskId, mergeBoothExistingProducts({
        catalogProducts: [...(catalogProducts ?? []), ...(values.crossDayProducts ?? [])],
        rows: taskProductRows.filter(row => row.taskId !== task.row.taskId),
      }));
    }
    return map;
  }, [catalogProducts, base.tasks, taskProductRows, values.crossDayProducts]);

  function update(change: (values: Values) => Values) {
    if (!canEdit || busy || stale || conflict) return;
    attempted.current = undefined;
    setError('');
    setSaved(false);
    setConfirmClose(false);
    setEditing(previous => ({ base: previous?.base ?? latest, values: change(previous?.values ?? latest.values) }));
  }

  function toggleExpanded(taskId: string) {
    setExpandedTaskIds(previous => {
      const next = new Set(previous);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || conflict || !canEdit || (stale && !attempted.current)) return;
    if (invalid) {
      setError(invalid);
      if (invalidBoothUrl) {
        setUrlExpanded(true);
      } else if (invalidTaskId) {
        const target = invalidTaskId;
        setExpandedTaskIds(previous => {
          if (previous.has(target)) return previous;
          const next = new Set(previous);
          next.add(target);
          return next;
        });
        requestAnimationFrame(() => {
          const selector = `[data-task-id="${CSS.escape(target)}"]`;
          const container = document.querySelector<HTMLElement>(selector);
          const focusable = container?.querySelector<HTMLElement>('[data-product-name], input, textarea');
          focusable?.scrollIntoView({ block: 'nearest' });
          focusable?.focus();
        });
      } else if (invalidCustomerGroupId) {
        const targetGroup = invalidCustomerGroupId;
        requestAnimationFrame(() => {
          const selector = `[data-customer-group="${CSS.escape(targetGroup)}"]`;
          const container = document.querySelector<HTMLElement>(selector);
          const focusable = container?.querySelector<HTMLElement>('input');
          focusable?.scrollIntoView({ block: 'nearest' });
          focusable?.focus();
        });
      }
      return;
    }
    const command = attempted.current ?? draft;
    if (!command) return;
    const lifetime = new AbortController();
    request.current = lifetime;
    attempted.current = command;
    setBusy(true);
    setError('');
    try {
      await onSave(command, lifetime.signal);
      if (lifetime.signal.aborted) return;
      attempted.current = undefined;
      setEditing(undefined);
      setSaved(true);
      setConfirmClose(false);
      setPendingAiDemands(previous => (previous ? { ...previous, metadataSaved: true } : null));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      if (cause instanceof BoothManagementConflictError) {
        attempted.current = undefined;
        setConflict(true);
      }
      setError(cause instanceof Error ? cause.message : t('bmeSaveBoothError'));
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  if (!first) {
    finderTargetRef.current = null;
    return <p className="task-management-empty">{t('bmeNoTasksLeft')}</p>;
  }
  const boothPhoto = taskBoothPhoto(first);
  const inputsDisabled = !canEdit || busy || stale || conflict;
  const catalogMissing = !values.catalogImages.length && !base.values.catalogImages.length;
  finderTargetRef.current = !inputsDisabled && catalogMissing && first.boothIsMapped !== false ? {
    boothId: first.eventBoothId, signature: base.signature,
    boothCode: first.boothCode, boothName: values.boothName.trim() || null,
    hallName: first.hallName, eventDay: first.eventDay ?? null,
    boothInfoUrl: values.boothInfoUrl.trim() || null,
    existingItems: base.tasks.map(item => values.items[item.row.taskId].itemName.trim()).filter(Boolean).slice(0, 10),
  } : null;
  const supportsBoothInfoUrl = Object.hasOwn(first, 'boothInfoUrl');
  const urlEditable = !inputsDisabled && supportsBoothInfoUrl;
  const navigationDisabled = busy;
  const lockedLocationLabel = [displayCode(first.boothCode) || t('commonUnmatchedBooth'), first.venueName, first.hallName].filter(Boolean).join(' · ');
  const aiBoothContext: TweetAiBoothContext = {
    lockLocation: true,
    crossDay: { scope, halls, lockedDays, lockedTarget },
    lockedLocationLabel,
    lockedHasCatalogImages: values.catalogImages.length > 0,
  };
  const detectedQuickSourceUrl = detectPublicAutofillUrlFromInput(values.boothInfoUrl)?.canonicalUrl
    ?? detectPublicAutofillUrlFromInput(values.boothName)?.canonicalUrl
    ?? null;
  const quickTriggerUrl = detectedQuickSourceUrl && detectedQuickSourceUrl !== dismissedTriggerUrl
    ? detectedQuickSourceUrl
    : null;

  // ── 社团名＋摊位链接 ──
  const boothUrlEval = evaluateBoothUrlDraft(values.boothInfoUrl, base.values.boothInfoUrl);
  const boothNameError = values.boothName && [...values.boothName].length > 200 ? t('bmeCircleMaxLen') : undefined;

  function writeBoothUrl(next: string) {
    if (!urlEditable) return;
    update(previous => ({ ...previous, boothInfoUrl: next }));
    const source = detectPublicAutofillUrlFromInput(next);
    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
  }

  // ── 同摊备注／品书图 ──
  const savedCatalogImages = taskCatalogImages(first);
  const originalCatalogImages = [...savedCatalogImages, ...values.catalogImages.flatMap(value =>
    typeof value === 'string' && !savedCatalogImages.some(i => managementImageValue(i) === value)
      ? [{ path: value, url: '', alt: t('teReferencedCatalogImage') }] : [])];
  const existingCatalogImages = originalCatalogImages.filter(image => values.catalogImages.includes(managementImageValue(image)));
  const pendingCatalogImages: PendingCatalogImage[] = values.catalogImages
    .filter((image): image is File => typeof image !== 'string')
    .map(file => ({ id: pendingImageId(file), file }));
  function pendingImageId(file: File) {
    let id = pendingImageIds.current.get(file);
    if (id === undefined) {
      id = nextPendingImageId.current++;
      pendingImageIds.current.set(file, id);
    }
    return id;
  }

  function addCatalogImages(files: File[]) {
    if (!files.length || inputsDisabled) return;
    const room = maxCatalogImages - values.catalogImages.filter(countsTowardCatalogLimit).length;
    const accepted: File[] = [];
    let problem = '';
    for (const file of files) {
      if (accepted.length >= room) { problem = t('mteMaxCatalogImages', { max: maxCatalogImages }); break; }
      try {
        checkDemandImageInput(file);
        accepted.push(file);
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : t('teImgUnusable');
      }
    }
    setCatalogError(problem);
    if (!accepted.length) return;
    const precompress = catalogDemandImageOptions(values.catalogImagesHd ?? true);
    accepted.forEach(file => { void precompressDemandImage(file, precompress); });
    setBoothNoteExpanded(true);
    update(previous => ({ ...previous, catalogImages: [...previous.catalogImages, ...accepted] }));
  }

  function removeExistingCatalogImage(imageKey: string) {
    const target = originalCatalogImages.find(image => catalogImageKey(image) === imageKey);
    if (!target) return;
    const value = managementImageValue(target);
    setCatalogError('');
    update(previous => ({ ...previous, catalogImages: previous.catalogImages.filter(image => image !== value) }));
  }

  function removePendingCatalogImage(id: string | number) {
    const target = pendingCatalogImages.find(image => image.id === id)?.file;
    if (!target) return;
    setCatalogError('');
    update(previous => ({ ...previous, catalogImages: previous.catalogImages.filter(image => image !== target) }));
  }

  function forwardAiDemands(payload: TweetAiApplyPayload, includeBoothMetadata: boolean) {
    if (!onAiAddDemands) return;
    onAiAddDemands({
      ...payload,
      eventDay: null,
      hallId: null,
      hallName: null,
      boothCode: null,
      boothMatch: null,
      ...(includeBoothMetadata
        ? {}
        : {
            crossDaySource: undefined,
            syncBoothToEventDays: undefined,
            circleName: null,
            boothInfoUrl: null,
            boothNotice: null,
            catalogImageFiles: [],
            uploadCatalogImages: false,
          }),
    });
  }

  function applyCandidate(candidate: CrossDayBoothCandidate) {
    update(previous => ({ ...previous, boothName: candidate.boothName || previous.boothName,
      boothInfoUrl: candidate.boothInfoUrl || candidate.boothURL || previous.boothInfoUrl,
      boothNote: candidate.note?.text || previous.boothNote, crossDayProducts: candidate.existingProducts,
      catalogImages: [...new Set([...previous.catalogImages, ...reusablePaths(candidate)])],
    }));
    setBoothNoteExpanded(true);
  }

  function handleAiApply(payload: TweetAiApplyPayload) {
    setAiNotice('');
    if (onAiAddDemands && !dirty && payload.products.length > 0) {
      onAiApplied?.();
      forwardAiDemands(payload, true);
      return;
    }
    const result = computeBoothEditorMetadataUpdate({
      current: {
        boothName: values.boothName,
        boothInfoUrl: values.boothInfoUrl,
        boothNote: values.boothNote,
        catalogImages: values.catalogImages,
      },
      supportsBoothInfoUrl,
      payload,
      maxCatalogImages,
      validateFile: checkDemandImageInput,
    });
    const changed = result.changed || !!payload.crossDaySource || !!payload.syncBoothToEventDays?.length;
    if (changed) {
      const precompress = catalogDemandImageOptions(values.catalogImagesHd ?? true);
      for (const image of result.next.catalogImages) {
        if (typeof image !== 'string' && !values.catalogImages.includes(image)) {
          void precompressDemandImage(image, precompress);
        }
      }
      update(previous => ({
        ...previous,
        boothName: result.next.boothName,
        boothInfoUrl: result.next.boothInfoUrl,
        boothNote: result.next.boothNote,
        catalogImages: [...new Set([...result.next.catalogImages, ...reusablePaths(payload.crossDaySource)])],
        crossDayProducts: payload.crossDaySource?.existingProducts ?? previous.crossDayProducts,
        syncBoothToEventDays: payload.syncBoothToEventDays ?? previous.syncBoothToEventDays,
      }));
      if (payload.crossDaySource || result.next.boothNote !== values.boothNote || !sameManagementPictures(result.next.catalogImages, values.catalogImages)) {
        setBoothNoteExpanded(true);
      }
    }
    if ((payload.products.length > 0 || !requireTaskProducts) && onAiAddDemands) {
      if (!dirty && !changed) {
        onAiApplied?.();
        forwardAiDemands(payload, false);
        return;
      }
      setPendingAiDemands({ payload, metadataSaved: false });
      onAiApplied?.();
      return;
    }
    if (changed) {
      setAiNotice(t('bmeAiDraftFilled'));
    } else if (payload.products.length > 0 && !onAiAddDemands) {
      setAiNotice(t('bmeAiCannotAppend'));
    } else {
      setAiNotice(t('bmeAiAlreadyComplete'));
    }
    onAiApplied?.();
  }

  async function handleSingleFindCatalog() {
    const target = finderTargetRef.current;
    if (!target || findingCatalog) return;
    catalogFinderAbort.current?.abort();
    const ctrl = new AbortController();
    catalogFinderAbort.current = ctrl;
    setFindingCatalog(true);
    setAiNotice(t('cfSingleSearching'));
    setError('');
    try {
      const result = await findBoothCatalog(scope, { ...target, locale }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const current = finderTargetRef.current;
      if (!current || current.signature !== target.signature || !catalogTargetMatches(target, current)) {
        setAiNotice(t('cfTargetChanged'));
        return;
      }
      const review = (notice: string) => [notice, catalogReviewDetails(result, t)].filter(Boolean).join(' · ');
      if (result.editionMismatch) {
        setAiNotice(review(t('cfSingleEditionMismatch', { edition: result.detectedEventLabel || '—' })));
        return;
      }
      if (result.confidence === 'none' || result.images.length === 0) {
        setAiNotice(review(t('cfSingleNotFound', { reason: result.reason || t('cfBatchConfNone') })));
        return;
      }
      const files = result.images.slice(0, 3).map((img, i) => catalogFinderImageToFile(img, target.boothCode, i));
      const sourceUrl = supportsBoothInfoUrl && !target.boothInfoUrl && !base.values.boothInfoUrl
        ? normalizeBoothInfoUrl(result.sourceUrl) : null;
      update(previous => previous.catalogImages.length || previous.boothName.trim() !== (target.boothName ?? '')
        || previous.boothInfoUrl.trim() !== (target.boothInfoUrl ?? '') ? previous : ({
        ...previous, catalogImages: files, catalogImagesHd: true,
        finder: { files, sourceUrl, circle: previous.boothName.trim() },
        ...(sourceUrl ? { boothInfoUrl: sourceUrl } : {}),
      }));
      setBoothNoteExpanded(true);
      setAiNotice(review(t(result.confidence === 'high' ? 'cfSingleFoundHigh' : 'cfSingleFoundMedium', { count: files.length })));
    } catch (cause) {
      if (ctrl.signal.aborted) return;
      const code = cause instanceof Error ? cause.message : '';
      if (code === 'QUOTA_EXCEEDED') setError(t('cfQuotaExceeded'));
      else if (code === 'REFUND_PENDING') setError(t('cfRefundPending'));
      else if (code === 'SEARCH_UNAVAILABLE') setError(t('cfSearchUnavailable'));
      else if (code === 'RATE_LIMITED') setError(t('cfRateLimited'));
      else if (code === 'FORBIDDEN') setError(t('cfForbidden'));
      else if (code === 'UNAVAILABLE') setError(t('cfUnavailable'));
      else setError(t('cfSingleFailed'));
      setAiNotice('');
    } finally {
      if (catalogFinderAbort.current === ctrl) catalogFinderAbort.current = undefined;
      if (!ctrl.signal.aborted) setFindingCatalog(false);
    }
  }

  const aiTrigger = canEdit && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={inputsDisabled}
      scene={mobileSheet.scene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  const findCatalogTrigger = canEdit && first.boothIsMapped !== false && catalogMissing && (
    <Button
      type="button"
      variant="tonal"
      size="sm"
      scene={mobileSheet.scene}
      loading={findingCatalog}
      disabled={inputsDisabled || findingCatalog}
      title={t('cfSingleBtnTitle')}
      onClick={() => void handleSingleFindCatalog()}
    >
      <Sparkles size={13} aria-hidden="true" />
      {t('cfSingleBtn')}
    </Button>
  );
  return <div className="booth-edit-shell" ref={shell}>
    {mobileSheet.actionSlot && createPortal(<>{findCatalogTrigger}{aiTrigger}</>, mobileSheet.actionSlot)}
    <header className="booth-edit-header">
      <div>
        {!mobileSheet.inSheet && <h2>{t('bmeEditBoothHeading')}</h2>}
        <p className="booth-edit-location-title"><strong>{displayCode(first.boothCode) || t('commonUnmatchedBooth')}</strong>
          {values.boothName && <span className="task-management-circle-name">{values.boothName}</span>}
          {first.joinedBoothIds && <span className="task-entry-joined-tag">{t('commonJoinedBooth')}</span>}
        </p>
        <p className="booth-edit-hint">{[first.eventDay, first.venueName, first.hallName].filter(Boolean).join(' · ')}</p>
      </div>
      {!mobileSheet.inSheet && <div className="booth-edit-header-actions">
        {findCatalogTrigger}
        {aiTrigger}
        <button type="button" className="task-entry-icon" disabled={busy} aria-label={t('bmeCloseEditAria')} onClick={() => {
          if (onDirtyChange) onClose();
          else if (dirty) setConfirmClose(true);
          else onClose();
        }}><X size={17} /></button>
      </div>}
    </header>
    {canEdit && (
      <TweetAiAutofillPanel
        aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
        client={scope.client}
        scope={{ kind: 'member', teamId: scope.teamId, eventId: scope.eventId }}
        initialTweetUrl={aiInitialUrl}
        autoOpenKey={aiAutoOpenKey}
        expanded={aiExpanded}
        onExpandedChange={setAiExpanded}
        hideCollapsedBar
        onDraftStateChange={setAiHasDraft}
        boothContext={aiBoothContext}
        mode={onAiAddDemands ? 'full' : 'booth_metadata_only'}
        allowCatalogImageUpload={canEdit}
        confirmInModal={!mobileSheet.inSheet}
        scene={mobileSheet.scene}
        compact
        disabled={inputsDisabled}
        onApply={handleAiApply}
      />
    )}
    {aiNotice && <p className="booth-edit-hint" role="status">{aiNotice}</p>}
    {values.finder && <Button variant="ghost" size="sm" disabled={inputsDisabled} onClick={() => {
      update(previous => {
        const { finder, ...rest } = previous;
        if (!finder) return previous;
        return {
          ...rest,
          catalogImages: rest.catalogImages.filter(image => typeof image === 'string' || !finder.files.includes(image)),
          boothInfoUrl: rest.boothInfoUrl === finder.sourceUrl ? '' : rest.boothInfoUrl,
        };
      });
      setAiNotice('');
    }}>{t('cfUndoFill')}</Button>}
    {pendingAiDemands && onAiAddDemands && (
      <div className="booth-edit-ai-handoff" role="status">
        <p>
          {!pendingAiDemands.payload.products.length
            ? t('bmeAiPendingNoProducts')
            : pendingAiDemands.metadataSaved
            ? t('bmeAiPendingSavedProducts', { count: pendingAiDemands.payload.products.length })
            : t('bmeAiPendingDraftProducts', { count: pendingAiDemands.payload.products.length })}
        </p>
        <div className="booth-edit-ai-handoff-actions">
          <Button
            type="button"
            variant={pendingAiDemands.metadataSaved ? 'primary' : 'secondary'}
            size="sm"
            scene="crisp"
            disabled={navigationDisabled}
            onClick={() => {
              const currentPending = pendingAiDemands;
              if (currentPending.metadataSaved) setPendingAiDemands(null);
              forwardAiDemands(currentPending.payload, !currentPending.metadataSaved);
            }}
          >
            <Plus size={13} aria-hidden="true" />
            {pendingAiDemands.metadataSaved ? t('bmeBringProductsToAdd') : t('bmeGoAddTask')}
          </Button>
          <button
            type="button"
            className="task-entry-icon"
            aria-label={t('bmeDismissPendingAi')}
            onClick={() => setPendingAiDemands(null)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    )}
    <form className="booth-edit" aria-label={t('bmeEditBoothHeading')} onSubmit={submit}>
    {confirmClose && !onDirtyChange && <div className="task-management-inline-error" role="status">
      <p>{t('bmeUnsavedNotice')}</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={onClose}>{t('bmeDiscardAndClose')}</Button>
      <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConfirmClose(false)}>{t('bmeContinueEditing')}</Button>
    </div>}

    <section className="booth-edit-info" aria-label={t('bmeBoothInfoSection')}>
      {/* 社团名（全宽）＋右上链接胶囊，下方平滑展开链接框 */}
      <BoothCircleLinkField
        circleId={circleInputId}
        circleNameValue={values.boothName}
        existingBoothName={null}
        boothName={values.boothName !== base.values.boothName ? values.boothName : undefined}
        nameChangeUnconfirmed={false}
        boothNameError={boothNameError}
        circleDisabled={inputsDisabled}
        urlDisabled={!urlEditable}
        supportsBoothInfoUrl={supportsBoothInfoUrl}
        urlValue={boothUrlEval.valid ? boothUrlEval.value : null}
        urlRawInput={values.boothInfoUrl}
        urlError={!boothUrlEval.valid ? t('burlInvalidUrl') : null}
        urlExpanded={urlExpanded}
        onUrlExpandedChange={setUrlExpanded}
        onUrlRawChange={writeBoothUrl}
        onUrlClear={() => writeBoothUrl('')}
        onPasteUrlExtracted={url => {
          if (!urlEditable) return;
          writeBoothUrl(url);
          triggerUrlFeedback();
        }}
        urlPulseKey={urlPulseKey}
        urlAnnouncement={urlAnnouncement}
        circleExpanded={false}
        onCircleExpandedChange={() => {}}
        allowCompact={false}
        circleUntouched={values.boothName === base.values.boothName}
        onCircleNameChange={next => update(previous => ({ ...previous, boothName: next }))}
        onCircleNameCollapse={() => update(previous => ({ ...previous, boothName: base.values.boothName }))}
        onConfirmNameChange={() => {}}
        afterUrlSlot={canEdit && quickTriggerUrl ? (
          <TweetUrlQuickTrigger
            tweetUrl={quickTriggerUrl}
            disabled={inputsDisabled}
            scene={mobileSheet.scene}
            compact
            onTrigger={(canonicalUrl: string) => {
              setAiInitialUrl(canonicalUrl);
              setAiAutoOpenKey(previous => previous + 1);
            }}
            onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
          />
        ) : null}
        scene={mobileSheet.scene}
      />
      {/* 方案 A：摊位备注与品书图共享抽屉条（默认收起） */}
      {canEdit && <CrossDayBoothSyncControls {...crossDay} disabled={inputsDisabled} selected={syncBoothToEventDays}
        onChange={days => update(previous => ({ ...previous, syncBoothToEventDays: days }))} onUse={applyCandidate} />}
      <BoothSharedNoteDrawer
        scope={scope}
        boothValid
        editable={canEdit}
        canRemoveExisting
        disabled={inputsDisabled}
        noteId={notesId}
        noteText={values.boothNote}
        onNoteTextChange={boothNote => update(previous => ({ ...previous, boothNote }))}
        existingImages={existingCatalogImages}
        onRemoveExistingImage={removeExistingCatalogImage}
        pendingImages={pendingCatalogImages}
        onAddImages={addCatalogImages}
        onRemovePendingImage={removePendingCatalogImage}
        catalogImagesHd={values.catalogImagesHd ?? true}
        onCatalogImagesHdChange={hd => {
          const precompress = catalogDemandImageOptions(hd);
          for (const image of pendingCatalogImages) {
            void precompressDemandImage(image.file, precompress);
          }
          update(previous => ({ ...previous, catalogImagesHd: hd }));
        }}
        expanded={boothNoteExpanded}
        onExpandedChange={setBoothNoteExpanded}
        imageError={catalogError || undefined}
        scene={mobileSheet.scene}
      />
      {boothPhoto && <section className="booth-edit-booth-photo" aria-label={t('tmBoothPhotoLabel')}>
        <strong>{t('tmBoothPhotoLabel')}</strong>
        <FieldDemandGallery {...scope} images={[boothPhoto]} label={t('tmBoothPhotoLabel')} />
      </section>}
    </section>

    <div className="booth-edit-demand-header">
      <h3>{t('bmeCustomerDemandsSection')}</h3>
      {onAddDemand && <Button variant="tonal" size="sm" scene={mobileSheet.scene} disabled={navigationDisabled} onClick={onAddDemand}>
        <Plus size={14} aria-hidden="true" />{t('bmeAddCustomerDemand')}
      </Button>}
    </div>
    {base.groups.map(group => {
      const customer = values.customers[group.id];
      const changeCustomer = (next: Partial<CustomerValues>) => update(previous => ({ ...previous,
        customers: { ...previous.customers, [group.id]: { ...previous.customers[group.id], ...next } },
      }));
      return <section key={group.id} className="booth-edit-customer" data-customer-group={group.id} aria-label={customer.customerName || t('bmeCustomerDemandsSection')}>
        {/* 客户名＋优先级自适应同行 → 商品清单 → 订单备注，与添加／单项编辑面板同序 */}
        <div className="booth-edit-customer-fields">
          <div className="task-demand-pair-scope">
            <div className="task-demand-pair" data-priority-mode={priorityMode}>
              <label><span className="task-demand-pair__label">{t('bmeCustomerNameLabel')}</span><input value={customer.customerName} maxLength={200} disabled={inputsDisabled || group.locked}
                onChange={event => changeCustomer({ customerName: event.target.value })} /></label>
              <TaskPriorityPicker mode={priorityMode} value={customer.priority}
                originalValue={base.values.customers[group.id].priority}
                disabled={inputsDisabled || group.locked} mixed={!customer.priority}
                onChange={priority => changeCustomer({ priority })} />
            </div>
          </div>
        </div>
        {group.tasks.map(task => {
          const item = values.items[task.row.taskId];
          const original = base.values.items[task.row.taskId];
          const dirtyItem = itemIsDirty(item, original) || invalidTaskId === task.row.taskId;
          return <ItemEditor requireTaskProducts={requireTaskProducts} key={task.row.taskId} scope={scope} task={task} item={item}
            onDelete={() => onDelete([task])} writable={!inputsDisabled} dirty={dirtyItem}
            expanded={expandedTaskIds.has(task.row.taskId)}
            existingProducts={existingProductsByTaskId.get(task.row.taskId) ?? []}
            lockedDays={lockedDays}
            onToggle={() => toggleExpanded(task.row.taskId)}
            navigationDisabled={navigationDisabled} onOpenTask={onOpenTask} onChange={next => update(previous => ({
              ...previous, items: { ...previous.items, [task.row.taskId]: { ...previous.items[task.row.taskId], ...next } },
            }))} />;
        })}
        <CustomerOrderNoteField scope={scope} original={group.pictures.images} note={customer.note} noteImages={customer.noteImages} noteImagesHd={customer.noteImagesHd}
          countImages={selected => group.tasks.reduce((max, task) => Math.max(max, group.pictures.forTask(task.row.taskId, selected).length), 0)}
          disabled={inputsDisabled} onChange={changeCustomer} />
      </section>;
    })}

    {!canEdit && <p className="booth-edit-hint" role="status">{t('bmeCannotEditBooth')}</p>}
    {(stale || conflict) && <div className="task-management-inline-error" role="status">
      <p>{stale && attempted.current ? t('bmeUpdatedRetryHint') : t('bmeUpdatedKeepInputHint')}</p>
      {!stale && <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={() => {
        setConflict(false);
        setError('');
      }}>{t('bmeContinueOnLatestRev')}</Button>}
      <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={() => {
        setEditing(undefined);
        attempted.current = undefined;
        setConflict(false);
        setError('');
      }}>{t('bmeDiscardAndLoadLatest')}</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {saved && <p className="task-management-success" role="status">{t('bmeBoothSaved')}</p>}
    <footer className="booth-edit-actions" data-layout={mobileSheet.inSheet ? 'sheet' : 'desktop'}>
      <Button variant="danger" size="sm" scene={mobileSheet.scene} disabled={busy || stale} onClick={() => onDelete(tasks)}>{t('bmeDeleteAllBoothTasks')}</Button>
      <Button type="submit" variant="primary" size="sm" scene={mobileSheet.scene} loading={busy}
        disabled={!canEdit || busy || conflict || (!dirty && !attempted.current) || (stale && !attempted.current)}>
        {busy ? t('commonSaving') : t('bmeSaveBoothBtn')}
      </Button>
    </footer>
  </form>
  </div>;
}
