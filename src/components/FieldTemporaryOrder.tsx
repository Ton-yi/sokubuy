import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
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
import type { EventMapRow } from '../lib/event-maps.ts';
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
  resolveFieldTargetMapFromAi,
  type FieldBoothExistingMeta,
  type FieldTargetMapEntry,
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
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-temporary-order.css';

type AddCommand = Extract<FieldOperation, { type: 'add' }>;

type PendingMapSwitch = {
  previousMapId: string;
  targetMapId: string;
  targetMapLabel: string;
  payload: TweetAiApplyPayload;
  extraNotices: string[];
};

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

const DEFAULT_PERSISTED_CUSTOMER = '现场追加';
const DEFAULT_PERSISTED_CUSTOMER_KEY = customerNameKey(DEFAULT_PERSISTED_CUSTOMER);

function FieldItemImageQuality({ item, disabled, onChange }: {
  item: FieldTempProductRow;
  disabled: boolean;
  onChange: (itemId: string, changes: Partial<FieldTempProductRow>) => void;
}) {
  if (!item.images.length) return null;
  return <ImageHdToggle
    scene="expressive"
    pressed={item.hdImages}
    disabled={disabled}
    onPressedChange={hd => {
      for (const image of item.images) void precompressDemandImage(image.file, { profile: 'default', hd });
      onChange(item.id, {
        hdImages: hd,
        images: item.images.map(image => ({ ...image, id: operationId() })),
      });
    }}
  />;
}

