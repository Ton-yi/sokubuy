import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, ImagePlus, Plus, X } from 'lucide-react';
import { BoothManagementConflictError, createBoothManagementWriter } from '../lib/booth-management.ts';
import { resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import type { BoothExistingProduct } from '../lib/booth-product-catalog.ts';
import { customerNameKey, readLastSelectedCustomerName } from '../lib/customer-selection-memory.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import {
  buildFieldTempCustomerChips,
  readFieldTempLastCustomerName,
  writeFieldTempLastCustomerName,
} from '../lib/task-entry-ux.ts';
import {
  FieldWriteRejectedError,
  loadFieldOperations,
  withFieldRequestDeadline,
  type FieldOperation,
} from '../lib/field-operations.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { catalogDemandImageOptions, checkDemandImageInput, createDemandImagePreparer, demandImagePath, precompressDemandImage, uploadPreparedDemandImages, type FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { fieldInteger } from '../lib/field-money.ts';
import { loadTaskEntryBoothMeta, loadTaskEntryCatalog } from '../lib/task-entry.ts';
import {
  buildFieldBoothCatalogScopeKey,
  extractBoothMetaFromCatalog,
  resolveFieldBoothMetaReadStrategy,
  type CachedFieldBoothCatalog,
} from '../lib/task-catalog-throttle.ts';
import {
  buildFieldTempProductsFromAi,
  computeFieldBoothFillIfEmptyDraft,
  matchFieldTempTargetBooth,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  resolveFieldTempBoothStateForAi,
  type FieldBoothExistingMeta,
  type FieldTempProductRow,
  type FieldTempSelectedImage,
} from '../lib/tweet-ai-entry-adapters.ts';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import FieldTempBoothPicker from './FieldTempBoothPicker.tsx';
import type { FieldActivity } from './live-field/FieldSheet.tsx';
import ProductQuickPresetBar from './ProductQuickPresetBar.tsx';
import ProductQuickPresetDialog from './ProductQuickPresetDialog.tsx';
import TweetAiAutofillPanel, {
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import { useTeamProductQuickPresets } from './useTeamProductQuickPresets.ts';
import './field-temporary-order.css';

type AddCommand = Extract<FieldOperation, { type: 'add' }>;

type PendingBoothMetaDraft = {
  boothName: string | null;
  boothInfoUrl: string | null;
  catalogImages: FieldTempSelectedImage[];
};

type FieldItemAttempt = {
  opId: string;
  commandKey: string;
  uncertain: boolean;
};

const FIELD_BOOTH_CATALOG_CACHE = new Map<string, CachedFieldBoothCatalog>();
const MAX_CACHED_FIELD_CATALOGS = 4;

function putCachedFieldBoothCatalog(entry: CachedFieldBoothCatalog) {
  FIELD_BOOTH_CATALOG_CACHE.delete(entry.key);
  FIELD_BOOTH_CATALOG_CACHE.set(entry.key, entry);
  while (FIELD_BOOTH_CATALOG_CACHE.size > MAX_CACHED_FIELD_CATALOGS) {
    const oldest = FIELD_BOOTH_CATALOG_CACHE.keys().next().value;
    if (oldest === undefined) break;
    FIELD_BOOTH_CATALOG_CACHE.delete(oldest);
  }
}

async function readConsistentFieldBoothMeta(
  scope: FieldTaskLocationScope,
  cacheKey: string,
  targetBoothId: string,
  physicalBoothId: string,
  fallbackMeta: FieldBoothExistingMeta,
  signal: AbortSignal,
): Promise<{ revision: string; existing: FieldBoothExistingMeta } | null> {
  const point = await withFieldRequestDeadline(signal, deadline => loadTaskEntryBoothMeta(scope, targetBoothId, deadline));
  if (point) {
    const { booth, revision } = point;
    const selected = booth.joinedBooth?.id === targetBoothId ? booth.joinedBooth : booth;
    return {
      revision,
      existing: {
        boothName: fallbackMeta.boothName || selected.boothName?.trim() || null,
        boothInfoUrl: fallbackMeta.boothInfoUrl || resolveBoothInfoUrl(selected),
        hasCatalogImages: fallbackMeta.hasCatalogImages || !!selected.catalogImages?.length || !!selected.note?.images.length,
      },
    };
  }
  // Legacy servers lack the atomic point RPC. Bracket their catalog with revision checks.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapBefore = await withFieldRequestDeadline(signal, deadline =>
      loadFieldOperations(scope.client, scope.teamId, scope.eventId, deadline, scope.userId));
    const [catalog, snapAfter] = await withFieldRequestDeadline(signal, deadline => Promise.all([
      loadTaskEntryCatalog(scope, deadline, { loadAllDays: true }),
      loadFieldOperations(scope.client, scope.teamId, scope.eventId, deadline, scope.userId),
    ]));
    if (snapBefore.revision !== snapAfter.revision) continue;

    putCachedFieldBoothCatalog({
      key: cacheKey,
      revision: snapAfter.revision,
      fetchedAt: Date.now(),
      catalog,
    });
    return {
      revision: snapAfter.revision,
      existing: extractBoothMetaFromCatalog(catalog, targetBoothId, physicalBoothId, fallbackMeta, resolveBoothInfoUrl),
    };
  }
  return null;
}

