import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { allowedPrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { catalogDemandImageOptions, checkDemandImageInput, precompressDemandImage, type DemandImageProfile } from '../lib/field-task-location.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { Check, Plus } from 'lucide-react';
import { normalizeBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { evaluateBoothUrlDraft } from '../lib/task-booth-shared.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { catalogLookupIndex } from '../lib/task-entry-booth.ts';
import type { CrossDayBoothCandidate, TaskEntryBooth, TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
import {
  addCustomerSlot,
  addSharedProduct,
  applyAiProductsToMultiCustomerState,
  buildMultiCustomerDraftCustomers,
  createInitialEntryState,
  filterAvailableCustomerCandidates,
  getFocusedCustomer,
  getProductSelectedCustomerCount,
  isMultiCustomerMode,
  MAX_MULTI_CUSTOMERS,
  MAX_SHARED_PRODUCTS,
  pickCatalogImpactCustomerName,
  removeCustomerSlot,
  removeSharedProduct,
  requiresSharedProductDeleteConfirm,
  setFocusedCustomer,
  summarizeCustomerSlot,
  summarizeMultiCustomerBooth,
  toggleCustomerProductSelection,
  updateCustomerSelection,
  updateCustomerSlot,
  updateSharedProduct,
  type CustomerProductSelection,
  type MultiCustomerEntryState,
  type SharedBoothProduct,
} from '../lib/task-entry-multi-customer.ts';
import { CrossDayBoothSyncControls, reusablePaths, useCrossDayBooths } from './CrossDayBoothSyncControls.tsx';
import { customerNameKey, readLastSelectedCustomerName, sortCustomerCandidates, writeLastSelectedCustomerName, type CustomerSelectionScope } from '../lib/customer-selection-memory.ts';
import { classifyCustomerCandidateSource } from '../lib/team-customer-presets.ts';
import { taskEntryAmount } from '../lib/task-management-stage-8l.ts';
import { isTaskEntryDraftDirty } from '../lib/task-management-ux.ts';
import {
  classifyTaskEntryKeyDown,
  defaultTaskEntryContinueMode,
  formatTaskEntryShortcut,
  resolveInitialEntryCustomer,
  resolvePostContinueFocus,
  resolveTaskEntryInitialFocus,
  selectQuickCustomerChips,
  summarizeTaskEntryProducts,
  type TaskEntryContinueMode,
  type TaskEntrySource,
} from '../lib/task-entry-ux.ts';
import type { TweetAiAuthScope } from '../lib/tweet-ai-autofill.ts';
import {
  detectPublicAutofillUrlFromInput,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  resolveBoothNameApplyAction,
  resolveCatalogBoothStateForAi,
  aiSwitchLabel, resolveAiEntryWithDayLoading, resolveEntryTargetLocationFromAi,
} from '../lib/tweet-ai-entry-adapters.ts';
import { Button } from '../ui/index.ts';
import ProductQuickPresetDialog from './ProductQuickPresetDialog.tsx';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import { BoothCircleLinkField, BoothSharedNoteDrawer } from './TaskBoothSharedFields.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import { useTeamProductQuickPresets } from './useTeamProductQuickPresets.ts';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger,
  TweetUrlQuickTrigger,
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import { DraftImages, ImagePicker, type DraftImage } from './task-entry/DraftImageStrip.tsx';
import { MultiCustomerBoothSummary } from './task-entry/MultiCustomerBoothSummary.tsx';
import { MultiCustomerFocusBar } from './task-entry/MultiCustomerFocusBar.tsx';
import { MultiCustomerProductCard } from './task-entry/MultiCustomerProductCard.tsx';
import { TaskEntryHeader } from './task-entry/TaskEntryHeader.tsx';
import { useTasksMessages } from '../i18n/tasks.ts';
import './task-entry.css';

type Props = {
  priorityMode?: EventPriorityMode;
  aiBoothNoteEnabled?: boolean;
  requireTaskProducts?: boolean;
  catalog: TaskEntryCatalog;
  scope?: CustomerSelectionScope & { client?: SupabaseClient };
  customerTaskCounts?: ReadonlyMap<string, number>;
  initialDay?: string | null;
  initialHallId?: string;
  initialBoothId?: string;
  initialJoinedBoothCode?: string;
  initialCustomer?: string;
  initialCustomerId?: string;
  entrySource?: TaskEntrySource;
  initialAiPrefill?: TweetAiApplyPayload | null;
  lockedDays?: readonly (string | null)[];
  /** @deprecated 品书图已由 BoothSharedNoteDrawer 内部签发缩略图与灯箱；保留签名仅为兼容既有调用方，不再使用。 */
  renderCatalogImages?: (images: readonly FieldDemandImage[]) => ReactNode;
  onSave: (draft: TaskEntryDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onTargetChange?: (target: TaskEntryTarget) => void;
  getExtraBoothProducts?: (target: { boothId: string; joinedBoothId?: string; partnerBoothId?: string }) => readonly BoothExistingProductSource[];
  onAiApplied?: () => void;
  onEnsureDayLoaded?: (day: string | null) => Promise<TaskEntryCatalog | null> | void;
};

export type TaskEntryTarget = { day: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string };

type BoothDraft = {
  text: string; original: string; catalogImages: DraftImage[]; catalogImagesHd?: boolean; version: string | null;
  existingCatalogImagePaths?: string[]; syncBoothToEventDays?: string[]; products?: BoothExistingProductSource[];
};
type BoothUrlDraft = { value: string | null; original: string | null; raw: string; invalid: boolean };
type SavedBanner = { id: number; text: string; count: number };
type SubmitTarget = 'close' | TaskEntryContinueMode;

const maxImages = 10;
const savedBannerMs = 4000;
const continueButtons = [
  { mode: 'same_booth', labelKey: 'teKeepBooth', hintKey: 'teKeepBoothHint' },
  { mode: 'same_customer', labelKey: 'teKeepCustomer', hintKey: 'teKeepCustomerHint' },
] as const satisfies readonly { mode: TaskEntryContinueMode; labelKey: 'teKeepBooth' | 'teKeepCustomer'; hintKey: 'teKeepBoothHint' | 'teKeepCustomerHint' }[];

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
    || navigator.platform || navigator.userAgent;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** 表单内的下拉列表，或页面上其他浮层（对话框、链接气泡、看图器）打开时，Esc／Enter 交给浮层自己处理。 */
function hasOpenTaskEntryPopup(formElement: HTMLFormElement | null): boolean {
  if (formElement?.querySelector('[role="listbox"]')) return true;
  if (typeof document === 'undefined') return false;
  if (document.querySelector('.booth-url-popover, .field-image-viewer')) return true;
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]'))
    .some(element => !formElement || !element.contains(formElement));
}

function formatYen(minor: number): string {
  return `¥${minor.toLocaleString('ja-JP')}`;
}

export default function TaskEntryPanel({
  priorityMode = 'three_tier', aiBoothNoteEnabled = false, requireTaskProducts = true, catalog, scope, customerTaskCounts,
  initialDay, initialHallId, initialBoothId, initialJoinedBoothCode, initialCustomer, initialCustomerId, entrySource,
  initialAiPrefill, lockedDays, onSave, onClose, onDirtyChange, onTargetChange, getExtraBoothProducts, onAiApplied, onEnsureDayLoaded,
}: Props) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const initialLocation = initialBoothId ? catalogLookupIndex(catalog).byId.get(initialBoothId) : undefined;
  const firstHall = initialLocation?.hall ?? catalog.halls.find(hall => hall.id === initialHallId
    && (initialDay === undefined || hall.day === initialDay));
  const firstOpenDay = catalog.days.findIndex(date => !lockedDays?.includes(date));
  const [day, setDay] = useState(initialDay !== undefined && catalog.days.includes(initialDay) ? initialDay
    : firstHall ? firstHall.day : catalog.days[Math.max(0, firstOpenDay)] ?? null);
  useEffect(() => { onEnsureDayLoaded?.(day); }, [catalog, day, onEnsureDayLoaded]);

  const halls = catalog.halls.filter(hall => hall.day === day);
  const [hallId, setHallId] = useState(firstHall?.id ?? (halls.length === 1 ? halls[0].id : ''));
  const hall = halls.find(current => current.id === hallId);
  const singleHall = halls.length === 1 && hall ? hall : undefined;
  const singleHallLabel = singleHall ? (singleHall.venueName ? `${singleHall.venueName} · ${singleHall.name}` : singleHall.name) : '';
  const firstBooth = initialLocation?.booth;
  const [point, setPoint] = useState<{ catalog: TaskEntryCatalog; booth: TaskEntryBooth }>();
  const [boothDrafts, setBoothDrafts] = useState<Record<string, BoothDraft>>({});
  const boothField = useTaskBoothInput(hall?.booths, {
    code: initialJoinedBoothCode ?? firstBooth?.code,
    boothId: initialBoothId,
    partnerId: initialJoinedBoothCode ? firstBooth?.joinedBooth?.boothIds[1] : undefined,
  }, undefined, hall?.numbering, point?.catalog === catalog ? point.booth : undefined);
  const { booth, joined: joinedMatch, selected: selectedBooth, boothName, existingBoothName,
    nameChangeUnconfirmed, locationError: boothLocationError, nameError: boothNameError, error: boothWarning } = boothField;
  const boothValid = Boolean(booth && !boothLocationError);
  const crossDay = useCrossDayBooths({ scope, halls: catalog.halls, lockedDays }, {
    day, hallId, boothId: boothValid ? booth?.id : undefined, joined: !!joinedMatch, partnerCode: joinedMatch?.right.code,
  });
  useEffect(() => { if (crossDay.point) setPoint({ catalog, booth: crossDay.point.booth }); }, [crossDay.point]);

  const boothNote = selectedBooth?.note;
  const catalogImages = selectedBooth?.catalogImages ?? boothNote?.images ?? [];
  const boothNoteKey = joinedMatch ? `${joinedMatch.left.id}/${joinedMatch.right.id}` : booth?.id;
  const previousDraft = boothNoteKey ? boothDrafts[boothNoteKey] : undefined;
  const existingCatalogImagePaths = previousDraft?.existingCatalogImagePaths?.filter(path => !catalogImages.some(i => i.path === path)) ?? [];
  const syncBoothToEventDays = previousDraft?.syncBoothToEventDays?.filter(d => crossDay.days.includes(d)) ?? [];
  const boothUploadCount = (boothNote?.images?.length ?? 0) + existingCatalogImagePaths.length;
  const existingBoothInfoUrl = resolveBoothInfoUrl(selectedBooth);
  const boothExistingProducts = useMemo(() => {
    if (!booth || boothLocationError) return [];
    const catalogItems = selectedBooth?.existingProducts ?? [];
    const extraItems = getExtraBoothProducts?.({
      boothId: booth.id,
      joinedBoothId: joinedMatch?.left.joinedBooth?.id,
      partnerBoothId: joinedMatch?.right.id,
    }) ?? [];
    return mergeBoothExistingProducts({ catalogProducts: [...catalogItems, ...extraItems, ...(previousDraft?.products ?? [])] });
  }, [booth, boothLocationError, selectedBooth?.existingProducts, getExtraBoothProducts, joinedMatch?.left.joinedBooth?.id, joinedMatch?.right.id, previousDraft?.products]);

  const nextId = useRef(1);
  const allocateId = () => nextId.current++;
  const [lastSelectedCustomer, setLastSelectedCustomer] = useState(() => scope ? readLastSelectedCustomerName(scope) : '');
  function rememberCustomer(name: string) {
    if (scope) writeLastSelectedCustomerName(scope, name);
    setLastSelectedCustomer(name.trim());
  }

  // 开窗时一次性决定默认客户，并同时作为未保存比较基准，避免未编辑直接关闭时误触保护提示。
  // 当外部指定了 customerId 锚定时，严格保留其原始拼写，避免大小写归一化替换导致保存触发 PT409。
  const initialPinnedId = initialCustomerId && initialCustomer?.trim() ? initialCustomerId : undefined;
  const [initialResolvedCustomer] = useState(() => (
    initialPinnedId && initialCustomer?.trim()
      ? initialCustomer.trim()
      : resolveInitialEntryCustomer({
        filterCustomer: initialCustomer,
        lastSelectedCustomer,
        rankedCustomers: sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), lastSelectedCustomer, catalog.teamCustomers),
      })
  ));
  const [chipAnchorCustomer] = useState(lastSelectedCustomer);
  const [baselineCustomer, setBaselineCustomer] = useState(initialResolvedCustomer);
  const [entryState, setEntryState] = useState<MultiCustomerEntryState>(() => createInitialEntryState({
    customerName: initialResolvedCustomer,
    customerId: initialPinnedId,
    priority: 'normal',
    allocateId,
  }));
  const entryStateRef = useRef(entryState);
  entryStateRef.current = entryState;
  const mountedRef = useRef(true);
  const [pinnedCustomers, setPinnedCustomers] = useState<Record<number, { id: string; name: string }>>(() => (
    initialPinnedId ? { [entryState.focusedCustomerId]: { id: initialPinnedId, name: initialResolvedCustomer } } : {}
  ));

  const multiCustomer = isMultiCustomerMode(entryState);
  const focusedCustomer = getFocusedCustomer(entryState);
  const customer = focusedCustomer.customerName;
  const options = allowedPrioritiesForEventMode(priorityMode);
  const priority = options.includes(focusedCustomer.priority) ? focusedCustomer.priority : 'normal';
  const orderNote = focusedCustomer.orderNote;
  const orderPictures = focusedCustomer.orderPictures;
  const orderNoteImagesHd = focusedCustomer.orderNoteImagesHd;
  const products = entryState.products;

  const singleModeProducts = useMemo(() => products.map(p => {
    const sel = focusedCustomer.selections[p.id];
    return { ...p, quantity: sel?.quantity ?? '1', cap: sel?.cap ?? '' };
  }), [products, focusedCustomer.selections]);
  const enteredProducts = requireTaskProducts ? singleModeProducts : singleModeProducts.filter(product =>
    product.name.trim() || product.price.trim() || product.cap.trim() || product.productImages.length
    || (product.quantity.trim() && product.quantity.trim() !== '1'));
  const productless = !multiCustomer && !requireTaskProducts && enteredProducts.length === 0;
  const focusedCustomerProductless = multiCustomer && !requireTaskProducts
    && !products.some(p => focusedCustomer.selections[p.id]?.checked);

  const customerSummaries = useMemo(
    () => (multiCustomer ? entryState.customers.map((c, idx) => summarizeCustomerSlot(entryState, c, idx, requireTaskProducts)) : []),
    [entryState, multiCustomer, requireTaskProducts],
  );
  const focusedCustomerSummary = useMemo(
    () => customerSummaries.find(s => s.customerId === focusedCustomer.id),
    [customerSummaries, focusedCustomer.id],
  );
  const boothSummary = useMemo(
    () => (multiCustomer ? summarizeMultiCustomerBooth(entryState, priorityMode, requireTaskProducts) : null),
    [entryState, multiCustomer, priorityMode, requireTaskProducts],
  );

  const [openCaps, setOpenCaps] = useState<ReadonlySet<string>>(() => new Set());
  const [boothUrlDrafts, setBoothUrlDrafts] = useState<Record<string, BoothUrlDraft>>({});
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [urlExpanded, setUrlExpanded] = useState(false);
  const [circleExpanded, setCircleExpanded] = useState(false);
  const [boothNoteExpanded, setBoothNoteExpanded] = useState(false);
  const [orderNoteDrag, setOrderNoteDrag] = useState(false);
  const [productDragId, setProductDragId] = useState<number | null>(null);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const presetScope = useMemo(
    () => (scope?.client ? { client: scope.client, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId } : null),
    [scope?.client, scope?.teamId, scope?.eventId, scope?.userId],
  );
  const quickPresets = useTeamProductQuickPresets(presetScope);
  const resolvedEntrySource: TaskEntrySource = entrySource ?? (initialBoothId ? 'booth' : 'general');
  const [lastContinueMode, setLastContinueMode] = useState<TaskEntryContinueMode>(() => defaultTaskEntryContinueMode(resolvedEntrySource));
  const [submittingTarget, setSubmittingTarget] = useState<SubmitTarget | null>(null);
  const [sessionAddedCount, setSessionAddedCount] = useState(0);
  const [savedBanner, setSavedBanner] = useState<SavedBanner | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiInitialUrl, setAiInitialUrl] = useState<string | null>(null);
  const [aiAutoOpenKey, setAiAutoOpenKey] = useState(0);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiHasDraft, setAiHasDraft] = useState(false);
  const [dismissedTriggerUrl, setDismissedTriggerUrl] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [pendingAiCircleName, setPendingAiCircleName] = useState<{ key: string; value: string } | null>(null);
  const initialAiAppliedRef = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const hallSelectRef = useRef<HTMLSelectElement>(null);
  const boothInputRef = useRef<HTMLInputElement>(null);
  const customerInputRef = useRef<HTMLInputElement>(null);
  const mobileSheet = useMobileSheetHost(form);
  const request = useRef<AbortController>(undefined);
  const urlToastTimer = useRef<number>(undefined);
  const bannerSeq = useRef(0);
  const orderNotesId = useId();
  const notesId = useId();
  const circleId = useId();
  const isMac = useMemo(detectMacPlatform, []);
  const submitShortcut = formatTaskEntryShortcut(isMac, 'submit');
  const continueShortcut = formatTaskEntryShortcut(isMac, 'continue');
  const aiScope = useMemo<TweetAiAuthScope | null>(() => (
    scope?.client ? { kind: 'member', teamId: scope.teamId, eventId: scope.eventId } : null
  ), [scope?.client, scope?.teamId, scope?.eventId]);
  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    crossDay: { scope, halls: catalog.halls, lockedDays, ensureDay: onEnsureDayLoaded },
    ensureDayLoaded: onEnsureDayLoaded,
    defaultLocation: boothValid && hall
      ? { eventDay: day, hallId: hall.id, hallName: hall.name, boothCode: boothField.code } : undefined,
    days: catalog.days,
    halls: catalog.halls.map(item => ({
      id: item.id, day: item.day, name: item.name, venueName: item.venueName, canAdd: item.canAdd,
      boothsLoaded: item.boothsLoaded,
    })),
    resolveBoothState: (query, hydrated) => resolveCatalogBoothStateForAi((hydrated ?? catalog).halls, query),
  }), [catalog, scope, lockedDays, onEnsureDayLoaded, boothValid, hall, day, boothField.code]);

  const normalizedCustomer = customer.normalize('NFKC').trim().toLowerCase();
  const teamCustomerKeys = useMemo(
    () => new Set((catalog.teamCustomers ?? []).map(customerNameKey).filter(Boolean)),
    [catalog.teamCustomers],
  );
  const normalizedEventCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (customerTaskCounts) {
      for (const [rawName, count] of customerTaskCounts) {
        const key = customerNameKey(rawName);
        if (key) map.set(key, (map.get(key) ?? 0) + count);
      }
    }
    return map;
  }, [customerTaskCounts]);
  const rankedCustomers = useMemo(() => sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), lastSelectedCustomer, catalog.teamCustomers),
    [catalog.customers, catalog.teamCustomers, customerTaskCounts, lastSelectedCustomer]);
  const availableCustomers = useMemo(
    () => (multiCustomer ? filterAvailableCustomerCandidates(rankedCustomers, entryState.customers, focusedCustomer.id) : rankedCustomers),
    [rankedCustomers, multiCustomer, entryState.customers, focusedCustomer.id],
  );
  const customers = availableCustomers.filter(name => name.normalize('NFKC').toLowerCase().includes(normalizedCustomer));
  const customerSuggestionOptions = useMemo(() => {
    const showSourceTag = teamCustomerKeys.size > 0;
    return customers.map(name => {
      if (!showSourceTag) return { key: name, label: name };
      const source = classifyCustomerCandidateSource(name, teamCustomerKeys, normalizedEventCounts);
      return source === 'event'
        ? { key: name, label: name, tag: t('teCustomerGroupEvent'), tagTone: 'event' as const }
        : { key: name, label: name, tag: t('teCustomerGroupTeam'), tagTone: 'team' as const };
    });
  }, [customers, teamCustomerKeys, normalizedEventCounts, t]);
  const quickCustomers = useMemo(() => {
    const chipPool = sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), chipAnchorCustomer, catalog.teamCustomers);
    const filteredPool = multiCustomer ? filterAvailableCustomerCandidates(chipPool, entryState.customers, focusedCustomer.id) : chipPool;
    return selectQuickCustomerChips({ rankedCustomers: filteredPool, max: 5 });
  }, [catalog.customers, catalog.teamCustomers, customerTaskCounts, chipAnchorCustomer, multiCustomer, entryState.customers, focusedCustomer.id]);
  const customerKey = customerNameKey(customer);
  const pinnedForFocused = pinnedCustomers[focusedCustomer.id];
  const activePinnedCustomerId = pinnedForFocused && customer.trim() === pinnedForFocused.name ? pinnedForFocused.id : undefined;
  const customerSearching = Boolean(customerKey)
    && !activePinnedCustomerId
    && !quickCustomers.some(name => customerNameKey(name) === customerKey)
    && !rankedCustomers.some(name => customerNameKey(name) === customerKey);

  const changedBooth = !!previousDraft && (previousDraft.text.trim() !== previousDraft.original.trim()
    || previousDraft.catalogImages.length > 0 || existingCatalogImagePaths.length > 0);
  const sameNoteVersion = previousDraft?.version === (boothNote?.version ?? null);
  const boothDraft = changedBooth || sameNoteVersion ? previousDraft : undefined;
  const noteConflict = changedBooth && !sameNoteVersion;
  const boothUrlDraft = boothNoteKey ? boothUrlDrafts[boothNoteKey] : undefined;
  const supportsBoothInfoUrl = Boolean(booth && Object.hasOwn(booth, 'boothInfoUrl'));
  const currentBoothInfoUrl = boothUrlDraft ? (boothUrlDraft.invalid ? null : boothUrlDraft.value) : existingBoothInfoUrl;
  const currentBoothUrlRaw = boothUrlDraft ? boothUrlDraft.raw : (existingBoothInfoUrl ?? '');
  const currentBoothUrlError = boothUrlDraft?.invalid ? t('burlInvalidUrl') : null;
  const boothUrlChanged = Boolean(supportsBoothInfoUrl && boothUrlDraft && !boothUrlDraft.invalid && boothUrlDraft.value !== boothUrlDraft.original);
  const locked = lockedDays?.includes(day) ?? false;
  const unavailable = !catalog.canAdd || locked || hall?.canAdd === false || !catalog.days.length;
  const detectedQuickSourceUrl = useMemo(() => (
    detectPublicAutofillUrlFromInput(currentBoothInfoUrl)?.canonicalUrl
    ?? detectPublicAutofillUrlFromInput(boothField.circleNameValue)?.canonicalUrl
    ?? null
  ), [currentBoothInfoUrl, boothField.circleNameValue]);
  const quickTriggerUrl = detectedQuickSourceUrl && detectedQuickSourceUrl !== dismissedTriggerUrl ? detectedQuickSourceUrl : null;

  const hasDraft = multiCustomer
    || Object.values(boothDrafts).some(d => d.existingCatalogImagePaths?.length || d.syncBoothToEventDays?.length)
    || Boolean(boothNameError) || Boolean(currentBoothUrlError) || isTaskEntryDraftDirty({
      customer, baselineCustomer, products: singleModeProducts, priority, orderNote, orderPictures,
      boothName, existingBoothName, boothDrafts, boothUrlDrafts,
    });
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => { onDirtyChangeRef.current?.(hasDraft); }, [hasDraft]);
  const onTargetChangeRef = useRef(onTargetChange);
  useEffect(() => { onTargetChangeRef.current = onTargetChange; });
  const liveBoothId = booth?.id;
  const liveJoinedCode = joinedMatch?.code;
  useEffect(() => {
    onTargetChangeRef.current?.({ day, hallId: hallId || undefined, boothId: liveBoothId, joinedBoothCode: liveJoinedCode });
  }, [day, hallId, liveBoothId, liveJoinedCode]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      request.current?.abort();
      if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
      onDirtyChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (!pendingAiCircleName || !boothNoteKey || boothLocationError || boothNoteKey !== pendingAiCircleName.key) return;
    boothField.setCircleName(pendingAiCircleName.value);
    setPendingAiCircleName(null);
  }, [boothNoteKey, boothLocationError, pendingAiCircleName]);

  useEffect(() => {
    if (!savedBanner) return;
    const timer = window.setTimeout(() => {
      setSavedBanner(current => current?.id === savedBanner.id ? null : current);
    }, savedBannerMs);
    return () => window.clearTimeout(timer);
  }, [savedBanner]);

  // 桌面开窗时聚焦第一个待填栏；手机抽屉内不自动聚焦，避免一打开就弹出软键盘。
  useEffect(() => {
    if (mobileSheet.inSheet || initialAiPrefill) return;
    const frame = requestAnimationFrame(() => {
      const formElement = form.current;
      if (!formElement || formElement.closest('[data-mobile-sheet]')) return;
      if (formElement.contains(document.activeElement)) return;
      const target = resolveTaskEntryInitialFocus({
        hasHall: Boolean(hall), hallCount: halls.length, hasBooth: boothValid, hasCustomer: Boolean(customer.trim()),
      });
      const element: HTMLElement | null | undefined = target === 'hall' ? hallSelectRef.current
        : target === 'booth' ? boothInputRef.current
        : target === 'customer' ? customerInputRef.current
        : formElement.querySelector<HTMLInputElement>('[data-product-name]');
      if (element && !(element as HTMLInputElement).disabled) element.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  function setFocusedCustomerName(next: string) {
    const slotId = focusedCustomer.id;
    const pinned = pinnedCustomers[slotId];
    const nextCustomerId = pinned && next.trim() === pinned.name ? pinned.id : undefined;
    setEntryState(prev => updateCustomerSlot(prev, slotId, { customerName: next, customerId: nextCustomerId }));
    if (pinned && !nextCustomerId) {
      setPinnedCustomers(prev => { const copy = { ...prev }; delete copy[slotId]; return copy; });
    }
  }

  function handleAddCustomer() {
    setError('');
    setEntryState(prev => addCustomerSlot(prev, allocateId, MAX_MULTI_CUSTOMERS));
    if (!mobileSheet.inSheet) requestAnimationFrame(() => customerInputRef.current?.focus());
  }

  function handleRemoveCustomer(targetCustomerId: number) {
    setError('');
    setEntryState(prev => removeCustomerSlot(prev, targetCustomerId, allocateId, { requireTaskProducts }));
    setPinnedCustomers(prev => {
      if (!Object.hasOwn(prev, targetCustomerId)) return prev;
      const copy = { ...prev }; delete copy[targetCustomerId]; return copy;
    });
    setOpenCaps(prev => {
      const prefix = `${targetCustomerId}:`;
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) { if (key.startsWith(prefix)) changed = true; else next.add(key); }
      return changed ? next : prev;
    });
  }

  async function applyAiPayload(payload: TweetAiApplyPayload) {
    setError('');
    setAiNotice('');
    const notices: string[] = [];
    const preserve = !payload.boothCode?.trim() && !payload.boothMatch?.matched && boothValid
      && !(payload.eventDay && lockedDays?.includes(payload.eventDay));
    const { activeCatalog, resolved } = preserve ? { activeCatalog: catalog, resolved: null }
      : await resolveAiEntryWithDayLoading(payload, {
        targetDay: payload.eventDay ?? day, lockedDays, ensureDayLoaded: onEnsureDayLoaded,
      }, fresh => {
        const activeCatalog = fresh ?? catalog;
        const resolved = resolveEntryTargetLocationFromAi(activeCatalog.halls, payload, { lockedDays, requireCanAdd: true });
        return { activeCatalog, halls: activeCatalog.halls, resolved };
      });
    if (!mountedRef.current) return;

    let targetKey: string | null = null;
    let targetExistingName: string | null = null;
    let targetExistingUrl: string | null = null;
    let targetExistingNoteText = '';
    let targetExistingNoteVersion: string | null = null;
    let targetHasCatalogImages = false;
    let targetCatalogUploadCount = 0;
    let targetSupportsUrl = false;

    if (resolved?.matched && resolved.hallId && resolved.boothCode) {
      if (resolved.autoSwitchedHall) {
        notices.push(t('teAiAutoSwitchedHallNotice', { hall: aiSwitchLabel(resolved, day) }));
      }
      setDay(resolved.day);
      setHallId(resolved.hallId);
      boothField.reset(resolved.boothCode);
      targetKey = resolved.boothNoteKey;
      targetExistingName = resolved.existingBoothName;
      targetExistingUrl = resolved.existingBoothInfoUrl;
      targetExistingNoteText = resolved.existingBoothNoteText;
      targetExistingNoteVersion = resolved.existingBoothNoteVersion;
      targetHasCatalogImages = resolved.hasCatalogImages;
      targetCatalogUploadCount = resolved.existingCatalogUploadCount;
      targetSupportsUrl = resolved.supportsBoothInfoUrl;
    } else if (resolved?.lockedDayBlocked) {
      setAiNotice(t('teAiDaySettledWarn'));
      return;
    } else if (resolved?.hallId) {
      setDay(resolved.day);
      setHallId(resolved.hallId);
      boothField.reset(resolved.boothCode ?? '');
      if (payload.boothCode) notices.push(t('teAiBoothUnmatchedMap', { code: displayCode(payload.boothCode) }));
    } else if (resolved && resolved.day !== null && activeCatalog.days.includes(resolved.day)) {
      setDay(resolved.day);
      const availableHalls = activeCatalog.halls.filter(current => current.day === resolved.day);
      setHallId(availableHalls.length === 1 ? availableHalls[0].id : '');
      boothField.reset();
      if (payload.boothCode) notices.push(t('teAiBoothSelectHall', { code: displayCode(payload.boothCode) }));
    } else {
      if (payload.boothCode) notices.push(t('teAiBoothUnmatchedHalls', { code: displayCode(payload.boothCode) }));
      if (booth && !boothLocationError && boothNoteKey) {
        targetKey = boothNoteKey;
        targetExistingName = existingBoothName;
        targetExistingUrl = existingBoothInfoUrl;
        targetExistingNoteText = boothNote?.text ?? '';
        targetExistingNoteVersion = boothNote?.version ?? null;
        targetHasCatalogImages = catalogImages.length > 0;
        targetCatalogUploadCount = boothUploadCount;
        targetSupportsUrl = supportsBoothInfoUrl;
      }
    }

    if (targetKey) {
      const nextCircleName = resolveBoothNameApplyAction({
        existingBoothName: targetExistingName, aiCircleName: payload.circleName, mode: 'member',
      });
      setPendingAiCircleName(nextCircleName !== null ? { key: targetKey, value: nextCircleName } : null);
      if (targetSupportsUrl && payload.boothInfoUrl?.trim()) {
        const normalizedUrl = normalizeBoothInfoUrl(payload.boothInfoUrl);
        if (normalizedUrl) {
          const urlKey = targetKey, originalUrl = targetExistingUrl;
          setBoothUrlDrafts(previous => {
            const existing = previous[urlKey];
            const original = existing ? existing.original : originalUrl;
            return { ...previous, [urlKey]: { value: normalizedUrl, original, raw: normalizedUrl, invalid: false } };
          });
        }
      }
      const validCatalogFiles: File[] = [];
      const targetCatalogImagesHd = boothDrafts[targetKey]?.catalogImagesHd ?? true;
      const catalogPrecompress = catalogDemandImageOptions(targetCatalogImagesHd);
      if (payload.uploadCatalogImages && payload.catalogImageFiles.length > 0 && !targetHasCatalogImages) {
        for (const file of payload.catalogImageFiles) {
          if (targetCatalogUploadCount + validCatalogFiles.length >= maxImages) break;
          try {
            checkDemandImageInput(file);
            void precompressDemandImage(file, catalogPrecompress);
            validCatalogFiles.push(file);
          } catch { /* Skip invalid files safely. */ }
        }
      }
      const draftKey = targetKey, baseNoteText = targetExistingNoteText, baseNoteVersion = targetExistingNoteVersion;
      if (payload.boothNotice?.trim() || validCatalogFiles.length > 0 || payload.syncBoothToEventDays?.length || payload.crossDaySource) {
        setBoothNoteExpanded(true);
        setBoothDrafts(previous => {
          const currentDraft: BoothDraft = previous[draftKey] ?? {
            text: baseNoteText, original: baseNoteText, catalogImages: [], version: baseNoteVersion,
          };
          const nextText = mergeBoothNoticeIntoNote(currentDraft.text, payload.boothNotice);
          const paths = [...new Set([...(currentDraft.existingCatalogImagePaths ?? []), ...reusablePaths(payload.crossDaySource)])];
          const remaining = Math.max(0, maxImages - targetCatalogUploadCount - currentDraft.catalogImages.length);
          const addedCatalogImages = validCatalogFiles.slice(0, remaining).map(file => ({ id: allocateId(), file }));
          return {
            ...previous,
            [draftKey]: {
              ...currentDraft, text: nextText, existingCatalogImagePaths: paths,
              products: payload.crossDaySource?.existingProducts ?? currentDraft.products,
              syncBoothToEventDays: payload.syncBoothToEventDays ?? currentDraft.syncBoothToEventDays,
              catalogImages: addedCatalogImages.length ? [...currentDraft.catalogImages, ...addedCatalogImages] : currentDraft.catalogImages,
            },
          };
        });
      }
    } else {
      setPendingAiCircleName(null);
    }

    if (payload.products.length > 0) {
      const latest = entryStateRef.current;
      const existingProductFiles = new Set(latest.products.flatMap(item => item.productImages.map(image => image.file)));
      const { state: nextState, truncatedCount } = applyAiProductsToMultiCustomerState(
        latest, payload.products, allocateId, MAX_SHARED_PRODUCTS,
      );
      for (const item of nextState.products) {
        for (const image of item.productImages) {
          if (!existingProductFiles.has(image.file)) {
            void precompressDemandImage(image.file, { profile: 'default', hd: Boolean(item.productImagesHd) });
          }
        }
      }
      if (truncatedCount > 0) {
        notices.push(t('teAiMaxProductsTrimmed', { max: MAX_SHARED_PRODUCTS, count: nextState.products.length }));
      }
      const targetFocusId = nextState.focusedCustomerId;
      const mergedNote = mergePurchaseLimitsIntoOrderNote(getFocusedCustomer(nextState).orderNote, payload.products);
      setEntryState(updateCustomerSlot(nextState, targetFocusId, { orderNote: mergedNote }));
    }

    setAiNotice(notices.length ? notices.join(' ') : t('teAiFilledDraftNotice'));
  }

  useEffect(() => {
    if (!initialAiPrefill || initialAiAppliedRef.current) return;
    const targetDay = initialBoothId ? initialDay ?? day : initialAiPrefill.eventDay ?? day;
    if (!initialAiPrefill.boothCode?.trim() && onEnsureDayLoaded
      && catalog.halls.some(h => h.day === targetDay && h.boothsLoaded === false)) {
      void onEnsureDayLoaded(targetDay);
      return;
    }
    initialAiAppliedRef.current = true;
    void applyAiPayload(initialAiPrefill).catch(cause => {
      if (!mountedRef.current) return;
      setError(cause instanceof Error ? cause.message : t('aiApplyFormFailed'));
    });
  }, [initialAiPrefill, initialBoothId, initialDay, day, catalog, onEnsureDayLoaded]);

  function changeHall(id: string) {
    setPendingAiCircleName(null);
    setHallId(id);
    setUrlExpanded(false);
    boothField.reset();
  }

  function selectDay(date: string | null) {
    if (date === day) return;
    setPendingAiCircleName(null);
    const availableHalls = catalog.halls.filter(current => current.day === date);
    setDay(date);
    changeHall(availableHalls.length === 1 ? availableHalls[0].id : '');
    setError('');
  }

  function triggerUrlFeedback() {
    setUrlPulseKey(previous => previous + 1);
    setUrlAnnouncement(t('teBoothUrlAutoCaptured'));
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => { setUrlAnnouncement(''); urlToastTimer.current = undefined; }, 3200);
  }

  function writeBoothUrlDraft(build: (original: string | null) => BoothUrlDraft) {
    if (!boothNoteKey || boothLocationError || !supportsBoothInfoUrl) return;
    setBoothUrlDrafts(previous => {
      const existing = previous[boothNoteKey];
      const original = existing ? existing.original : existingBoothInfoUrl;
      return { ...previous, [boothNoteKey]: build(original) };
    });
  }

  function reviveDismissedTrigger(url: string | null) {
    const source = detectPublicAutofillUrlFromInput(url);
    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
  }

  function handleBoothUrlRawChange(nextRaw: string) {
    const original = boothUrlDraft ? boothUrlDraft.original : existingBoothInfoUrl;
    const evaluated = evaluateBoothUrlDraft(nextRaw, original);
    if (evaluated.valid) {
      writeBoothUrlDraft(baseline => ({ value: evaluated.value, original: baseline, raw: nextRaw, invalid: false }));
      reviveDismissedTrigger(evaluated.value);
      setError('');
    } else {
      writeBoothUrlDraft(baseline => ({ value: nextRaw.trim() || null, original: baseline, raw: nextRaw, invalid: true }));
    }
  }

  function handleBoothUrlClear() {
    writeBoothUrlDraft(original => ({ value: null, original, raw: '', invalid: false }));
    setError('');
  }

  function handlePasteUrlExtracted(extractedUrl: string) {
    writeBoothUrlDraft(original => ({ value: extractedUrl, original, raw: extractedUrl, invalid: false }));
    reviveDismissedTrigger(extractedUrl);
    setError('');
    triggerUrlFeedback();
  }

  function updateProduct(id: number, changes: Partial<Omit<SharedBoothProduct, 'id'>>) {
    setEntryState(prev => updateSharedProduct(prev, id, changes));
  }

  function updateSelection(productId: number, changes: Partial<Pick<CustomerProductSelection, 'quantity' | 'cap'>>) {
    const slotId = focusedCustomer.id;
    setEntryState(prev => updateCustomerSelection(prev, slotId, productId, changes));
  }

  function addProduct() {
    if (products.length >= MAX_SHARED_PRODUCTS) return;
    const nextProductId = nextId.current;
    setEntryState(prev => addSharedProduct(prev, allocateId, MAX_SHARED_PRODUCTS));
    requestAnimationFrame(() => document.getElementById(`${notesId}-product-${nextProductId}`)?.focus());
  }

  function handleRemoveProduct(productId: number) {
    setEntryState(prev => removeSharedProduct(prev, productId, { requireTaskProducts }));
    setOpenCaps(prev => {
      const suffix = `:${productId}`;
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) { if (key.endsWith(suffix)) changed = true; else next.add(key); }
      return changed ? next : prev;
    });
  }

  function setCapOpen(productId: number, open: boolean) {
    const key = `${focusedCustomer.id}:${productId}`;
    setOpenCaps(previous => {
      if (previous.has(key) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(key); else next.delete(key);
      return next;
    });
  }

  function applyCandidate(candidate: CrossDayBoothCandidate) {
    if (candidate.boothName) boothField.setCircleName(candidate.boothName);
    const url = candidate.boothInfoUrl || candidate.boothURL;
    if (url) handleBoothUrlRawChange(url);
    const paths = [...new Set([...existingCatalogImagePaths, ...reusablePaths(candidate)])];
    updateBoothDraft({
      text: candidate.note?.text || boothDraft?.text || boothNote?.text || '',
      existingCatalogImagePaths: paths, products: candidate.existingProducts,
    });
    setBoothNoteExpanded(true);
  }

  function updateBoothDraft(changes: Partial<BoothDraft>) {
    if (!boothNoteKey || boothLocationError) return;
    const base = boothNote?.text ?? '';
    setBoothDrafts(previous => ({ ...previous, [boothNoteKey]: {
      ...(boothDraft ?? { text: base, original: base, catalogImages: [], version: boothNote?.version ?? null }), ...changes,
    } }));
  }

  function reconcileNote(keepText: boolean) {
    if (!boothNoteKey || !boothDraft || boothLocationError) return;
    const latest = boothNote?.text ?? '';
    setBoothDrafts(previous => ({ ...previous, [boothNoteKey]: {
      ...boothDraft, text: keepText ? boothDraft.text : latest, original: latest, version: boothNote?.version ?? null,
    } }));
    setError('');
  }

  function addImages(
    files: File[], current: DraftImage[], update: (images: DraftImage[]) => void,
    existing = 0, precompress?: { profile?: DemandImageProfile; hd?: boolean },
  ) {
    if (!files.length || request.current) return;
    if (existing + current.length + files.length > maxImages) {
      setError(t('teMaxImagesLimit', { max: maxImages }));
      return;
    }
    try { files.forEach(checkDemandImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('teInvalidImageFile')); return; }
    files.forEach(file => { void precompressDemandImage(file, precompress); });
    setError('');
    update([...current, ...files.map(file => ({ id: allocateId(), file }))]);
  }

  function chooseQuickCustomer(name: string) {
    setFocusedCustomerName(name);
    rememberCustomer(name);
    setError('');
  }

  function expandCircleEditor() {
    setCircleExpanded(true);
    requestAnimationFrame(() => document.getElementById(circleId)?.focus());
  }

  function collapseCircleEditor() {
    boothField.clearCircleName();
    setCircleExpanded(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitDraft(false);
  }

  async function submitDraft(keepOpen: boolean, mode: TaskEntryContinueMode = lastContinueMode) {
    if (request.current || busy || unavailable || boothWarning) return;
    if (keepOpen) setLastContinueMode(mode);
    setError('');
    setAiNotice('');
    if (!booth || !boothNoteKey) { setError(t('teSelectBoothRequired')); return; }
    if (nameChangeUnconfirmed) { setError(t('teConfirmCircleRenameRequired')); return; }
    if (currentBoothUrlError) { setUrlExpanded(true); setError(currentBoothUrlError); return; }
    if (!multiCustomer && !customer.trim()) { setError(t('teCustomerNameRequired')); return; }
    if (noteConflict) { setError(t('teBoothUpdatedCheck')); return; }
    if (boothUploadCount + (boothDraft?.catalogImages.length ?? 0) > maxImages) {
      setError(t('teCatalogImagesOverLimit', { max: maxImages }));
      return;
    }
    const savedBoothCode = displayCode(joinedMatch?.code ?? booth.code);
    const savedBoothKey = boothNoteKey;
    const lifetime = new AbortController();
    try {
      const draftNote = boothDraft && changedBooth ? { text: boothDraft.text.trim(), version: boothDraft.version } : undefined;
      const newCatalogImages = boothDraft?.catalogImages.map(image => image.file);
      const sharedBoothFields = {
        boothId: booth.id,
        ...(joinedMatch ? { joinedBoothId: joinedMatch.right.id } : {}),
        ...(boothName !== undefined ? { boothName, expectedBoothName: existingBoothName } : {}),
        ...(boothUrlChanged ? { boothInfoUrl: boothUrlDraft!.value } : {}),
        boothNote: draftNote,
        ...(existingCatalogImagePaths.length ? { existingCatalogImagePaths } : {}),
        ...(syncBoothToEventDays.length ? { syncBoothToEventDays } : {}),
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages, catalogImagesHd: boothDraft?.catalogImagesHd ?? true } : {}),
      };

      let savedCustomer: string;
      let savedPinnedId: string | undefined;
      let bannerText: string;
      let payloadDraft: TaskEntryDraft;

      if (multiCustomer) {
        const built = buildMultiCustomerDraftCustomers(entryState, { requireTaskProducts, priorityMode });
        savedCustomer = focusedCustomer.customerName.trim() || built.customers[0]!.customerName;
        savedPinnedId = activePinnedCustomerId;
        bannerText = t('teSavedMultiSummary', { code: savedBoothCode, customers: built.customers.length, tasks: built.totalTaskCount });
        payloadDraft = {
          ...sharedBoothFields,
          customerName: pickCatalogImpactCustomerName(built.customers, catalog.customers),
          priority: built.highestPriority,
          items: built.summaryItems,
          customers: built.customers,
        };
      } else {
        savedCustomer = customer.trim();
        savedPinnedId = activePinnedCustomerId;
        const items: TaskEntryDraft['items'] = enteredProducts.map((product, index) => {
          const name = product.name.trim();
          if (!name) throw new Error(t('teProductNameRequiredAt', { index: index + 1 }));
          return {
            name, referenceUnitPriceMinor: taskEntryAmount(product.price, t('teProductRefPriceField', { index: index + 1 }), 0),
            quantity: taskEntryAmount(product.quantity, t('teProductQtyField', { index: index + 1 }), 1, 1_000_000)!,
            maxUnitPriceMinor: taskEntryAmount(product.cap, t('teProductMaxPriceField', { index: index + 1 }), 0),
            productImagesHd: product.productImagesHd, productImages: product.productImages.map(image => image.file),
          };
        });
        if (productless) {
          items.push({ name: '', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: [] });
        }
        bannerText = t('teSavedSingleSummary', {
          code: savedBoothCode,
          customer: savedCustomer,
          detail: productless ? t('commonPureBoothTask') : t('teSavedItemsCount', { count: items.length }),
        });
        payloadDraft = {
          ...sharedBoothFields,
          ...(savedPinnedId ? { customerId: savedPinnedId } : {}),
          customerName: savedCustomer,
          priority,
          ...(orderNote.trim() || orderPictures.length
            ? { orderNote: { text: orderNote.trim(), hd: orderNoteImagesHd, images: orderPictures.map(image => image.file) } }
            : {}),
          items,
        };
      }

      request.current = lifetime;
      setSubmittingTarget(keepOpen ? mode : 'close');
      setBusy(true);
      await onSave(payloadDraft, lifetime.signal);
      if (lifetime.signal.aborted) return;

      if (!savedPinnedId || catalog.customers.some(name => customerNameKey(name) === customerNameKey(savedCustomer))) {
        rememberCustomer(savedCustomer);
      }
      if (!keepOpen) { onDirtyChangeRef.current?.(false); onClose(); return; }

      const nextCount = sessionAddedCount + 1;
      setSessionAddedCount(nextCount);
      bannerSeq.current += 1;
      setSavedBanner({ id: bannerSeq.current, text: bannerText, count: nextCount });

      const nextCustomerName = mode === 'same_customer' ? savedCustomer : '';
      const nextPinnedId = mode === 'same_customer' ? savedPinnedId : undefined;
      const resetState = createInitialEntryState({
        customerName: nextCustomerName, customerId: nextPinnedId, priority: 'normal', allocateId,
      });
      setEntryState(resetState);
      setBaselineCustomer(nextCustomerName);
      setPinnedCustomers(nextPinnedId ? { [resetState.focusedCustomerId]: { id: nextPinnedId, name: nextCustomerName } } : {});
      setOpenCaps(new Set());
      setCircleExpanded(false);
      setUrlExpanded(false);
      setBoothNoteExpanded(false);
      setPendingAiCircleName(null);
      setAiNotice('');
      setBoothDrafts(previous => {
        if (!Object.hasOwn(previous, savedBoothKey)) return previous;
        const next = { ...previous }; delete next[savedBoothKey]; return next;
      });
      setBoothUrlDrafts(previous => {
        if (!Object.hasOwn(previous, savedBoothKey)) return previous;
        const next = { ...previous }; delete next[savedBoothKey]; return next;
      });
      if (mode === 'same_customer') {
        boothField.reset('');
      } else {
        boothField.confirm('');
        boothField.clearCircleName();
      }
      const focusTarget = resolvePostContinueFocus(mode);
      requestAnimationFrame(() => (focusTarget === 'booth' ? boothInputRef : customerInputRef).current?.focus());
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : t('teSaveTaskError'));
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) { setBusy(false); setSubmittingTarget(null); }
    }
  }

  function handleFormKeyDown(event: ReactKeyboardEvent<HTMLFormElement>) {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    const targetType = target instanceof HTMLInputElement ? target.type : undefined;
    const action = classifyTaskEntryKeyDown({
      key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
      isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode, defaultPrevented: event.defaultPrevented,
      targetTag: target.tagName, targetType, hasOpenPopup: hasOpenTaskEntryPopup(event.currentTarget), inMobileSheet: mobileSheet.inSheet,
    });
    switch (action) {
      case 'submit_close': event.preventDefault(); void submitDraft(false); return;
      case 'submit_continue': event.preventDefault(); void submitDraft(true, lastContinueMode); return;
      case 'close': event.preventDefault(); if (!busy) onClose(); return;
      case 'prevent_enter_submit': event.preventDefault(); return;
      default:
        if (event.key === 'Enter' && target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.keyCode !== 229
          && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
          && !['submit', 'button', 'checkbox', 'radio', 'file'].includes(targetType ?? '')) {
          event.preventDefault();
        }
    }
  }

  const fieldsDisabled = busy || !catalog.canAdd;
  const orderNoteImagesDisabled = fieldsDisabled;
  const addOrderPictures = (files: File[]) => {
    const slotId = focusedCustomer.id;
    addImages(files, orderPictures, nextPics => setEntryState(prev => updateCustomerSlot(prev, slotId, { orderPictures: nextPics })),
      0, { profile: 'default', hd: orderNoteImagesHd });
  };
  const addCatalogImages = (files: File[]) => addImages(files, boothDraft?.catalogImages ?? [],
    images => updateBoothDraft({ catalogImages: images }), boothUploadCount,
    catalogDemandImageOptions(boothDraft?.catalogImagesHd ?? true));
  const circleDisabled = busy || !catalog.canAdd || !booth || Boolean(boothLocationError) || locked;
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameChangeUnconfirmed || Boolean(currentBoothUrlError) || !hall?.booths.length;
  const circleUntouched = !nameChangeUnconfirmed && !boothName && !boothNameError;
  const productSummary = summarizeTaskEntryProducts(enteredProducts);
  const showProductSummary = !multiCustomer && (enteredProducts.length > 1 || productSummary.totalOverflow || productSummary.knownTotalMinor !== null);
  const boothNoteText = boothDraft?.text ?? boothNote?.text ?? '';
  const pendingCatalogImages = boothDraft?.catalogImages ?? [];
  const orderNoteEvents = imageInputEvents(addOrderPictures, orderNoteImagesDisabled, { onDragStateChange: setOrderNoteDrag });

  const tweetQuickTrigger = aiScope && quickTriggerUrl ? (
    <TweetUrlQuickTrigger
      tweetUrl={quickTriggerUrl} disabled={busy || !catalog.canAdd || locked} scene={mobileSheet.scene} compact
      onTrigger={(canonicalUrl: string) => { setAiInitialUrl(canonicalUrl); setAiAutoOpenKey(previous => previous + 1); }}
      onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
    />
  ) : null;

  const aiTrigger = aiScope && catalog.canAdd && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={busy || !catalog.canAdd}
      scene={mobileSheet.scene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  const submitLabel = busy && submittingTarget === 'close' ? t('teAddingTasks')
    : multiCustomer ? t('teAddMultiCustomerBtn', { count: entryState.customers.length }) : t('tmAddTask');

  return <div className="task-entry-shell">
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    <TaskEntryHeader
      days={catalog.days} day={day} lockedDays={lockedDays} inSheet={mobileSheet.inSheet}
      busy={busy} canAdd={catalog.canAdd} aiTrigger={aiTrigger} onSelectDay={selectDay} onClose={onClose}
    />
    {aiScope && catalog.canAdd && (
      <TweetAiAutofillPanel
        aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
        client={scope?.client ?? null} scope={aiScope} initialTweetUrl={aiInitialUrl} autoOpenKey={aiAutoOpenKey}
        expanded={aiExpanded} onExpandedChange={setAiExpanded} hideCollapsedBar onDraftStateChange={setAiHasDraft}
        boothContext={aiBoothContext} allowCatalogImageUpload={catalog.canAdd}
        confirmInModal={!mobileSheet.inSheet} confirmLabel={!mobileSheet.inSheet ? t('tmAiConfirmFill') : undefined}
        scene={mobileSheet.scene} compact disabled={busy || !catalog.canAdd}
        onApply={async payload => {
          await applyAiPayload(payload);
          if (mountedRef.current) onAiApplied?.();
        }}
      />
    )}
    {aiNotice && <p className="task-entry-hint" role="status">{aiNotice}</p>}
    <form ref={form} className="task-entry" noValidate onSubmit={submit} onKeyDown={handleFormKeyDown}>
      {/* Use <div> instead of <fieldset> so Chromium's LayoutNGFieldset never collapses nested inline-size containers on DOM updates. */}
      <div className="task-entry-fields" aria-disabled={fieldsDisabled || undefined}>
        {locked && <p className="task-entry-hint" role="status">{t('teDaySettledHint')}</p>}
        {singleHall
          ? <div className="task-entry-single-hall-bar" title={t('teSingleHallAria', { label: singleHallLabel })}>
            <span className="task-entry-single-hall-bar__label">{t('teHallLabel')}</span>
            <span className="task-entry-single-hall-bar__value">{singleHallLabel}</span>
          </div>
          : <label className="task-entry-hall-field">{t('teHallLabel')}<select ref={hallSelectRef} value={hallId} onChange={event => changeHall(event.currentTarget.value)} disabled={fieldsDisabled || !halls.length || locked}>
            <option value="">{halls.length ? t('teSelectHall') : t('teNoAppliedMap')}</option>
            {halls.map(current => <option key={current.id} value={current.id}>{current.venueName ? `${current.venueName} · ${current.name}` : current.name}</option>)}
          </select></label>}
        <BoothCircleLinkField
          boothValid={boothValid}
          boothSlot={<TaskBoothInput field={boothField} inputRef={boothInputRef} disabled={fieldsDisabled || !hall || locked}
            placeholder={hall?.boothsLoaded === false ? t('teLoadingDayBooths') : undefined} hideCircleNamePreview hideNameConfirm
            onChange={() => { setPendingAiCircleName(null); setError(''); }} />}
          circleId={circleId} circleNameValue={boothField.circleNameValue} existingBoothName={existingBoothName ?? null}
          boothName={boothName} nameChangeUnconfirmed={nameChangeUnconfirmed} boothNameError={boothNameError}
          circleDisabled={circleDisabled} urlDisabled={circleDisabled || !supportsBoothInfoUrl}
          supportsBoothInfoUrl={supportsBoothInfoUrl} urlValue={currentBoothInfoUrl} urlRawInput={currentBoothUrlRaw}
          urlError={currentBoothUrlError} urlExpanded={urlExpanded} onUrlExpandedChange={setUrlExpanded}
          onUrlRawChange={handleBoothUrlRawChange} onUrlClear={handleBoothUrlClear} onPasteUrlExtracted={handlePasteUrlExtracted}
          urlPulseKey={urlPulseKey} urlAnnouncement={urlAnnouncement} circleExpanded={circleExpanded}
          onCircleExpandedChange={open => { if (open) expandCircleEditor(); else setCircleExpanded(false); }}
          allowCompact circleUntouched={circleUntouched}
          onCircleNameChange={next => { setPendingAiCircleName(null); boothField.setCircleName(next); setError(''); }}
          onCircleNameCollapse={collapseCircleEditor}
          onConfirmNameChange={() => { boothField.confirmName(); setError(''); }}
          afterUrlSlot={tweetQuickTrigger} scene={mobileSheet.scene}
        />
        {boothValid && !unavailable && <CrossDayBoothSyncControls {...crossDay} disabled={busy}
          selected={syncBoothToEventDays} onChange={days => updateBoothDraft({ syncBoothToEventDays: days })}
          onUse={applyCandidate} />}
        <BoothSharedNoteDrawer
          scope={scope?.client ? { client: scope.client, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId } : null}
          boothValid={boothValid} unselectedHint={t('tePickBoothForNoteHint')} editable={boothValid && !unavailable}
          canRemoveExisting={key => existingCatalogImagePaths.includes(key)}
          onRemoveExistingImage={key => updateBoothDraft({ existingCatalogImagePaths: existingCatalogImagePaths.filter(path => path !== key) })}
          disabled={busy || !catalog.canAdd || locked} noteId={notesId} noteText={boothNoteText}
          onNoteTextChange={text => updateBoothDraft({ text })}
          existingImages={[...catalogImages, ...existingCatalogImagePaths.map(path => ({ path, url: '', alt: t('teReferencedCatalogImage') }))]}
          pendingImages={pendingCatalogImages} onAddImages={addCatalogImages}
          onRemovePendingImage={id => updateBoothDraft({ catalogImages: boothDraft?.catalogImages.filter(image => image.id !== id) ?? [] })}
          catalogImagesHd={boothDraft?.catalogImagesHd ?? true}
          onCatalogImagesHdChange={catalogImagesHd => {
            const precompress = catalogDemandImageOptions(catalogImagesHd);
            for (const image of pendingCatalogImages) void precompressDemandImage(image.file, precompress);
            updateBoothDraft({ catalogImagesHd });
          }}
          expanded={boothNoteExpanded} onExpandedChange={setBoothNoteExpanded} lockExpanded={noteConflict}
          conflictSlot={noteConflict ? <div className="task-entry-note-conflict" role="status">
            <strong>{t('teBoothUpdatedTitle')}</strong>
            <p>{boothNote?.text || t('teSharedNoteEmpty')}</p>
            <div>
              <button type="button" className="secondary" onClick={() => reconcileNote(true)}>{t('teKeepMyNote')}</button>
              <button type="button" className="secondary" onClick={() => reconcileNote(false)}>{t('teAdoptLatestNote')}</button>
            </div>
          </div> : null}
          scene={mobileSheet.scene}
        />
        {multiCustomer && (
          <MultiCustomerFocusBar
            summaries={customerSummaries}
            focusedCustomerId={focusedCustomer.id}
            disabled={fieldsDisabled || locked}
            canAddMore={entryState.customers.length < MAX_MULTI_CUSTOMERS}
            inSheet={mobileSheet.inSheet}
            onSelectCustomer={id => setEntryState(prev => setFocusedCustomer(prev, id))}
            onAddCustomer={handleAddCustomer}
            onRemoveCustomer={handleRemoveCustomer}
          />
        )}
        <div className={multiCustomer ? 'task-entry-customer' : 'task-entry-customer task-entry-demand-start'}>
          <div className="task-demand-pair-scope">
            <div className="task-demand-pair" data-priority-mode={priorityMode}>
              <TaskEntryCombobox
                label={t('teCustomerLabel')}
                labelEnd={!multiCustomer ? (
                  <button
                    type="button"
                    className="task-entry-customer-add-btn"
                    aria-label={t('teAddCustomerBtn')}
                    title={t('teAddMultiCustomerTitle')}
                    disabled={fieldsDisabled || locked || entryState.customers.length >= MAX_MULTI_CUSTOMERS}
                    onClick={handleAddCustomer}
                  >
                    <Plus size={12} aria-hidden="true" />
                    <span>{t('teAddCustomerBtn')}</span>
                  </button>
                ) : undefined}
                value={customer}
                maxLength={activePinnedCustomerId ? 218 : 200}
                placeholder={t('teCustomerInputPlaceholder')}
                disabled={fieldsDisabled || locked}
                inputRef={customerInputRef}
                suggestions={customerSuggestionOptions}
                emptyText={t('teCustomerInputHint')}
                newValueHint={customer.trim() && !activePinnedCustomerId && !rankedCustomers.some(name => customerNameKey(name) === customerNameKey(customer)) ? t('teCustomerNewOnSave', { name: customer.trim() }) : undefined}
                onChange={setFocusedCustomerName}
                onChoose={option => { setFocusedCustomerName(option.label); rememberCustomer(option.label); }}
              />
              {quickCustomers.length > 0 && !customerSearching && <div className="task-entry-customer-chips task-demand-pair__full" role="group" aria-label={t('teCommonCustomersAria')}>
                {quickCustomers.map(name => {
                  const selected = customerNameKey(name) === customerKey;
                  const isTeamPreset = teamCustomerKeys.has(customerNameKey(name));
                  const chipTitle = teamCustomerKeys.size > 0
                    ? t('teCustomerOptionAria', { name, source: isTeamPreset ? t('teCustomerSourceTeam') : t('teCustomerSourceEvent') })
                    : name;
                  return <button key={name} type="button" className="task-entry-customer-chip" data-selected={selected ? '' : undefined}
                    data-source={isTeamPreset ? 'team' : undefined}
                    aria-pressed={selected} disabled={fieldsDisabled || locked} title={chipTitle} onClick={() => chooseQuickCustomer(name)}>
                    {selected && <Check size={12} aria-hidden="true" />}
                    <span>{name}</span>
                  </button>;
                })}
              </div>}
              <TaskPriorityPicker
                mode={priorityMode}
                value={priority}
                disabled={fieldsDisabled || locked}
                onChange={nextPriority => setEntryState(prev => updateCustomerSlot(prev, focusedCustomer.id, { priority: nextPriority }))}
              />
            </div>
          </div>
        </div>
        <div className="task-entry-products">
          {productless && <p className="field-notice">{t('tePureBoothHint')}</p>}
          {focusedCustomerProductless && <p className="field-notice">{t('teUncheckedPureBoothHint')}</p>}
          {products.map((product, index) => {
            const sel = focusedCustomer.selections[product.id];
            const checked = !multiCustomer || Boolean(sel?.checked);
            const quantity = sel?.quantity ?? '1';
            const cap = sel?.cap ?? '';
            const capKey = `${focusedCustomer.id}:${product.id}`;
            const capOpen = openCaps.has(capKey) || cap.trim() !== '';
            const productImagesDisabled = busy || !catalog.canAdd;
            const addProductImages = (files: File[]) => addImages(files, product.productImages,
              productImages => updateProduct(product.id, { productImages }), 0, { profile: 'default', hd: Boolean(product.productImagesHd) });
            const productImageEvents = imageInputEvents(addProductImages, productImagesDisabled, {
              onDragStateChange: active => setProductDragId(previous => active ? product.id : previous === product.id ? null : previous),
            });
            return (
              <MultiCustomerProductCard
                key={product.id}
                product={product}
                index={index}
                totalCount={products.length}
                notesId={notesId}
                multiCustomer={multiCustomer}
                checked={checked}
                quantity={quantity}
                cap={cap}
                selectedCustomerCount={getProductSelectedCustomerCount(entryState, product.id)}
                requireDeleteConfirm={requiresSharedProductDeleteConfirm(entryState, product.id)}
                canRemove={!requireTaskProducts || products.length > 1}
                capOpen={capOpen}
                fieldsDisabled={fieldsDisabled}
                productImagesDisabled={productImagesDisabled}
                dragOver={productDragId === product.id}
                boothExistingProducts={boothExistingProducts}
                quickPresets={quickPresets.presets}
                canManagePresets={quickPresets.canManage}
                scene={mobileSheet.scene}
                inSheet={mobileSheet.inSheet}
                onToggleChecked={nextChecked => setEntryState(prev => toggleCustomerProductSelection(prev, focusedCustomer.id, product.id, nextChecked))}
                onUpdateProduct={changes => updateProduct(product.id, changes)}
                onUpdateSelection={changes => updateSelection(product.id, changes)}
                onToggleCapOpen={open => setCapOpen(product.id, open)}
                onRemoveProduct={() => handleRemoveProduct(product.id)}
                onAddProductImages={addProductImages}
                onRemoveProductImage={imageId => updateProduct(product.id, { productImages: product.productImages.filter(image => image.id !== imageId) })}
                onToggleProductImagesHd={productImagesHd => {
                  for (const image of product.productImages) void precompressDemandImage(image.file, { profile: 'default', hd: productImagesHd });
                  updateProduct(product.id, { productImagesHd });
                }}
                onOpenManagePresets={quickPresets.canManage ? () => setPresetDialogOpen(true) : undefined}
                productImageEvents={productImageEvents}
              />
            );
          })}
          <div className="task-entry-products-footer">
            <button type="button" className="task-entry-add-product" disabled={fieldsDisabled || products.length >= MAX_SHARED_PRODUCTS} onClick={addProduct}>
              <Plus size={15} aria-hidden="true" />
              <span>{t('teAddAnotherProduct')}</span>
            </button>
            {showProductSummary && <p className="task-entry-products-summary">
              {t('teSummaryCountPrefix', { count: productSummary.itemCount })} {productSummary.totalOverflow
                ? t('teRefTotalOverflow')
                : <>{t('teRefTotalLabel')} <span className="ui-mono">{productSummary.knownTotalMinor === null ? '—' : formatYen(productSummary.knownTotalMinor)}</span></>}
              {productSummary.unknownPriceCount > 0 && <span className="task-entry-products-summary-pending">
                {t('teRefTotalUnknownSuffix', { count: productSummary.unknownPriceCount })}
              </span>}
            </p>}
          </div>
        </div>
        <div className="task-entry-note" {...orderNoteEvents}>
          <label htmlFor={orderNotesId}>
            {multiCustomer && focusedCustomerSummary ? t('teCustomerOrderNoteFor', { name: focusedCustomerSummary.displayName }) : t('teCustomerOrderNote')}
          </label>
          <div className="task-entry-note-input" data-drag-over={orderNoteDrag ? '' : undefined}>
            <textarea id={orderNotesId} rows={2} maxLength={2000} value={orderNote} disabled={fieldsDisabled}
              placeholder={t('teOrderNotePlaceholder')}
              onChange={event => {
                const nextOrderNote = event.currentTarget.value;
                setEntryState(prev => updateCustomerSlot(prev, focusedCustomer.id, { orderNote: nextOrderNote }));
              }} />
            <ImagePicker label={t('teUploadOrderNoteImage')} disabled={fieldsDisabled} onFiles={addOrderPictures} />
          </div>
          <DraftImages images={orderPictures} label={t('tePendingOrderNoteImagesAria')} disabled={fieldsDisabled}
            onRemove={id => setEntryState(prev => updateCustomerSlot(prev, focusedCustomer.id, { orderPictures: prev.customers.find(c => c.id === focusedCustomer.id)?.orderPictures.filter(image => image.id !== id) ?? [] }))}>
            <ImageHdToggle scene={mobileSheet.scene} pressed={orderNoteImagesHd} onPressedChange={nextHd => {
              for (const image of orderPictures) void precompressDemandImage(image.file, { profile: 'default', hd: nextHd });
              setEntryState(prev => updateCustomerSlot(prev, focusedCustomer.id, { orderNoteImagesHd: nextHd }));
            }} disabled={fieldsDisabled} />
          </DraftImages>
        </div>
        {multiCustomer && boothSummary && (
          <MultiCustomerBoothSummary
            boothCode={displayCode(joinedMatch?.code ?? booth?.code)}
            boothName={boothName ?? existingBoothName}
            priorityMode={priorityMode}
            summary={boothSummary}
            focusedCustomerId={focusedCustomer.id}
            onFocusCustomer={id => setEntryState(prev => setFocusedCustomer(prev, id))}
          />
        )}
      </div>
      {error && <p className="task-management-inline-error" role="alert">{error}</p>}
      <div className="task-entry-actions" data-layout={mobileSheet.inSheet ? 'sheet' : 'desktop'}>
        <div className="task-entry-saved-banner" role="status" aria-live="polite" data-visible={savedBanner ? '' : undefined}>
          {savedBanner && <>
            <Check size={14} aria-hidden="true" />
            <span className="task-entry-saved-banner__text">{t('teAddedPrefix')}{savedBanner.text}</span>
            <span className="task-entry-saved-banner__badge">{t('teSessionBatchCount', { count: savedBanner.count })}</span>
          </>}
        </div>
        <div className="task-entry-actions-continue">
          {continueButtons.map(({ mode, labelKey, hintKey }) => {
            const label = t(labelKey);
            const hint = t(hintKey);
            const preferred = lastContinueMode === mode;
            const submitting = busy && submittingTarget === mode;
            return <button key={mode} type="button" className="task-entry-continue-btn"
              disabled={saveDisabled} data-preferred={preferred ? '' : undefined} data-busy={submitting ? '' : undefined}
              aria-busy={submitting || undefined}
              title={!mobileSheet.inSheet && preferred ? `${hint}（${continueShortcut}）` : hint}
              onClick={() => void submitDraft(true, mode)}>
              {label}
            </button>;
          })}
        </div>
        <div className="task-entry-actions-primary">
          <Button type="submit" variant="primary" size="sm" scene={mobileSheet.scene} value="close"
            loading={busy && submittingTarget === 'close'} disabled={saveDisabled}
            title={mobileSheet.inSheet ? undefined : `${submitLabel}（${submitShortcut}）`}>
            {submitLabel}
            {!mobileSheet.inSheet && <kbd className="task-entry-kbd" aria-hidden="true">{submitShortcut}</kbd>}
          </Button>
        </div>
      </div>
    </form>
    {quickPresets.canManage && (
      <ProductQuickPresetDialog
        open={presetDialogOpen} onOpenChange={setPresetDialogOpen}
        presets={quickPresets.presets} revision={quickPresets.revision}
        onSave={(drafts, opId) => quickPresets.save(drafts, opId)} onReload={quickPresets.reload}
        scene={mobileSheet.scene}
      />
    )}
  </div>;
}