export default function FieldTemporaryOrder({
  client,
  teamId,
  eventId,
  userId,
  activity,
  hallId,
  maps,
  mapSwitching,
  frozenDays,
  mapError,
  onRetryMap,
  onSwitchMap,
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
  maps?: readonly EventMapRow[];
  mapSwitching?: boolean;
  frozenDays?: readonly (string | null)[];
  mapError?: string;
  onRetryMap?: () => void;
  onSwitchMap?: (targetMapId: string) => void;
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
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldDeepMessages();
  const defaultCustomerLabel = t('tempDefaultCustomer');
  const defaultCustomerKey = DEFAULT_PERSISTED_CUSTOMER_KEY;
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
  const [pendingMapSwitch, setPendingMapSwitch] = useState<PendingMapSwitch | null>(null);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const formDisabled = busy || uploading || Boolean(mapSwitching);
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
    defaultLabel: DEFAULT_PERSISTED_CUSTOMER,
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

  const activeHallId = hallId || maps?.find(map => map.id === activity.map.id)?.hall?.id || activity.map.id;
  const allMaps = useMemo<FieldTargetMapEntry[]>(() => {
    const entries = (maps ?? []).map(map => ({
      id: map.id, eventDay: map.event_day ?? null, hallId: map.hall?.id ?? map.id,
      hallName: map.hall?.name ?? map.name, venueName: map.hall?.venue?.name,
    }));
    if (!entries.some(map => map.id === activity.map.id)) {
      entries.push({ id: activity.map.id, eventDay: activity.eventDay ?? null, hallId: activeHallId,
        hallName: activity.hallName, venueName: activity.venueName });
    }
    return entries;
  }, [maps, activity.map.id, activity.eventDay, activeHallId, activity.hallName, activity.venueName]);
  const availableMaps = useMemo(() => allMaps.filter(map =>
    map.id === activity.map.id || !frozenDays?.includes(map.eventDay)), [allMaps, frozenDays, activity.map.id]);
  const currentBoothCode = useMemo(() => currentBoothId
    ? joinedBooths.get(currentBoothId)?.code ?? activity.map.units.find(unit => unit.id === currentBoothId)?.code ?? null
    : null, [activity.map.units, joinedBooths, currentBoothId]);
  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    strictScope: true,
    days: [...new Set(availableMaps.map(map => map.eventDay))],
    halls: availableMaps.map(map => ({
      id: map.hallId ?? map.id, day: map.eventDay, name: map.hallName, venueName: map.venueName ?? undefined, canAdd: true,
    })),
    defaultLocation: {
      eventDay: activity.eventDay ?? null, hallId: activeHallId, hallName: activity.hallName, boothCode: currentBoothCode,
    },
    resolveBoothState: query => resolveFieldTempBoothStateForAi({
      booths: activity.map.units,
      joinedBooths,
      authoritativeBoothIds,
      boothMetaIndex,
      activeEventDay: activity.eventDay ?? null,
      activeHallId,
      query,
    }),
  }), [availableMaps, activity.eventDay, activity.hallName, activity.map.units, activeHallId, currentBoothCode, joinedBooths, authoritativeBoothIds, boothMetaIndex]);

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
      if (files.length + target.images.length > 10) throw new Error(t('tempMaxImagesError'));
      Array.from(files).forEach(checkDemandImageInput);
      files.forEach(file => { void precompressDemandImage(file, { profile: 'default', hd: target.hdImages }); });
      const next: FieldTempSelectedImage[] = files.map(file => {
        const preview = URL.createObjectURL(file);
        urls.current.add(preview);
        return { file, id: operationId(), preview };
      });
      updateItem(itemId, { images: [...target.images, ...next] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('tempAddImgError'));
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
        notices.push(t('tempAiTruncatedItems', { max: MAX_ITEMS, count: nextItems.length }));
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

    const resolution = resolveFieldTargetMapFromAi({
      maps: allMaps, activeMapId: activity.map.id, activeEventDay: activity.eventDay,
      activeHallId, activeHallName: activity.hallName, payload,
    });
    const targetDay = resolution.kind === 'switch' ? resolution.targetMap.eventDay
      : resolution.kind === 'current' ? (activity.eventDay ?? null)
      : payload.eventDay ?? (payload.boothMatch?.matched ? payload.boothMatch.eventDay : null);
    if (resolution.kind !== 'current' && frozenDays?.includes(targetDay)) {
      setBoothId('');
      metaBoothIdRef.current = '';
      clearPendingBoothMeta();
      setPendingMapSwitch(null);
      setAiNotice([t('tempAiFrozenDayNotice'), ...notices].join(' '));
      return;
    }
    if (resolution.kind === 'switch' && onSwitchMap) {
      const { targetMap } = resolution;
      const targetMapLabel = [targetMap.eventDay, targetMap.hallName].filter(Boolean).join(' · ');
      setBoothId('');
      metaBoothIdRef.current = '';
      clearPendingBoothMeta();
      setPendingMapSwitch({ previousMapId: activity.map.id, targetMapId: targetMap.id, targetMapLabel, payload, extraNotices: notices });
      setAiNotice([t('tempAiSwitchingMapNotice', { hall: targetMapLabel }), ...notices].join(' '));
      onSwitchMap(targetMap.id);
      return;
    }
    setPendingMapSwitch(null);
    applyAiBooth(payload, notices);
  }

  useEffect(() => {
    if (!pendingMapSwitch || mapSwitching || activity.map.id !== pendingMapSwitch.targetMapId) return;
    const { payload, targetMapLabel, extraNotices } = pendingMapSwitch;
    setPendingMapSwitch(null);
    // Match against the resolved map even if the original ID was stale and only its alias matched.
    applyAiBooth({
      ...payload, eventDay: activity.eventDay ?? null, hallId: activeHallId, hallName: activity.hallName,
    }, extraNotices, targetMapLabel);
  }, [pendingMapSwitch, mapSwitching, activity.map.id]);

  function applyAiBooth(payload: TweetAiApplyPayload, extraNotices: string[], switchedHall?: string) {
    const notices = [...extraNotices];
    const matchResult = matchFieldTempTargetBooth({
      units: activity.map.units,
      joinedBooths,
      authoritativeBoothIds,
      payload,
      activeEventDay: activity.eventDay ?? null,
      activeHallId,
      activeHallName: activity.hallName,
    });
    if (switchedHall) {
      const code = payload.boothCode?.trim() || payload.boothMatch?.boothCode;
      notices.unshift(code && matchResult.status !== 'matched'
        ? t('tempAiAutoSwitchedMapBoothMissing', { hall: switchedHall, code })
        : t('tempAiAutoSwitchedMapNotice', { hall: switchedHall }));
    }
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
      const aiLocLabel = [payload.eventDay, payload.hallName, displayCode(payload.boothCode)].filter(Boolean).join(' · ') || t('tempAiOtherLocation');
      const activeLocLabel = [activity.eventDay, activity.hallName].filter(Boolean).join(' · ');
      if (!switchedHall) notices.push(t('tempAiLocationMismatch', { aiLoc: aiLocLabel, activeLoc: activeLocLabel }));
    } else if (payload.boothCode) {
      setBoothId('');
      targetBoothId = '';
      if (!switchedHall) notices.push(t('tempAiBoothNotInHall', { code: displayCode(payload.boothCode), hall: activity.hallName }));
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

    setAiNotice(notices.length ? notices.join(' ') : t('tempAiAppliedNotice'));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || formDisabled) return;
    if (!currentBoothId) {
      setError(t('tempBoothRequiredError'));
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
      const label = items.length > 1 ? t('tempItemNthPrefix', { index: index + 1 }) : '';
      const name = row.name.trim();
      const productless = !requireTaskProducts && items.length === 1 && !name;
      const count = productless ? 1 : fieldInteger(row.quantity, 1_000_000);
      const priceText = row.price.trim();
      const limitText = row.limit.trim();
      const reference = priceText ? fieldInteger(priceText) : null;
      const maximum = limitText ? fieldInteger(limitText) : null;
      if ((!name && !productless) || !count || (priceText && reference === null) || (limitText && maximum === null)) {
        setError(t('tempItemValidationError', { prefix: label }));
        return;
      }
      parsedRows.push({ row, name, count, reference, maximum });
    }

    const controller = new AbortController();
    request.current = controller;
    setUploading(true);
    setError('');
    const physicalBoothId = Array.from(joinedBooths.values()).find(joined => joined.id === currentBoothId)?.halves[0].id ?? currentBoothId;
    const customerName = customer.trim() || DEFAULT_PERSISTED_CUSTOMER;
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
            throw new Error(t('tempItemModifiedUnconfirmed', { index: index + 1, name }));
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
            throw new Error(t('tempOrderUnconfirmedError'));
          }
        }
        savedItemIds.current.add(row.id);
        savedInThisRun += 1;
        savedTotalCount.current += 1;
      }

      controller.signal.throwIfAborted();
      if (customerNameKey(customerName) !== defaultCustomerKey) {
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
              metadataWarning = t('tempMetaStaleWarning');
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
              ? t('tempMetaStaleWarning')
              : t('tempMetaSaveFailedWarning');
          }
        }
      }

      if (onBatchFinished) {
        onBatchFinished({ count: Math.max(parsedRows.length, savedTotalCount.current), metadataWarning });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        const detail = cause instanceof Error ? cause.message : t('tempOrderUnconfirmedError');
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
          setError(t('tempBatchPartialError', { saved: totalAlreadySaved, detail }));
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
    ? t('tempAdding')
    : uploading
      ? t('tempSaving')
      : items.length > 1
        ? t('tempSubmitBatch', { count: items.length })
        : t('tempSubmitSingle');

  return <div className="field-temporary-order-shell" data-field-park-nav="">
    <TweetAiAutofillPanel
      aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
      client={client}
      scope={{ kind: 'member', teamId, eventId }}
      boothContext={aiBoothContext}
      allowCatalogImageUpload={Boolean(canManageEvent)}
      catalogUploadDisabledReason={!canManageEvent
        ? t('tempAiMetaPermissionNote')
        : undefined}
      confirmLabel={t('tempAiConfirmLabel')}
      scene="expressive"
      compact
      expanded={aiExpanded}
      onExpandedChange={onAiExpandedChange}
      hideCollapsedBar={onAiExpandedChange !== undefined}
      onDraftStateChange={onAiDraftStateChange}
      disabled={formDisabled}
      onApply={handleAiApply}
    />
    {pendingMapSwitch && mapError ? (
      <div className="field-error" role="alert">
        <p>{t('tempAiMapSwitchFailed', { hall: pendingMapSwitch.targetMapLabel, error: mapError })}</p>
        <button type="button" className="text-button" onClick={onRetryMap}>{t('tempAiRetryMapBtn')}</button>
        <button type="button" className="text-button" onClick={() => {
          setPendingMapSwitch(null);
          setAiNotice('');
          onSwitchMap?.(pendingMapSwitch.previousMapId);
        }}>{t('tempAiReturnPrevMapBtn')}</button>
      </div>
    ) : aiNotice && <p className="field-notice" role="status">{aiNotice}</p>}
    <form className="live-field-form field-temporary-order" data-field-sheet-keyboard-first onSubmit={submit}>
      <fieldset disabled={formDisabled}>
        <FieldTempBoothPicker
          hallName={activity.hallName}
          units={activity.map.units}
          joinedBooths={joinedBooths}
          numbering={activity.map.numbering}
          boothMetaIndex={boothMetaIndex}
          value={currentBoothId}
          disabled={formDisabled}
          required
          onChange={nextBoothId => {
            if (mapSwitching) return;
            if (pendingMapSwitch) {
              setPendingMapSwitch(null);
              setAiNotice('');
            }
            setBoothId(nextBoothId);
            setError('');
            // Editing the text emits '' first; only committing a different booth discards staged booth metadata.
            if (!nextBoothId || nextBoothId === metaBoothIdRef.current) return;
            metaBoothIdRef.current = nextBoothId;
            clearPendingBoothMeta();
          }}
        />
        {boothId && !currentBoothId && <p className="field-notice" role="status">{t('tempBoothUpdatedNotice')}</p>}

        {hasPendingBoothMeta && (
          <section className="field-temporary-booth-fill" aria-label={t('tempMetaFillAria')}>
            <strong>{t('tempMetaFillHeading')}</strong>
            {pendingBoothMeta.boothName && (
              <div className="field-temporary-booth-fill__row">
                <span>{t('tempMetaCircleLabel', { name: pendingBoothMeta.boothName })}</span>
                <button type="button" aria-label={t('tempMetaCancelCircleAria')} onClick={() => setPendingBoothMeta(prev => ({ ...prev, boothName: null }))}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {pendingBoothMeta.boothInfoUrl && (
              <div className="field-temporary-booth-fill__row">
                <span className="field-temporary-booth-fill__url">{t('tempMetaUrlLabel', { url: pendingBoothMeta.boothInfoUrl })}</span>
                <button type="button" aria-label={t('tempMetaCancelUrlAria')} onClick={() => setPendingBoothMeta(prev => ({ ...prev, boothInfoUrl: null }))}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {pendingBoothMeta.catalogImages.length > 0 && (
              <ul className="field-temporary-images" aria-label={t('tempMetaCatalogListAria')}>
                {pendingBoothMeta.catalogImages.map((image, idx) => (
                  <li key={image.id}>
                    <button
                      type="button"
                      className="field-temporary-image-open"
                      aria-label={t('tempMetaViewCatalogAria', { index: idx + 1 })}
                      onClick={() => openViewer(pendingBoothMeta.catalogImages, t('photoCatCatalog'), image.id)}
                    >
                      <img src={image.preview} alt={`${t('photoCatCatalog')} ${idx + 1}`} />
                    </button>
                    <button
                      type="button"
                      className="field-temporary-image-remove"
                      aria-label={t('tempMetaRemoveCatalogAria', { index: idx + 1 })}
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
            const suffix = multiple ? t('tempItemSuffix', { index: index + 1 }) : '';
            const nameId = `${formId}-item-${item.id}`;
            const priceId = `${nameId}-price`;
            const capId = `${nameId}-cap`;
            const capPanelId = `${nameId}-cap-panel`;
            const capOpen = openCaps.has(item.id) || item.limit.trim() !== '';
            const imagesDisabled = formDisabled;
            const itemImageEvents = imageInputEvents(files => chooseItemImages(item.id, files), imagesDisabled, {
              onDragStateChange: active => setDragItemId(previous => (active ? item.id : previous === item.id ? null : previous)),
            });
            return <section key={item.id} className={multiple ? 'field-temporary-item-card' : 'field-temporary-item-single'} aria-label={t('tempItemCardAria', { index: index + 1 })}>
              <div className="field-temporary-item-head">
                <label htmlFor={nameId} className="ui-num">{multiple ? t('tempItemHeading', { index: index + 1 }) : t('tempItemNameLabel')}</label>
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
                      aria-label={t('tempItemRemoveAria', { index: index + 1 })}
                      onClick={() => removeItem(item.id)}
                    >
                      <X size={14} aria-hidden="true" />{t('tempItemRemoveBtn')}
                    </button>
                  )}
                </span>
              </div>
              <div className="field-temporary-product">
                <BoothProductNameCombobox
                  id={nameId}
                  value={item.name}
                  products={boothExistingProducts}
                  placeholder={requireTaskProducts || items.length > 1 ? t('tempItemNamePlaceholderReq') : t('tempItemNamePlaceholderOpt')}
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
                      aria-label={t('tempItemAddImgAria', { suffix })}
                      title={t('tempItemAddImgTitle')}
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
                  aria-label={t('tempItemSelectImgAria', { suffix })}
                  onChange={event => {
                    chooseItemImages(item.id, Array.from(event.currentTarget.files ?? []));
                    event.currentTarget.value = '';
                  }}
                />
              </div>
              {item.images.length > 0 && (
                <ul className="field-temporary-images" aria-label={t('tempItemImagesAria', { suffix })}>
                  {item.images.map((image, imgIdx) => (
                    <li key={image.id}>
                      <button
                        type="button"
                        className="field-temporary-image-open"
                        aria-label={t('tempItemViewImgAria', { index: imgIdx + 1 })}
                        onClick={() => openViewer(item.images, t('boothProductImageLabel'), image.id)}
                      >
                        <img src={image.preview} alt={`${t('boothProductImageLabel')} ${imgIdx + 1}`} />
                      </button>
                      <button
                        type="button"
                        className="field-temporary-image-remove"
                        aria-label={t('tempItemRemoveImgAria', { index: imgIdx + 1 })}
                        onClick={() => removeItemImage(item.id, image)}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <FieldItemImageQuality item={item} disabled={imagesDisabled} onChange={updateItem} />
              <div className="field-entry-grid">
                <div className="field-temp-price-field">
                  <label htmlFor={priceId}>{t('tempItemRefPriceLabel')}</label>
                  <span className="field-temp-price-input">
                    <input
                      id={priceId}
                      value={item.price}
                      inputMode="numeric"
                      placeholder={t('tempItemOptionalPlaceholder')}
                      onChange={event => updateItem(item.id, { price: event.currentTarget.value })}
                    />
                    <button
                      type="button"
                      className="field-temp-cap-toggle"
                      data-open={capOpen || undefined}
                      aria-expanded={capOpen}
                      aria-controls={capPanelId}
                      aria-label={!capOpen ? t('tempItemSetCapAria', { suffix }) : item.limit.trim() ? t('tempItemClearCapAria', { suffix }) : t('tempItemHideCapAria', { suffix })}
                      title={!capOpen ? t('tempItemSetCapTitle') : item.limit.trim() ? t('tempItemClearCapTitle') : t('tempItemHideCapTitle')}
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
                <label>{t('tempItemQtyLabel')}<input
                  value={item.quantity}
                  inputMode="numeric"
                  required
                  onChange={event => updateItem(item.id, { quantity: event.currentTarget.value })}
                /></label>
              </div>
              <div className="field-temp-cap-expand" id={capPanelId} data-open={capOpen || undefined} inert={!capOpen}>
                <div className="field-temp-cap-expand__inner">
                  <label className="field-temp-cap-label">{t('tempItemCapLabel')}<input
                    id={capId}
                    value={item.limit}
                    inputMode="numeric"
                    placeholder={t('tempItemCapPlaceholder')}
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
          <Plus size={15} aria-hidden="true" />{t('tempAddAnotherItemBtn')}
        </button>

        <div className="field-temp-customer">
          <div className="field-temp-customer-head">
            <label htmlFor={`${formId}-customer`}>{t('tempCustomerLabel')}</label>
            <small className="field-temp-customer-hint">{t('tempCustomerHint')}</small>
          </div>
          <div className="field-temp-customer-chips" role="group" aria-label={t('tempCustomerChipsAria')}>
            {customerChips.map(name => {
              const chipKey = customerNameKey(name);
              const isDefault = chipKey === defaultCustomerKey;
              const selected = isDefault ? !customerKey || customerKey === defaultCustomerKey : customerKey === chipKey;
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
                <span>{isDefault ? defaultCustomerLabel : name}</span>
              </button>;
            })}
          </div>
          <input
            id={`${formId}-customer`}
            value={customer}
            maxLength={200}
            placeholder={defaultCustomerLabel}
            onChange={event => setCustomer(event.currentTarget.value)}
          />
        </div>
        <label>{t('tempNoteLabel')}<textarea
          value={note}
          rows={2}
          maxLength={2000}
          onChange={event => setNote(event.currentTarget.value)}
        /></label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="field-primary" disabled={formDisabled}>{submitLabel}</button>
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