const MAX_ITEMS = 50;
const MAX_CATALOG_IMAGES = 4;
const DEFAULT_CUSTOMER_LABEL = '现场追加';
const DEFAULT_CUSTOMER_KEY = customerNameKey(DEFAULT_CUSTOMER_LABEL);
const EMPTY_TASK_COUNTS: ReadonlyMap<string, number> = new Map();

function blankProductRow(): FieldTempProductRow {
  return {
    id: operationId(),
    taskId: operationId(),
    name: '',
    price: '',
    quantity: '1',
    limit: '',
    images: [],
    hdImages: false,
  };
}

export default function FieldTemporaryOrder({
  client,
  teamId,
  eventId,
  userId,
  activity,
  hallId,
  boothCode,
  joinedBooths,
  busy,
  canManageEvent = false,
  aiBoothNoteEnabled = false, requireTaskProducts = true,
  revision,
  boothMetaIndex,
  authoritativeBoothIds,
  aiExpanded,
  onAiExpandedChange,
  onAiDraftStateChange,
  onSave,
  onSaveItem,
  onBatchFinished,
  onBusyChange,
  customerCandidates,
  customerTaskCounts,
  getBoothExistingProducts,
}: FieldTaskLocationScope & {
  activity: FieldActivity;
  hallId?: string;
  boothCode?: string;
  busy: boolean;
  canManageEvent?: boolean;
  aiBoothNoteEnabled?: boolean;
  requireTaskProducts?: boolean;
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  /** Latest event snapshot revision already loaded by the parent field view. */
  revision?: string;
  boothMetaIndex?: ReadonlyMap<string, FieldBoothExistingMeta>;
  /** Booth IDs whose metadata in `boothMetaIndex` was derived from live tasks on the current map. */
  authoritativeBoothIds?: ReadonlySet<string>;
  aiExpanded?: boolean;
  onAiExpandedChange?: (expanded: boolean) => void;
  onAiDraftStateChange?: (hasDraft: boolean) => void;
  onSave: (command: AddCommand) => Promise<boolean>;
  onSaveItem?: (command: AddCommand, opId: string, signal: AbortSignal) => Promise<{ revision: string }>;
  onBatchFinished?: (summary: { count: number; metadataWarning?: string }) => void;
  onBusyChange?: (busy: boolean) => void;
  /** Existing customer names in this event, used for the quick-pick chips. */
  customerCandidates?: readonly string[];
  /** Task count per customer name in this event, used to rank the quick-pick chips. */
  customerTaskCounts?: ReadonlyMap<string, number>;
  /** Existing products already recorded for a booth (preserving price conflict metadata), used for product-name autocomplete. */
  getBoothExistingProducts?: (boothId: string) => readonly BoothExistingProduct[];
}) {
  const formId = useId();
  // Every existing joined booth is selectable through FieldTempBoothPicker, so the AI match no longer gates options.
  const [, setAiMatchedJoinedId] = useState<string | null>(null);
  const [boothId, setBoothId] = useState(() => {
    let halfOf: FieldJoinedBooth | undefined;
    for (const joined of joinedBooths.values()) {
      if (joined.code === boothCode) return joined.id;
      if (!halfOf && joined.halves.some(half => half.code === boothCode)) halfOf = joined;
    }
    return halfOf?.id ?? activity.map.units.find(unit => unit.code === boothCode)?.id ?? '';
  });
  // Halves of a joined booth are only selectable through the joined booth itself.
  const occupiedHalfIds = useMemo(() => {
    const ids = new Set<string>();
    for (const joined of joinedBooths.values()) {
      ids.add(joined.halves[0].id);
      ids.add(joined.halves[1].id);
    }
    return ids;
  }, [joinedBooths]);
  const availableIds = useMemo(() => {
    const ids = new Set<string>();
    for (const joined of joinedBooths.values()) ids.add(joined.id);
    for (const unit of activity.map.units) if (!occupiedHalfIds.has(unit.id)) ids.add(unit.id);
    return ids;
  }, [activity.map.units, joinedBooths, occupiedHalfIds]);
  // A half that was joined while the form stayed open is stale: show the reselect notice instead of hitting 23P01.
  const currentBoothId = availableIds.has(boothId) ? boothId : '';
  // Booth the staged AI booth metadata belongs to; invalidating the input must not drop it.
  const metaBoothIdRef = useRef(boothId);
  const scope = useMemo(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const boothWriter = useMemo(() => createBoothManagementWriter(scope), [scope]);
  const quickPresets = useTeamProductQuickPresets(scope);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [items, setItems] = useState<FieldTempProductRow[]>(() => [blankProductRow()]);
  const [customer, setCustomer] = useState('');
  const [note, setNote] = useState('');
  const [pendingBoothMeta, setPendingBoothMeta] = useState<PendingBoothMetaDraft>({
    boothName: null,
    boothInfoUrl: null,
    catalogImages: [],
  });
  const [aiBoothMatchMeta, setAiBoothMatchMeta] = useState<{ boothId: string; meta: FieldBoothExistingMeta } | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [getPrepared] = useState(createDemandImagePreparer);
  const fileInputs = useRef(new Map<string, HTMLInputElement>());
  const urls = useRef(new Set<string>());
  const uploaded = useRef(new Set<string>());
  const savedItemIds = useRef(new Set<string>());
  const savedTotalCount = useRef(0);
  const itemAttempts = useRef(new Map<string, FieldItemAttempt>());
  const request = useRef<AbortController | null>(null);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const [openCaps, setOpenCaps] = useState<ReadonlySet<string>>(() => new Set());
  const [viewer, setViewer] = useState<{ entries: ImageViewerEntry[]; initialImageId: string } | null>(null);
  const [lastSelectedCustomer, setLastSelectedCustomer] = useState(() => (
    readFieldTempLastCustomerName({ userId, teamId, eventId })
    || readLastSelectedCustomerName({ userId, teamId, eventId })
  ));

  const boothExistingProducts = useMemo(() => (currentBoothId
    ? (getBoothExistingProducts?.(currentBoothId) ?? [])
    : []), [currentBoothId, getBoothExistingProducts]);

  const customerChips = useMemo(() => buildFieldTempCustomerChips({
    existingCustomers: customerCandidates ?? [],
    taskCounts: customerTaskCounts ?? EMPTY_TASK_COUNTS,
    lastSelected: lastSelectedCustomer,
    defaultLabel: DEFAULT_CUSTOMER_LABEL,
    max: 5,
  }), [customerCandidates, customerTaskCounts, lastSelectedCustomer]);
  const customerKey = customerNameKey(customer);

  function setCapOpen(itemId: string, open: boolean) {
    setOpenCaps(previous => {
      if (previous.has(itemId) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  }

  function openViewer(images: readonly FieldTempSelectedImage[], label: string, initialImageId: string) {
    setViewer({
      entries: images.map((image, index) => ({ id: image.id, label, alt: `${label} ${index + 1}`, url: image.preview })),
      initialImageId,
    });
  }

  useEffect(() => {
    onBusyChangeRef.current?.(uploading);
  }, [uploading]);

  useEffect(() => {
    const previews = urls.current;
    return () => {
      request.current?.abort();
      onBusyChangeRef.current?.(false);
      for (const url of previews) URL.revokeObjectURL(url);
      previews.clear();
    };
  }, []);

  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    days: activity.eventDay !== undefined ? [activity.eventDay] : undefined,
    halls: [
      {
        id: hallId || activity.map.id,
        day: activity.eventDay ?? null,
        name: activity.hallName,
        venueName: activity.venueName,
        canAdd: true,
      },
    ],
    resolveBoothState: (query: { eventDay: string | null; hallId: string | null; boothCode: string | null }) => resolveFieldTempBoothStateForAi({
      booths: activity.map.units,
      joinedBooths,
      boothMetaIndex,
      activeEventDay: activity.eventDay ?? null,
      activeHallId: hallId || activity.map.id,
      query,
    }),
  }), [activity.eventDay, activity.hallName, activity.venueName, activity.map.id, activity.map.units, hallId, joinedBooths, boothMetaIndex]);

  function revokePreview(preview: string) {
    urls.current.delete(preview);
    URL.revokeObjectURL(preview);
  }

  function clearPendingBoothMeta() {
    for (const img of pendingBoothMeta.catalogImages) revokePreview(img.preview);
    setPendingBoothMeta({ boothName: null, boothInfoUrl: null, catalogImages: [] });
    setAiBoothMatchMeta(null);
  }

  function updateItem(id: string, changes: Partial<FieldTempProductRow>) {
    setItems(current => current.map(item => (item.id === id ? { ...item, ...changes } : item)));
    setError('');
  }

  function chooseItemImages(itemId: string, files: File[]) {
    if (!files.length) return;
    const target = items.find(item => item.id === itemId);
    if (!target) return;
    try {
      if (files.length + target.images.length > 10) throw new Error('一个商品最多添加 10 张图片。');
      Array.from(files).forEach(checkDemandImageInput);
      files.forEach(file => { void precompressDemandImage(file, { profile: 'default', hd: target.hdImages }); });
      const next: FieldTempSelectedImage[] = files.map(file => {
        const preview = URL.createObjectURL(file);
        urls.current.add(preview);
        return { file, id: operationId(), preview };
      });
      updateItem(itemId, { images: [...target.images, ...next] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法添加商品图。');
    }
  }

  function removeItemImage(itemId: string, image: FieldTempSelectedImage) {
    revokePreview(image.preview);
    setItems(current => current.map(item => (
      item.id === itemId ? { ...item, images: item.images.filter(entry => entry.id !== image.id) } : item
    )));
  }

  function removeItem(itemId: string) {
    const target = items.find(item => item.id === itemId);
    if (target) {
      for (const img of target.images) revokePreview(img.preview);
    }
    savedItemIds.current.delete(itemId);
    itemAttempts.current.delete(itemId);
    setCapOpen(itemId, false);
    setItems(current => (current.length > 1 ? current.filter(item => item.id !== itemId) : current));
  }

  function existingMetaForBooth(targetId: string): FieldBoothExistingMeta {
    const fromIndex = boothMetaIndex?.get(targetId);
    const fromAi = aiBoothMatchMeta?.boothId === targetId ? aiBoothMatchMeta.meta : undefined;
    return {
      boothName: fromIndex?.boothName || fromAi?.boothName || null,
      boothInfoUrl: fromIndex?.boothInfoUrl || fromAi?.boothInfoUrl || null,
      hasCatalogImages: Boolean(fromIndex?.hasCatalogImages || fromAi?.hasCatalogImages),
    };
  }

  function handleAiApply(payload: TweetAiApplyPayload) {
    setError('');
    setAiNotice('');
    const notices: string[] = [];

    const matchResult = matchFieldTempTargetBooth({
      units: activity.map.units,
      joinedBooths,
      payload,
      activeEventDay: activity.eventDay ?? null,
      activeHallId: hallId || activity.map.id,
      activeHallName: activity.hallName,
    });
    let targetBoothId = currentBoothId;
    let locationMismatched = false;
    if (matchResult.status === 'matched') {
      if (matchResult.isJoined) setAiMatchedJoinedId(matchResult.boothId);
      setBoothId(matchResult.boothId);
      targetBoothId = matchResult.boothId;
    } else if (matchResult.status === 'mismatch') {
      locationMismatched = true;
      setBoothId('');
      targetBoothId = '';
      const aiLocLabel = [payload.eventDay, payload.hallName, payload.boothCode].filter(Boolean).join(' · ') || '其他日期或展厅';
      const activeLocLabel = [activity.eventDay, activity.hallName].filter(Boolean).join(' · ');
      notices.push(
        `AI 识别位置为「${aiLocLabel}」，与当前地图「${activeLocLabel}」不一致，未自动选定摊位；请切换至对应日期／展厅，或确认无误后再手动选择摊位。`,
      );
    } else if (payload.boothCode) {
      notices.push(`AI 识别到摊位「${payload.boothCode}」（不在当前展厅地图「${activity.hallName}」中），请手动确认目标摊位。`);
    }

    if (payload.products.length > 0) {
      const existingItemFiles = new Set(items.flatMap(item => item.images.map(image => image.file)));
      const { products: nextItems, truncatedCount } = buildFieldTempProductsFromAi(items, payload.products, {
        allocateId: operationId,
        createPreviewUrl: file => {
          const preview = URL.createObjectURL(file);
          urls.current.add(preview);
          return preview;
        },
        maxProducts: MAX_ITEMS,
      });
      for (const row of nextItems) {
        for (const image of row.images) {
          if (!existingItemFiles.has(image.file)) {
            void precompressDemandImage(image.file, { profile: 'default', hd: row.hdImages });
          }
        }
      }
      if (truncatedCount > 0) {
        notices.push(`单次最多追加 ${MAX_ITEMS} 项商品，已带入前 ${nextItems.length} 项。`);
      }
      setItems(nextItems);
    }

    if (payload.boothNotice?.trim() || payload.products.length > 0) {
      setNote(previous => {
        const withNotice = mergeBoothNoticeIntoNote(previous, payload.boothNotice);
        return payload.products.length > 0
          ? mergePurchaseLimitsIntoOrderNote(withNotice, payload.products)
          : withNotice;
      });
    }

    // Track backend boothMatch state if it corresponds to this booth.
    const matchInfo = !locationMismatched
      && payload.boothMatch?.matched
      && targetBoothId
      && (payload.boothMatch.boothId === targetBoothId || payload.boothMatch.joinedBoothId === targetBoothId)
      ? {
          boothName: payload.boothMatch.existingBoothName ?? null,
          boothInfoUrl: payload.boothMatch.existingBoothInfoUrl ?? null,
          hasCatalogImages: payload.boothMatch.hasCatalogImages,
        }
      : null;

    if (targetBoothId) metaBoothIdRef.current = targetBoothId;
    if (targetBoothId && matchInfo) {
      setAiBoothMatchMeta({ boothId: targetBoothId, meta: matchInfo });
    } else {
      setAiBoothMatchMeta(null);
    }

    for (const img of pendingBoothMeta.catalogImages) revokePreview(img.preview);
    if (canManageEvent && targetBoothId && !locationMismatched) {
      const indexMeta = boothMetaIndex?.get(targetBoothId);
      const existingName = indexMeta?.boothName || matchInfo?.boothName || null;
      const existingUrl = indexMeta?.boothInfoUrl || matchInfo?.boothInfoUrl || null;
      const existingHasCatalog = Boolean(indexMeta?.hasCatalogImages || matchInfo?.hasCatalogImages);

      const stagedCatalog: FieldTempSelectedImage[] = [];
      if (!existingHasCatalog && payload.uploadCatalogImages && payload.catalogImageFiles.length > 0) {
        for (const file of payload.catalogImageFiles) {
          if (stagedCatalog.length >= MAX_CATALOG_IMAGES) break;
          try {
            checkDemandImageInput(file);
            void precompressDemandImage(file, catalogDemandImageOptions(true));
            const preview = URL.createObjectURL(file);
            urls.current.add(preview);
            stagedCatalog.push({ file, id: operationId(), preview });
          } catch {
            // Skip invalid image files safely.
          }
        }
      }
      setPendingBoothMeta({
        boothName: !existingName && payload.circleName?.trim() ? payload.circleName.trim() : null,
        boothInfoUrl: !existingUrl && payload.boothInfoUrl?.trim() ? payload.boothInfoUrl.trim() : null,
        catalogImages: stagedCatalog,
      });
    } else {
      setPendingBoothMeta({ boothName: null, boothInfoUrl: null, catalogImages: [] });
    }

    setAiNotice(notices.length ? notices.join(' ') : '已将 AI 识别结果带入临时追加列表，请核对后提交。');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || busy) return;
    if (!currentBoothId) {
      setError('请选择摊位。');
      return;
    }

    const parsedRows: {
      row: FieldTempProductRow;
      name: string;
      count: number;
      reference: number | null;
      maximum: number | null;
    }[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const row = items[index]!;
      const label = items.length > 1 ? `第 ${index + 1} 项商品的` : '';
      const name = row.name.trim();
      const productless = !requireTaskProducts && items.length === 1 && !name;
      const count = productless ? 1 : fieldInteger(row.quantity, 1_000_000);
      const priceText = row.price.trim();
      const limitText = row.limit.trim();
      const reference = priceText ? fieldInteger(priceText) : null;
      const maximum = limitText ? fieldInteger(limitText) : null;
      if ((!name && !productless) || !count || (priceText && reference === null) || (limitText && maximum === null)) {
        setError(`请填写${label}商品名，并核对金额和数量。`);
        return;
      }
      parsedRows.push({ row, name, count, reference, maximum });
    }

    const controller = new AbortController();
    request.current = controller;
    setUploading(true);
    setError('');
    const physicalBoothId = Array.from(joinedBooths.values()).find(joined => joined.id === currentBoothId)?.halves[0].id ?? currentBoothId;
    const customerName = customer.trim() || '现场追加';
    const noteText = note.trim();
    let latestRevision: string | undefined;
    let savedInThisRun = 0;

    try {
      for (let index = 0; index < parsedRows.length; index += 1) {
        const { row, name, count, reference, maximum } = parsedRows[index]!;
        if (savedItemIds.current.has(row.id)) continue;

        const command: AddCommand = {
          type: 'add',
          boothId: currentBoothId,
          itemName: name,
          quantity: count,
          unitPriceMinor: maximum,
          customerName,
          note: noteText,
        };

        if (reference !== null) command.referenceUnitPriceMinor = reference;

        if (row.images.length) {
          const uploads = await Promise.all(row.images.map(async image => {
            const prepared = await getPrepared(image.file, controller.signal, 'default', { hd: row.hdImages });
            const filename = demandImagePath(scope, row.taskId, prepared, image.id).split('/').at(-1);
            const path = [teamId, eventId, physicalBoothId, 'field', row.taskId, filename].join('/');
            return { path, file: prepared };
          }));
          await uploadPreparedDemandImages(scope, uploads.filter(upload => !uploaded.current.has(upload.path)),
            controller.signal, path => uploaded.current.add(path));
          command.productImages = uploads.map(upload => upload.path);
          command.temporaryTaskId = row.taskId;
        }

        controller.signal.throwIfAborted();
        if (onSaveItem) {
          const commandKey = JSON.stringify(command);
          const prevAttempt = itemAttempts.current.get(row.id);
          let opId: string;
          if (prevAttempt && prevAttempt.commandKey === commandKey) {
            opId = prevAttempt.opId;
          } else if (prevAttempt && prevAttempt.uncertain) {
            throw new Error(
              `第 ${index + 1} 项商品「${name}」上次提交结果尚未确认，现已修改内容；请先关闭并刷新共享待办确认是否已保存，避免重复追加。`,
            );
          } else {
            opId = operationId();
          }
          itemAttempts.current.set(row.id, { opId, commandKey, uncertain: true });
          try {
            const receipt = await onSaveItem(command, opId, controller.signal);
            latestRevision = receipt.revision;
            itemAttempts.current.delete(row.id);
          } catch (saveCause) {
            if (saveCause instanceof FieldWriteRejectedError) {
              // Server definitively rejected this write without committing; allow editing and resubmitting under a new ID.
              itemAttempts.current.set(row.id, { opId, commandKey, uncertain: false });
            }
            throw saveCause;
          }
        } else {
          const ok = await onSave(command);
          if (!ok) {
            uploaded.current.clear();
            throw new Error('追加订单尚未确认，请重试。');
          }
        }
        savedItemIds.current.add(row.id);
        savedInThisRun += 1;
        savedTotalCount.current += 1;
      }

      controller.signal.throwIfAborted();
      if (customerNameKey(customerName) !== DEFAULT_CUSTOMER_KEY) {
        writeFieldTempLastCustomerName({ userId, teamId, eventId }, customerName);
        setLastSelectedCustomer(customerName);
      }
      let metadataWarning: string | undefined;
      const hasPendingMeta = Boolean(
        pendingBoothMeta.boothName?.trim()
        || pendingBoothMeta.boothInfoUrl?.trim()
        || pendingBoothMeta.catalogImages.length > 0,
      );
      if (canManageEvent && latestRevision && hasPendingMeta) {
        const cacheKey = buildFieldBoothCatalogScopeKey({
          userId,
          teamId,
          eventId,
          mapId: activity.map.id,
          eventDay: activity.eventDay ?? null,
        });
        const localExisting = existingMetaForBooth(currentBoothId);
        const pendingMetaInput = {
          boothName: pendingBoothMeta.boothName,
          boothInfoUrl: pendingBoothMeta.boothInfoUrl,
          catalogImageFiles: pendingBoothMeta.catalogImages.map(image => image.file),
        };
        const localDraftNeeded = computeFieldBoothFillIfEmptyDraft({
          canManageEvent,
          boothId: currentBoothId,
          expectedEventRevision: latestRevision,
          existing: localExisting,
          pending: pendingMetaInput,
        }) !== null;
        const cachedCatalog = FIELD_BOOTH_CATALOG_CACHE.get(cacheKey) ?? null;
        const readStrategy = resolveFieldBoothMetaReadStrategy({
          hasPendingMeta,
          localDraftNeeded,
          hasAuthoritativeLocalMeta: Boolean(
            aiBoothMatchMeta?.boothId === currentBoothId || authoritativeBoothIds?.has(currentBoothId),
          ),
          knownSnapshotRevision: revision,
          latestRevision,
          savedInThisRun,
          cachedCatalog,
          expectedCacheKey: cacheKey,
          now: Date.now(),
        });
        if (readStrategy !== 'skip') {
          try {
            let consistent: { revision: string; existing: FieldBoothExistingMeta } | null;
            if (readStrategy === 'use-local') {
              consistent = { revision: latestRevision, existing: localExisting };
            } else if (readStrategy === 'use-cache' && cachedCatalog) {
              consistent = {
                revision: latestRevision,
                existing: extractBoothMetaFromCatalog(
                  cachedCatalog.catalog,
                  currentBoothId,
                  physicalBoothId,
                  localExisting,
                  resolveBoothInfoUrl,
                ),
              };
            } else {
              consistent = await readConsistentFieldBoothMeta(
                scope,
                cacheKey,
                currentBoothId,
                physicalBoothId,
                localExisting,
                controller.signal,
              );
            }
            if (!consistent) {
              metadataWarning = '临时商品已添加到共享待办；摊位资料刚刚有更新，未自动补录社团名／链接／品书图，可在摊位编辑中核对。';
            } else {
              const metaDraft = computeFieldBoothFillIfEmptyDraft({
                canManageEvent,
                boothId: currentBoothId,
                expectedEventRevision: consistent.revision,
                existing: consistent.existing,
                pending: pendingMetaInput,
              });
              if (metaDraft) {
                await boothWriter(metaDraft, physicalBoothId, controller.signal);
                // Booth metadata just changed on the server; drop cached catalog so future reads stay fresh.
                FIELD_BOOTH_CATALOG_CACHE.delete(cacheKey);
              }
            }
          } catch (metaCause) {
            if (controller.signal.aborted) return;
            FIELD_BOOTH_CATALOG_CACHE.delete(cacheKey);
            metadataWarning = metaCause instanceof BoothManagementConflictError
              ? '临时商品已添加到共享待办；摊位资料刚刚有更新，未自动补录社团名／链接／品书图，可在摊位编辑中核对。'
              : '临时商品已添加到共享待办；摊位补空资料暂未保存，可在摊位编辑中补充。';
          }
        }
      }

      if (onBatchFinished) {
        onBatchFinished({ count: Math.max(parsedRows.length, savedTotalCount.current), metadataWarning });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        const detail = cause instanceof Error ? cause.message : '追加订单尚未确认，请重试。';
        const totalAlreadySaved = savedTotalCount.current;
        if (totalAlreadySaved > 0 && savedInThisRun >= 0 && parsedRows.length > 1) {
          // Keep only unsaved rows visible so retry won't confuse or duplicate already-saved tasks.
          for (const entry of parsedRows) {
            if (savedItemIds.current.has(entry.row.id)) {
              for (const img of entry.row.images) revokePreview(img.preview);
            }
          }
          setItems(current => {
            const remaining = current.filter(item => !savedItemIds.current.has(item.id));
            return remaining.length ? remaining : current;
          });
          setError(`已成功添加 ${totalAlreadySaved} 项到共享待办；剩余商品保存失败：${detail}`);
        } else {
          setError(detail);
        }
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }

  const hasPendingBoothMeta = canManageEvent
    && Boolean(currentBoothId)
    && Boolean(pendingBoothMeta.boothName || pendingBoothMeta.boothInfoUrl || pendingBoothMeta.catalogImages.length > 0);
  const submitLabel = busy
    ? '正在添加…'
    : uploading
      ? '正在保存…'
      : items.length > 1
        ? `批量添加 ${items.length} 项到共享待办`
        : '添加到共享待办';

  return <div className="field-temporary-order-shell" data-field-park-nav="">
    <TweetAiAutofillPanel
      aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
      client={client}
      scope={{ kind: 'member', teamId, eventId }}
      boothContext={aiBoothContext}
      allowCatalogImageUpload={Boolean(canManageEvent)}
      catalogUploadDisabledReason={!canManageEvent
        ? '补录摊位社团名、链接与品书图需活动管理权限；仍可批量添加临时商品'
        : undefined}
      confirmLabel="带入临时追加列表"
      scene="expressive"
      compact
      expanded={aiExpanded}
      onExpandedChange={onAiExpandedChange}
      hideCollapsedBar={onAiExpandedChange !== undefined}
      onDraftStateChange={onAiDraftStateChange}
      disabled={busy || uploading}
      onApply={handleAiApply}
    />
    {aiNotice && <p className="field-notice" role="status">{aiNotice}</p>}
    <form className="live-field-form field-temporary-order" data-field-sheet-keyboard-first onSubmit={submit}>
      <fieldset disabled={busy || uploading}>
        <FieldTempBoothPicker
          hallName={activity.hallName}
          units={activity.map.units}
          joinedBooths={joinedBooths}
          numbering={activity.map.numbering}
          boothMetaIndex={boothMetaIndex}
          value={currentBoothId}
          disabled={busy || uploading}
          required
          onChange={nextBoothId => {
            setBoothId(nextBoothId);
            setError('');
            // Editing the text emits '' first; only committing a different booth discards staged booth metadata.
            if (!nextBoothId || nextBoothId === metaBoothIdRef.current) return;
            metaBoothIdRef.current = nextBoothId;
            clearPendingBoothMeta();
          }}
        />
        {boothId && !currentBoothId && <p className="field-notice" role="status">选中的摊位已更新，请重新选择。可从地图打开合摊后追加订单。</p>}

        {hasPendingBoothMeta && (
          <section className="field-temporary-booth-fill" aria-label="待补空摊位资料">
            <strong>提交时同步补空摊位资料</strong>
            {pendingBoothMeta.boothName && (
              <div className="field-temporary-booth-fill__row">
                <span>社团名：{pendingBoothMeta.boothName}</span>
                <button type="button" aria-label="取消补录社团名" onClick={() => setPendingBoothMeta(prev => ({ ...prev, boothName: null }))}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {pendingBoothMeta.boothInfoUrl && (
              <div className="field-temporary-booth-fill__row">
                <span className="field-temporary-booth-fill__url">链接：{pendingBoothMeta.boothInfoUrl}</span>
                <button type="button" aria-label="取消补录摊位链接" onClick={() => setPendingBoothMeta(prev => ({ ...prev, boothInfoUrl: null }))}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {pendingBoothMeta.catalogImages.length > 0 && (
              <ul className="field-temporary-images" aria-label="待补录品书图">
                {pendingBoothMeta.catalogImages.map((image, idx) => (
                  <li key={image.id}>
                    <button
                      type="button"
                      className="field-temporary-image-open"
                      aria-label={`查看待补录品书图 ${idx + 1}`}
                      onClick={() => openViewer(pendingBoothMeta.catalogImages, '品书图', image.id)}
                    >
                      <img src={image.preview} alt={`品书图 ${idx + 1}`} />
                    </button>
                    <button
                      type="button"
                      className="field-temporary-image-remove"
                      aria-label={`移除待补录品书图 ${idx + 1}`}
                      onClick={() => {
                        revokePreview(image.preview);
                        setPendingBoothMeta(prev => ({
                          ...prev,
                          catalogImages: prev.catalogImages.filter(entry => entry.id !== image.id),
                        }));
                      }}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className="field-temporary-items">
          {items.map((item, index) => {
            const multiple = items.length > 1;
            const suffix = multiple ? ` · 商品 ${index + 1}` : '';
            const nameId = `${formId}-item-${item.id}`;
            const priceId = `${nameId}-price`;
            const capId = `${nameId}-cap`;
            const capPanelId = `${nameId}-cap-panel`;
            const capOpen = openCaps.has(item.id) || item.limit.trim() !== '';
            const imagesDisabled = busy || uploading;
            const itemImageEvents = imageInputEvents(files => chooseItemImages(item.id, files), imagesDisabled, {
              onDragStateChange: active => setDragItemId(previous => (active ? item.id : previous === item.id ? null : previous)),
            });
            return <section key={item.id} className={multiple ? 'field-temporary-item-card' : 'field-temporary-item-single'} aria-label={`临时商品 ${index + 1}`}>
              <div className="field-temporary-item-head">
                <label htmlFor={nameId} className="ui-num">{multiple ? `商品 ${index + 1}` : '商品名'}</label>
                <span className="field-temporary-item-actions">
                  <ProductQuickPresetBar
                    value={item.name}
                    presets={quickPresets.presets}
                    onChange={name => updateItem(item.id, { name })}
                    disabled={imagesDisabled}
                    canManage={quickPresets.canManage}
                    onOpenManage={quickPresets.canManage ? () => setPresetDialogOpen(true) : undefined}
                    scene="expressive"
                    maxLength={300}
                  />
                  {multiple && (
                    <button
                      type="button"
                      className="field-temporary-item-remove"
                      aria-label={`移除商品 ${index + 1}`}
                      onClick={() => removeItem(item.id)}
                    >
                      <X size={14} aria-hidden="true" />移除
                    </button>
                  )}
                </span>
              </div>
              <div className="field-temporary-product">
                <BoothProductNameCombobox
                  id={nameId}
                  value={item.name}
                  products={boothExistingProducts}
                  placeholder={requireTaskProducts || items.length > 1 ? '输入商品名，可粘贴或拖入商品图' : '留空创建纯摊位任务'}
                  maxLength={300}
                  required={requireTaskProducts || items.length > 1}
                  disabled={imagesDisabled}
                  onChange={name => updateItem(item.id, { name })}
                  onSelectProduct={product => updateItem(item.id, {
                    name: product.name,
                    ...(product.referenceUnitPriceMinor != null ? { price: String(product.referenceUnitPriceMinor) } : {}),
                  })}
                  endAdornment={imagesDisabled ? undefined : (
                    <button
                      type="button"
                      className="field-temp-upload-btn"
                      aria-label={`添加商品图${suffix}`}
                      title="添加商品图"
                      onMouseDown={event => event.preventDefault()}
                      onPointerDown={event => event.preventDefault()}
                      onClick={() => fileInputs.current.get(item.id)?.click()}
                    >
                      <ImagePlus size={18} aria-hidden="true" />
                    </button>
                  )}
                  dragOver={dragItemId === item.id}
                  onPaste={itemImageEvents.onPaste}
                  onDragEnter={itemImageEvents.onDragEnter}
                  onDragOver={itemImageEvents.onDragOver}
                  onDragLeave={itemImageEvents.onDragLeave}
                  onDrop={itemImageEvents.onDrop}
                />
                <input
                  hidden
                  ref={el => {
                    if (el) fileInputs.current.set(item.id, el);
                    else fileInputs.current.delete(item.id);
                  }}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  multiple
                  aria-label={`选择商品图${suffix}`}
                  onChange={event => {
                    chooseItemImages(item.id, Array.from(event.currentTarget.files ?? []));
                    event.currentTarget.value = '';
                  }}
                />
              </div>
              {item.images.length > 0 && (
                <ul className="field-temporary-images" aria-label={`已选商品图${suffix}`}>
                  {item.images.map((image, imgIdx) => (
                    <li key={image.id}>
                      <button
                        type="button"
                        className="field-temporary-image-open"
                        aria-label={`查看商品图 ${imgIdx + 1}`}
                        onClick={() => openViewer(item.images, '商品图', image.id)}
                      >
                        <img src={image.preview} alt={`商品图 ${imgIdx + 1}`} />
                      </button>
                      <button
                        type="button"
                        className="field-temporary-image-remove"
                        aria-label={`移除商品图 ${imgIdx + 1}`}
                        onClick={() => removeItemImage(item.id, image)}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {item.images.length > 0 && (
                <ImageHdToggle
                  scene="expressive"
                  pressed={item.hdImages}
                  disabled={busy || uploading}
                  onPressedChange={hd => {
                    for (const image of item.images) void precompressDemandImage(image.file, { profile: 'default', hd });
                    updateItem(item.id, {
                      hdImages: hd,
                      images: item.images.map(image => ({ ...image, id: operationId() })),
                    });
                  }}
                />
              )}
              <div className="field-entry-grid">
                <div className="field-temp-price-field">
                  <label htmlFor={priceId}>参考单价（日元）</label>
                  <span className="field-temp-price-input">
                    <input
                      id={priceId}
                      value={item.price}
                      inputMode="numeric"
                      placeholder="可留空"
                      onChange={event => updateItem(item.id, { price: event.currentTarget.value })}
                    />
                    <button
                      type="button"
                      className="field-temp-cap-toggle"
                      data-open={capOpen || undefined}
                      aria-expanded={capOpen}
                      aria-controls={capPanelId}
                      aria-label={!capOpen ? `设置单价上限${suffix}` : item.limit.trim() ? `清除并收起单价上限${suffix}` : `收起单价上限${suffix}`}
                      title={!capOpen ? '设置单价上限' : item.limit.trim() ? '清除并收起单价上限' : '收起单价上限'}
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => {
                        if (capOpen) {
                          if (item.limit) updateItem(item.id, { limit: '' });
                          setCapOpen(item.id, false);
                        } else {
                          setCapOpen(item.id, true);
                          requestAnimationFrame(() => document.getElementById(capId)?.focus());
                        }
                      }}
                    >
                      <Plus size={16} aria-hidden="true" />
                    </button>
                  </span>
                </div>
                <label>数量<input
                  value={item.quantity}
                  inputMode="numeric"
                  required
                  onChange={event => updateItem(item.id, { quantity: event.currentTarget.value })}
                /></label>
              </div>
              <div className="field-temp-cap-expand" id={capPanelId} data-open={capOpen || undefined} inert={!capOpen}>
                <div className="field-temp-cap-expand__inner">
                  <label className="field-temp-cap-label">单价上限（日元）<input
                    id={capId}
                    value={item.limit}
                    inputMode="numeric"
                    placeholder="超过此价不买，可留空"
                    onChange={event => updateItem(item.id, { limit: event.currentTarget.value })}
                  /></label>
                </div>
              </div>
            </section>;
          })}
        </div>

        <button
          type="button"
          className="secondary field-temporary-add-item"
          disabled={items.length >= MAX_ITEMS}
          onClick={() => setItems(current => [...current, blankProductRow()])}
        >
          <Plus size={15} aria-hidden="true" />再加一项商品
        </button>

        <div className="field-temp-customer">
          <div className="field-temp-customer-head">
            <label htmlFor={`${formId}-customer`}>客户名</label>
            <small className="field-temp-customer-hint">临时追加独立建单 · 点选快填名称</small>
          </div>
          <div className="field-temp-customer-chips" role="group" aria-label="快速填入客户名">
            {customerChips.map(name => {
              const chipKey = customerNameKey(name);
              const isDefault = chipKey === DEFAULT_CUSTOMER_KEY;
              const selected = isDefault ? !customerKey || customerKey === DEFAULT_CUSTOMER_KEY : customerKey === chipKey;
              return <button
                key={chipKey}
                type="button"
                className="field-temp-customer-chip"
                data-selected={selected || undefined}
                aria-pressed={selected}
                onClick={() => {
                  setCustomer(isDefault ? '' : name);
                  setError('');
                }}
              >
                {selected && <Check size={14} aria-hidden="true" />}
                <span>{name}</span>
              </button>;
            })}
          </div>
          <input
            id={`${formId}-customer`}
            value={customer}
            maxLength={200}
            placeholder={DEFAULT_CUSTOMER_LABEL}
            onChange={event => setCustomer(event.currentTarget.value)}
          />
        </div>
        <label>需求说明<textarea
          value={note}
          rows={2}
          maxLength={2000}
          onChange={event => setNote(event.currentTarget.value)}
        /></label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="field-primary">{submitLabel}</button>
      </fieldset>
    </form>
    {viewer && <FieldImageViewer
      entries={viewer.entries}
      initialImageId={viewer.initialImageId}
      onClose={() => setViewer(null)}
    />}
    {quickPresets.canManage && (
      <ProductQuickPresetDialog
        open={presetDialogOpen}
        onOpenChange={setPresetDialogOpen}
        presets={quickPresets.presets}
        revision={quickPresets.revision}
        onSave={(drafts, opId) => quickPresets.save(drafts, opId)}
        onReload={quickPresets.reload}
        scene="expressive"
      />
    )}
  </div>;
}
