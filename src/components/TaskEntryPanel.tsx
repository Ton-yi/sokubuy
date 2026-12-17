import type { SupabaseClient } from '@supabase/supabase-js';
import { allowedPrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { catalogDemandImageOptions, checkDemandImageInput, precompressDemandImage, type DemandImageProfile } from '../lib/field-task-location.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { Check, ImagePlus, Plus, X } from 'lucide-react';
import { normalizeBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { BOOTH_URL_INVALID_MESSAGE, evaluateBoothUrlDraft } from '../lib/task-booth-shared.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { catalogLookupIndex } from '../lib/task-entry-booth.ts';
import type { CrossDayBoothCandidate, TaskEntryBooth, TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
import { CrossDayBoothSyncControls, reusablePaths, useCrossDayBooths } from './CrossDayBoothSyncControls.tsx';
import { customerNameKey, readLastSelectedCustomerName, sortCustomerCandidates, writeLastSelectedCustomerName, type CustomerSelectionScope } from '../lib/customer-selection-memory.ts';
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
  buildTaskEntryProductsFromAi,
  detectPublicAutofillUrlFromInput,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  resolveBoothNameApplyAction,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
} from '../lib/tweet-ai-entry-adapters.ts';
import { Button } from '../ui/index.ts';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import ProductQuickPresetBar from './ProductQuickPresetBar.tsx';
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
  /** 外层列表当前筛选的客户；优先于本机记忆的上次客户，作为新任务的默认客户。 */
  initialCustomer?: string;
  /** 外层筛选客户对应的唯一 customerId（存在同名尾码时保持归属到原客户）。 */
  initialCustomerId?: string;
  /** 打开入口：通用「添加任务」或从某个摊位追加；未传时按是否带 initialBoothId 推断。 */
  entrySource?: TaskEntrySource;
  initialAiPrefill?: TweetAiApplyPayload | null;
  lockedDays?: readonly (string | null)[];
  /** @deprecated 品书图已由 BoothSharedNoteDrawer 内部签发缩略图与灯箱；保留签名仅为兼容既有调用方，不再使用。 */
  renderCatalogImages?: (images: readonly FieldDemandImage[]) => ReactNode;
  onSave: (draft: TaskEntryDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** 表单内当前选定的位置（活动日、展厅、摊位、合摊号）变化时回报，供外层判断快捷新增是否为同一目标。 */
  onTargetChange?: (target: TaskEntryTarget) => void;
  /** 供外层注入当前摊位的实时内存任务商品，用于刚保存但目录尚未重载时立即出现在下拉候选中。 */
  getExtraBoothProducts?: (target: { boothId: string; joinedBoothId?: string; partnerBoothId?: string }) => readonly BoothExistingProductSource[];
  /** 当桌面版通过内嵌 AI 确认弹窗填入表单后回调，供外层清空顶部快捷栏。 */
  onAiApplied?: () => void;
  /** 多日活动切换举办日时，按需懒加载当天展厅摊位字典。 */
  onEnsureDayLoaded?: (day: string | null) => void;
};

export type TaskEntryTarget = { day: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string };

type DraftImage = { id: number; file: File };
type Product = { id: number; name: string; price: string; quantity: string; cap: string; productImages: DraftImage[]; productImagesHd?: boolean };
type BoothDraft = {
  text: string; original: string; catalogImages: DraftImage[]; catalogImagesHd?: boolean; version: string | null;
  existingCatalogImagePaths?: string[]; syncBoothToEventDays?: string[]; products?: BoothExistingProductSource[];
};
type BoothUrlDraft = { value: string | null; original: string | null; raw: string; invalid: boolean };
type SavedBanner = { id: number; text: string; count: number };

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const maxImages = 10;
const maxProducts = 50;
const savedBannerMs = 4000;
const blankProduct = (id: number): Product => ({ id, name: '', price: '', quantity: '1', cap: '', productImages: [] });
type SubmitTarget = 'close' | TaskEntryContinueMode;
const continueButtons: readonly { mode: TaskEntryContinueMode; label: string; hint: string }[] = [
  { mode: 'same_booth', label: '同摊继续', hint: '添加后保留摊位，换下一位客户' },
  { mode: 'same_customer', label: '同客继续', hint: '添加后保留客户，换下一个摊位' },
];

function shortDayDate(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${match[1]}/${match[2]}` : date;
}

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

function ImagePicker({ label, disabled, onFiles }: { label: string; disabled?: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-icon" aria-label={label} title={label} disabled={disabled} onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={imageTypes.join(',')} multiple hidden disabled={disabled} onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
  </>;
}

/** 商品名框内嵌的上传按钮：按下时不抢走输入框焦点，选图后可继续输入。 */
function InlineImageUpload({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-inline-upload" aria-label={label} title={label}
      onMouseDown={event => event.preventDefault()} onPointerDown={event => event.preventDefault()}
      onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={imageTypes.join(',')} multiple hidden onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
  </>;
}

function DraftImagePreview({ image, disabled, onRemove, onOpen }: { image: DraftImage; disabled?: boolean; onRemove: () => void; onOpen: (opener: HTMLElement) => void }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(image.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  const name = image.file.name || '粘贴的图片';
  return <li title={name}>
    <button type="button" className="task-entry-image-thumb" aria-label={`查看图片 ${name}`} onClick={event => onOpen(event.currentTarget)}>
      {url && !failed ? <img src={url} alt="" onError={() => setFailed(true)} /> : <span>{name}</span>}
    </button>
    <button type="button" className="task-entry-icon task-entry-image-remove" aria-label={`移除图片 ${name}`} disabled={disabled} onClick={onRemove}>
      <X size={12} aria-hidden="true" />
    </button>
  </li>;
}

function DraftImageViewer({ images, label, initialId, restoreTo, onClose }: {
  images: readonly DraftImage[];
  label: string;
  initialId: number;
  restoreTo: HTMLElement | null;
  onClose: () => void;
}) {
  const [entries, setEntries] = useState<ImageViewerEntry[]>([]);
  useEffect(() => {
    const urls = images.map(image => URL.createObjectURL(image.file));
    setEntries(images.map((image, index) => ({
      id: String(image.id),
      label,
      alt: image.file.name || '粘贴的图片',
      url: urls[index],
    })));
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [images, label]);
  useEffect(() => { if (!images.length) onClose(); }, [images.length, onClose]);
  if (!entries.length) return null;
  return <FieldImageViewer entries={entries} initialImageId={String(initialId)} restoreTo={restoreTo} onClose={onClose} />;
}

function DraftImages({ images, label, disabled, onRemove, children }: { images: DraftImage[]; label: string; disabled?: boolean; children?: ReactNode; onRemove: (id: number) => void }) {
  const [viewer, setViewer] = useState<{ id: number; opener: HTMLElement } | null>(null);
  if (!images.length) return null;
  return <>
    <ul className="task-entry-images">
      {images.map(image => <DraftImagePreview key={image.id} image={image} disabled={disabled} onRemove={() => onRemove(image.id)}
        onOpen={opener => setViewer({ id: image.id, opener })} />)}
      {children && <li className="task-entry-images__toggle">{children}</li>}
    </ul>
    {viewer && <DraftImageViewer images={images} label={label} initialId={viewer.id} restoreTo={viewer.opener}
      onClose={() => setViewer(null)} />}
  </>;
}

export default function TaskEntryPanel({ priorityMode = 'three_tier', aiBoothNoteEnabled = false, requireTaskProducts = true, catalog, scope, customerTaskCounts, initialDay, initialHallId, initialBoothId, initialJoinedBoothCode,
  initialCustomer, initialCustomerId, entrySource, initialAiPrefill, lockedDays,
  onSave, onClose, onDirtyChange, onTargetChange, getExtraBoothProducts, onAiApplied, onEnsureDayLoaded }: Props) {
  const initialLocation = initialBoothId ? catalogLookupIndex(catalog).byId.get(initialBoothId) : undefined;
  const firstHall = initialLocation?.hall ?? catalog.halls.find(hall => hall.id === initialHallId
    && (initialDay === undefined || hall.day === initialDay));
  const firstOpenDay = catalog.days.findIndex(date => !lockedDays?.includes(date));
  const [day, setDay] = useState(initialDay !== undefined && catalog.days.includes(initialDay) ? initialDay
    : firstHall ? firstHall.day : catalog.days[Math.max(0, firstOpenDay)] ?? null);
  useEffect(() => {
    onEnsureDayLoaded?.(day);
  }, [catalog, day, onEnsureDayLoaded]);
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
  useEffect(() => {
    if (crossDay.point) setPoint({ catalog, booth: crossDay.point.booth });
  }, [crossDay.point]);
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
  const [orderNote, setOrderNote] = useState('');
  const [orderNoteImagesHd, setOrderNoteImagesHd] = useState(false);
  const [orderPictures, setOrderPictures] = useState<DraftImage[]>([]);
  const [lastSelectedCustomer, setLastSelectedCustomer] = useState(() => scope ? readLastSelectedCustomerName(scope) : '');
  function rememberCustomer(name: string) {
    if (scope) writeLastSelectedCustomerName(scope, name);
    setLastSelectedCustomer(name.trim());
  }
  // 开窗时一次性决定默认客户，并同时作为未保存比较基准，避免未编辑直接关闭时误触保护提示。
  const [initialResolvedCustomer] = useState(() => resolveInitialEntryCustomer({
    filterCustomer: initialCustomer,
    lastSelectedCustomer,
    rankedCustomers: sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), lastSelectedCustomer),
  }));
  // 快选胶囊的排序锚点只在开窗时取一次，点选后胶囊不在手指下跳位。
  const [chipAnchorCustomer] = useState(lastSelectedCustomer);
  const [customer, setCustomer] = useState(initialResolvedCustomer);
  const [baselineCustomer, setBaselineCustomer] = useState(initialResolvedCustomer);
  const [pinnedCustomer, setPinnedCustomer] = useState<{ id: string; name: string } | null>(() => (
    initialCustomerId && initialCustomer?.trim() ? { id: initialCustomerId, name: initialResolvedCustomer } : null
  ));
  const [products, setProducts] = useState<Product[]>([blankProduct(0)]);
  const enteredProducts = requireTaskProducts ? products : products.filter(product =>
    product.name.trim() || product.price.trim() || product.cap.trim() || product.productImages.length
    || (product.quantity.trim() && product.quantity.trim() !== '1'));
  const productless = !requireTaskProducts && enteredProducts.length === 0;
  const [openCaps, setOpenCaps] = useState<ReadonlySet<number>>(() => new Set());
  const [selectedPriority, setPriority] = useState<TaskEntryDraft['priority']>('normal');
  const options = allowedPrioritiesForEventMode(priorityMode);
  const priority = options.includes(selectedPriority) ? selectedPriority : 'normal';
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
  const nextId = useRef(1);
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
    days: catalog.days,
    halls: catalog.halls.map(item => ({
      id: item.id,
      day: item.day,
      name: item.name,
      venueName: item.venueName,
      canAdd: item.canAdd,
    })),
    resolveBoothState: (query: { eventDay: string | null; hallId: string | null; boothCode: string | null }) =>
      resolveCatalogBoothStateForAi(catalog.halls, query),
  }), [catalog, scope, lockedDays, onEnsureDayLoaded]);
  const normalizedCustomer = customer.normalize('NFKC').trim().toLowerCase();
  const rankedCustomers = useMemo(() => sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), lastSelectedCustomer),
    [catalog.customers, customerTaskCounts, lastSelectedCustomer]);
  const customers = rankedCustomers.filter(name => name.normalize('NFKC').toLowerCase().includes(normalizedCustomer));
  const quickCustomers = useMemo(() => selectQuickCustomerChips({
    rankedCustomers: sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), chipAnchorCustomer),
    max: 5,
  }), [catalog.customers, customerTaskCounts, chipAnchorCustomer]);
  const customerKey = customerNameKey(customer);
  const activePinnedCustomerId = pinnedCustomer && customer.trim() === pinnedCustomer.name ? pinnedCustomer.id : undefined;
  // 正在输入且尚未与任何已有客户完全一致时，交给下拉清单；空白或已选定客户时稳定显示快选胶囊。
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
  const currentBoothUrlError = boothUrlDraft?.invalid ? BOOTH_URL_INVALID_MESSAGE : null;
  const boothUrlChanged = Boolean(supportsBoothInfoUrl && boothUrlDraft && !boothUrlDraft.invalid && boothUrlDraft.value !== boothUrlDraft.original);
  const locked = lockedDays?.includes(day) ?? false;
  const unavailable = !catalog.canAdd || locked || hall?.canAdd === false || !catalog.days.length;
  const detectedQuickSourceUrl = useMemo(() => (
    detectPublicAutofillUrlFromInput(currentBoothInfoUrl)?.canonicalUrl
    ?? detectPublicAutofillUrlFromInput(boothField.circleNameValue)?.canonicalUrl
    ?? null
  ), [currentBoothInfoUrl, boothField.circleNameValue]);
  const quickTriggerUrl = detectedQuickSourceUrl && detectedQuickSourceUrl !== dismissedTriggerUrl
    ? detectedQuickSourceUrl
    : null;
  const hasDraft = Object.values(boothDrafts).some(d => d.existingCatalogImagePaths?.length || d.syncBoothToEventDays?.length)
    || Boolean(boothNameError) || Boolean(currentBoothUrlError) || isTaskEntryDraftDirty({
    customer,
    baselineCustomer,
    products,
    priority,
    orderNote,
    orderPictures,
    boothName,
    existingBoothName,
    boothDrafts,
    boothUrlDrafts,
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
  useEffect(() => () => {
    request.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    onDirtyChangeRef.current?.(false);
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
        hasHall: Boolean(hall),
        hallCount: halls.length,
        hasBooth: boothValid,
        hasCustomer: Boolean(customer.trim()),
      });
      const element: HTMLElement | null | undefined = target === 'hall' ? hallSelectRef.current
        : target === 'booth' ? boothInputRef.current
        : target === 'customer' ? customerInputRef.current
        : formElement.querySelector<HTMLInputElement>('[data-product-name]');
      if (element && !(element as HTMLInputElement).disabled) element.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  function applyAiPayload(payload: TweetAiApplyPayload) {
    setError('');
    setAiNotice('');
    const notices: string[] = [];
    const resolved = resolveEntryTargetLocationFromAi(catalog.halls, payload, {
      lockedDays,
      requireCanAdd: true,
    });

    let targetKey: string | null = null;
    let targetExistingName: string | null = null;
    let targetExistingUrl: string | null = null;
    let targetExistingNoteText = '';
    let targetExistingNoteVersion: string | null = null;
    let targetHasCatalogImages = false;
    let targetCatalogUploadCount = 0;
    let targetSupportsUrl = false;

    if (resolved.matched && resolved.hallId && resolved.boothCode) {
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
    } else {
      if (resolved.lockedDayBlocked) {
        notices.push('AI 识别到的活动日已结算，未能自动切换日期，请手动选择可用日期与摊位。');
      } else if (resolved.hallId) {
        setDay(resolved.day);
        setHallId(resolved.hallId);
        boothField.reset(resolved.boothCode ?? '');
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，未在当前地图中匹配，请手动核对摊位号。`);
        }
      } else if (resolved.day !== null && catalog.days.includes(resolved.day)) {
        setDay(resolved.day);
        const availableHalls = catalog.halls.filter(current => current.day === resolved.day);
        setHallId(availableHalls.length === 1 ? availableHalls[0].id : '');
        boothField.reset();
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，请手动选择展厅与摊位。`);
        }
      } else {
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，未在可用展厅地图中匹配，请手动核对位置。`);
        }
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
    }

    if (targetKey) {
      const nextCircleName = resolveBoothNameApplyAction({
        existingBoothName: targetExistingName,
        aiCircleName: payload.circleName,
        mode: 'member',
      });
      if (nextCircleName !== null) {
        setPendingAiCircleName({ key: targetKey, value: nextCircleName });
      } else {
        setPendingAiCircleName(null);
      }

      if (targetSupportsUrl && payload.boothInfoUrl?.trim()) {
        const normalizedUrl = normalizeBoothInfoUrl(payload.boothInfoUrl);
        if (normalizedUrl) {
          const urlKey = targetKey;
          const originalUrl = targetExistingUrl;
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
          } catch {
            // Skip invalid image files safely without blocking form autofill.
          }
        }
      }

      const draftKey = targetKey;
      const baseNoteText = targetExistingNoteText;
      const baseNoteVersion = targetExistingNoteVersion;
      if (payload.boothNotice?.trim() || validCatalogFiles.length > 0 || payload.syncBoothToEventDays?.length || payload.crossDaySource) {
        // AI 带入摊位备注或品书图时展开摊位备注区供核对，但不抢焦点。
        setBoothNoteExpanded(true);
        setBoothDrafts(previous => {
          const existing = previous[draftKey];
          const currentDraft: BoothDraft = existing ?? {
            text: baseNoteText,
            original: baseNoteText,
            catalogImages: [],
            version: baseNoteVersion,
          };
          const nextText = mergeBoothNoticeIntoNote(currentDraft.text, payload.boothNotice);
          const paths = [...new Set([...(currentDraft.existingCatalogImagePaths ?? []), ...reusablePaths(payload.crossDaySource)])];
          const remaining = Math.max(0, maxImages - targetCatalogUploadCount - currentDraft.catalogImages.length);
          const addedCatalogImages: DraftImage[] = validCatalogFiles
            .slice(0, remaining)
            .map(file => ({ id: nextId.current++, file }));
          return {
            ...previous,
            [draftKey]: {
              ...currentDraft,
              text: nextText,
              existingCatalogImagePaths: paths,
              products: payload.crossDaySource?.existingProducts ?? currentDraft.products,
              syncBoothToEventDays: payload.syncBoothToEventDays ?? currentDraft.syncBoothToEventDays,
              catalogImages: addedCatalogImages.length
                ? [...currentDraft.catalogImages, ...addedCatalogImages]
                : currentDraft.catalogImages,
            },
          };
        });
      }
    } else {
      setPendingAiCircleName(null);
    }

    if (payload.products.length > 0) {
      const existingProductFiles = new Set(products.flatMap(item => item.productImages.map(image => image.file)));
      const { products: nextProducts, truncatedCount } = buildTaskEntryProductsFromAi(
        products,
        payload.products,
        () => nextId.current++,
        maxProducts,
      );
      for (const item of nextProducts) {
        for (const image of item.productImages) {
          if (!existingProductFiles.has(image.file)) {
            void precompressDemandImage(image.file, { profile: 'default', hd: Boolean(item.productImagesHd) });
          }
        }
      }
      if (truncatedCount > 0) {
        notices.push(`单次最多录入 ${maxProducts} 项商品，已带入前 ${nextProducts.length} 项。`);
      }
      setProducts(nextProducts);
      setOrderNote(previous => mergePurchaseLimitsIntoOrderNote(previous, payload.products));
    }

    setAiNotice(notices.length ? notices.join(' ') : '已将 AI 识别结果填入表单草稿，请核对后点击「添加任务」。');
  }

  useEffect(() => {
    if (!initialAiPrefill || initialAiAppliedRef.current) return;
    initialAiAppliedRef.current = true;
    applyAiPayload(initialAiPrefill);
  }, [initialAiPrefill]);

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
    setUrlAnnouncement('已自动识别并收纳摊位链接');
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      urlToastTimer.current = undefined;
    }, 3200);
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

  // 链接框自由输入：合法即时正规化；非空非法保留原文并阻止保存，同时计入未保存草稿。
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

  // 社团名框直贴含链接文字：链接收纳进链接框，其余文字由共用组件回填社团名。
  function handlePasteUrlExtracted(extractedUrl: string) {
    writeBoothUrlDraft(original => ({ value: extractedUrl, original, raw: extractedUrl, invalid: false }));
    reviveDismissedTrigger(extractedUrl);
    setError('');
    triggerUrlFeedback();
  }

  function updateProduct(id: number, changes: Partial<Product>) {
    setProducts(previous => previous.map(product => product.id === id ? { ...product, ...changes } : product));
  }

  function addProduct() {
    if (products.length >= maxProducts) return;
    const next = blankProduct(nextId.current++);
    setProducts(previous => [...previous, next]);
    requestAnimationFrame(() => document.getElementById(`${notesId}-product-${next.id}`)?.focus());
  }

  function setCapOpen(id: number, open: boolean) {
    setOpenCaps(previous => {
      if (previous.has(id) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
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
    files: File[],
    current: DraftImage[],
    update: (images: DraftImage[]) => void,
    existing = 0,
    precompress?: { profile?: DemandImageProfile; hd?: boolean },
  ) {
    if (!files.length || request.current) return;
    if (existing + current.length + files.length > maxImages) {
      setError(`每处最多可保存 ${maxImages} 张图片。`);
      return;
    }
    try { files.forEach(checkDemandImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请选择有效的图片文件。'); return; }
    files.forEach(file => { void precompressDemandImage(file, precompress); });
    setError('');
    update([...current, ...files.map(file => ({ id: nextId.current++, file }))]);
  }

  function chooseQuickCustomer(name: string) {
    setCustomer(name);
    if (pinnedCustomer && name.trim() !== pinnedCustomer.name) setPinnedCustomer(null);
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
    if (!booth || !boothNoteKey) { setError('请选择所选展厅地图上的摊位。'); return; }
    if (nameChangeUnconfirmed) { setError('请先确认更新社团名。'); return; }
    if (currentBoothUrlError) { setUrlExpanded(true); setError(currentBoothUrlError); return; }
    if (!customer.trim()) { setError('请填写客户名。'); return; }
    if (noteConflict) { setError('摊位资料有更新，请核对后继续。'); return; }
    if (boothUploadCount + (boothDraft?.catalogImages.length ?? 0) > maxImages) {
      setError(`品书图最多可保存 ${maxImages} 张，请移除多余的待上传图片。`);
      return;
    }
    const savedCustomer = customer.trim();
    const savedBoothCode = joinedMatch?.code ?? booth.code;
    const savedBoothKey = boothNoteKey;
    const lifetime = new AbortController();
    try {
      const items: TaskEntryDraft['items'] = enteredProducts.map((product, index) => {
        const name = product.name.trim();
        if (!name) throw new Error(`请填写第 ${index + 1} 项商品的名称。`);
        return { name, referenceUnitPriceMinor: taskEntryAmount(product.price, `第 ${index + 1} 项商品的参考单价`, 0),
          quantity: taskEntryAmount(product.quantity, `第 ${index + 1} 项商品的需求数量`, 1, 1_000_000)!,
          maxUnitPriceMinor: taskEntryAmount(product.cap, `第 ${index + 1} 项商品的单价上限`, 0),
          productImagesHd: product.productImagesHd, productImages: product.productImages.map(image => image.file) };
      });
      if (productless) {
        items.push({ name: '', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: [] });
      }
      const draftNote = boothDraft && changedBooth ? { text: boothDraft.text.trim(), version: boothDraft.version } : undefined;
      const newCatalogImages = boothDraft?.catalogImages.map(image => image.file);
      const activeCustomerId = pinnedCustomer && savedCustomer === pinnedCustomer.name ? pinnedCustomer.id : undefined;
      request.current = lifetime;
      setSubmittingTarget(keepOpen ? mode : 'close');
      setBusy(true);
      await onSave({ boothId: booth.id, ...(joinedMatch ? { joinedBoothId: joinedMatch.right.id } : {}),
        ...(boothName !== undefined ? { boothName, expectedBoothName: existingBoothName } : {}),
        ...(boothUrlChanged ? { boothInfoUrl: boothUrlDraft!.value } : {}),
        ...(activeCustomerId ? { customerId: activeCustomerId } : {}),
        customerName: savedCustomer, priority, boothNote: draftNote,
        ...(existingCatalogImagePaths.length ? { existingCatalogImagePaths } : {}),
        ...(syncBoothToEventDays.length ? { syncBoothToEventDays } : {}),
        ...(orderNote.trim() || orderPictures.length ? { orderNote: { text: orderNote.trim(), hd: orderNoteImagesHd, images: orderPictures.map(image => image.file) } } : {}),
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages, catalogImagesHd: boothDraft?.catalogImagesHd ?? true } : {}), items }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      // 带同名尾码且未出现在目录的展示名依赖 customerId 匹配，不写入跨窗本地记忆以免下次脱离 ID 误建新客户。
      if (!activeCustomerId || catalog.customers.some(name => customerNameKey(name) === customerNameKey(savedCustomer))) {
        rememberCustomer(savedCustomer);
      }
      if (!keepOpen) { onDirtyChangeRef.current?.(false); onClose(); return; }

      const nextCount = sessionAddedCount + 1;
      setSessionAddedCount(nextCount);
      bannerSeq.current += 1;
      setSavedBanner({ id: bannerSeq.current, text: `${savedBoothCode} · ${savedCustomer} · ${productless ? '纯摊位任务' : items.length + ' 项商品'}`, count: nextCount });

      // 两种续录模式共同重置：商品、订单备注、优先级与展开状态；保留活动日与展厅；仅清除本次已保存摊位的草稿，保留其他摊位尚未提交的草稿。
      setProducts([blankProduct(nextId.current++)]);
      setOpenCaps(new Set());
      setOrderNote('');
      setOrderPictures([]);
      setOrderNoteImagesHd(false);
      setPriority('normal');
      setCircleExpanded(false);
      setUrlExpanded(false);
      setBoothNoteExpanded(false);
      setPendingAiCircleName(null);
      setAiNotice('');
      setBoothDrafts(previous => {
        if (!Object.hasOwn(previous, savedBoothKey)) return previous;
        const next = { ...previous };
        delete next[savedBoothKey];
        return next;
      });
      setBoothUrlDrafts(previous => {
        if (!Object.hasOwn(previous, savedBoothKey)) return previous;
        const next = { ...previous };
        delete next[savedBoothKey];
        return next;
      });
      if (mode === 'same_customer') {
        setCustomer(savedCustomer);
        setBaselineCustomer(savedCustomer);
        if (!activeCustomerId) setPinnedCustomer(null);
        boothField.reset('');
      } else {
        boothField.confirm('');
        boothField.clearCircleName();
        setCustomer('');
        setBaselineCustomer('');
        setPinnedCustomer(null);
      }
      const focusTarget = resolvePostContinueFocus(mode);
      requestAnimationFrame(() => (focusTarget === 'booth' ? boothInputRef : customerInputRef).current?.focus());
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存任务。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) { setBusy(false); setSubmittingTarget(null); }
    }
  }

  function handleFormKeyDown(event: ReactKeyboardEvent<HTMLFormElement>) {
    if (event.defaultPrevented) return;
    const target = event.target;
    // 门户内（看图器、链接气泡等）冒泡上来的按键交给浮层自身处理。
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    const targetType = target instanceof HTMLInputElement ? target.type : undefined;
    const action = classifyTaskEntryKeyDown({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.keyCode,
      defaultPrevented: event.defaultPrevented,
      targetTag: target.tagName,
      targetType,
      hasOpenPopup: hasOpenTaskEntryPopup(event.currentTarget),
      inMobileSheet: mobileSheet.inSheet,
    });
    switch (action) {
      case 'submit_close':
        event.preventDefault();
        void submitDraft(false);
        return;
      case 'submit_continue':
        event.preventDefault();
        void submitDraft(true, lastContinueMode);
        return;
      case 'close':
        event.preventDefault();
        if (!busy) onClose();
        return;
      case 'prevent_enter_submit':
        event.preventDefault();
        return;
      default:
        // 下拉列表打开时 Enter 已由列表自身处理；未选中选项时也不触发表单的隐式提交。
        if (event.key === 'Enter' && target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.keyCode !== 229
          && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
          && !['submit', 'button', 'checkbox', 'radio', 'file'].includes(targetType ?? '')) {
          event.preventDefault();
        }
    }
  }

  const fieldsDisabled = busy || !catalog.canAdd;
  const orderNoteImagesDisabled = fieldsDisabled;
  const addOrderPictures = (files: File[]) => addImages(files, orderPictures, setOrderPictures, 0, { profile: 'default', hd: orderNoteImagesHd });
  const addCatalogImages = (files: File[]) => addImages(files, boothDraft?.catalogImages ?? [],
    images => updateBoothDraft({ catalogImages: images }), boothUploadCount,
    catalogDemandImageOptions(boothDraft?.catalogImagesHd ?? true));
  const circleDisabled = busy || !catalog.canAdd || !booth || Boolean(boothLocationError) || locked;
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameChangeUnconfirmed || Boolean(currentBoothUrlError) || !hall?.booths.length;
  const singleDay = catalog.days.length === 1 ? catalog.days[0] : undefined;
  const singleDayLocked = singleDay !== undefined && (lockedDays?.includes(singleDay) ?? false);
  const circleUntouched = !nameChangeUnconfirmed && !boothName && !boothNameError;
  const productSummary = summarizeTaskEntryProducts(enteredProducts);
  const showProductSummary = enteredProducts.length > 1 || productSummary.totalOverflow || productSummary.knownTotalMinor !== null;
  const boothNoteText = boothDraft?.text ?? boothNote?.text ?? '';
  const pendingCatalogImages = boothDraft?.catalogImages ?? [];
  const orderNoteEvents = imageInputEvents(addOrderPictures, orderNoteImagesDisabled, { onDragStateChange: setOrderNoteDrag });

  const tweetQuickTrigger = aiScope && quickTriggerUrl ? (
    <TweetUrlQuickTrigger
      tweetUrl={quickTriggerUrl}
      disabled={busy || !catalog.canAdd || locked}
      scene={mobileSheet.scene}
      compact
      onTrigger={(canonicalUrl: string) => {
        setAiInitialUrl(canonicalUrl);
        setAiAutoOpenKey(previous => previous + 1);
      }}
      onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
    />
  ) : null;

  const aiTrigger = aiScope && catalog.canAdd && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={busy || !catalog.canAdd}
      scene={mobileSheet.scene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  return <div className="task-entry-shell">
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    {(!mobileSheet.inSheet || catalog.days.length > 0) && <header className="task-entry-heading">
      <div className="task-entry-heading-lead">
        {(!mobileSheet.inSheet || catalog.days.length === 1) && <div className="task-entry-heading-title-row">
          {!mobileSheet.inSheet && <h2>添加任务</h2>}
          {catalog.days.length === 0 && <span className="task-entry-day-single">暂无举办日</span>}
          {catalog.days.length === 1 && (
            <span
              className="task-entry-day-single"
              data-locked={singleDayLocked || undefined}
              title={singleDayLocked ? '已结算' : undefined}
            >
              <span className="task-entry-day-chip-index ui-num">{singleDay ? '第1天' : '未定'}</span>
              {singleDay && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(singleDay)}</span>}
              {singleDayLocked && <span className="task-entry-day-chip-lock" aria-label="已结算">· 已结算</span>}
            </span>
          )}
        </div>}
        {catalog.days.length > 1 && (
          <div className="task-entry-day-chips" role="radiogroup" aria-label="举办日">
            {catalog.days.map((date, index) => {
              const dayLocked = lockedDays?.includes(date) ?? false;
              const selected = date === day;
              return (
                <button
                  key={date ?? 'undated'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="task-entry-day-chip"
                  data-selected={selected || undefined}
                  data-locked={dayLocked || undefined}
                  disabled={busy || !catalog.canAdd || (dayLocked && !selected)}
                  title={dayLocked ? '已结算' : undefined}
                  onClick={() => selectDay(date)}
                >
                  <span className="task-entry-day-chip-index ui-num">{date ? `第${index + 1}天` : '未定'}</span>
                  {date && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(date)}</span>}
                  {dayLocked && <span className="task-entry-day-chip-lock" aria-label="已结算">●</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {!mobileSheet.inSheet && <div className="task-entry-heading-actions">
        {aiTrigger}
        <button type="button" className="task-entry-icon" aria-label="关闭添加任务" title="关闭" disabled={busy} onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>}
    </header>}
    {aiScope && catalog.canAdd && (
      <TweetAiAutofillPanel
        aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
        client={scope?.client ?? null}
        scope={aiScope}
        initialTweetUrl={aiInitialUrl}
        autoOpenKey={aiAutoOpenKey}
        expanded={aiExpanded}
        onExpandedChange={setAiExpanded}
        hideCollapsedBar
        onDraftStateChange={setAiHasDraft}
        boothContext={aiBoothContext}
        allowCatalogImageUpload={catalog.canAdd}
        confirmInModal={!mobileSheet.inSheet}
        confirmLabel={!mobileSheet.inSheet ? '确认并填入表单' : undefined}
        scene={mobileSheet.scene}
        compact
        disabled={busy || !catalog.canAdd}
        onApply={payload => {
          applyAiPayload(payload);
          onAiApplied?.();
        }}
      />
    )}
    {aiNotice && <p className="task-entry-hint" role="status">{aiNotice}</p>}
    <form ref={form} className="task-entry" noValidate onSubmit={submit} onKeyDown={handleFormKeyDown}>
    {/* Use <div> instead of <fieldset> so Chromium's LayoutNGFieldset never collapses nested inline-size containers on DOM updates. */}
    <div className="task-entry-fields" aria-disabled={fieldsDisabled || undefined}>
      {locked && <p className="task-entry-hint" role="status">这一天已经结算，请选择其他举办日。</p>}
      {singleHall
        ? <div className="task-entry-single-hall-bar" title={`展厅：${singleHallLabel}`}>
          <span className="task-entry-single-hall-bar__label">展厅</span>
          <span className="task-entry-single-hall-bar__value">{singleHallLabel}</span>
        </div>
        : <label className="task-entry-hall-field">展厅<select ref={hallSelectRef} value={hallId} onChange={event => changeHall(event.currentTarget.value)} disabled={fieldsDisabled || !halls.length || locked}>
          <option value="">{halls.length ? '选择展厅' : '暂无已套用地图'}</option>
          {halls.map(current => <option key={current.id} value={current.id}>{current.venueName ? `${current.venueName} · ${current.name}` : current.name}</option>)}
        </select></label>}
      <BoothCircleLinkField
        boothValid={boothValid}
        boothSlot={<TaskBoothInput field={boothField} inputRef={boothInputRef} disabled={fieldsDisabled || !hall || locked}
          placeholder={hall?.boothsLoaded === false ? '正在加载当天摊位列表…' : undefined} hideCircleNamePreview hideNameConfirm
          onChange={() => { setPendingAiCircleName(null); setError(''); }} />}
        circleId={circleId}
        circleNameValue={boothField.circleNameValue}
        existingBoothName={existingBoothName ?? null}
        boothName={boothName}
        nameChangeUnconfirmed={nameChangeUnconfirmed}
        boothNameError={boothNameError}
        circleDisabled={circleDisabled}
        urlDisabled={circleDisabled || !supportsBoothInfoUrl}
        supportsBoothInfoUrl={supportsBoothInfoUrl}
        urlValue={currentBoothInfoUrl}
        urlRawInput={currentBoothUrlRaw}
        urlError={currentBoothUrlError}
        urlExpanded={urlExpanded}
        onUrlExpandedChange={setUrlExpanded}
        onUrlRawChange={handleBoothUrlRawChange}
        onUrlClear={handleBoothUrlClear}
        onPasteUrlExtracted={handlePasteUrlExtracted}
        urlPulseKey={urlPulseKey}
        urlAnnouncement={urlAnnouncement}
        circleExpanded={circleExpanded}
        onCircleExpandedChange={open => { if (open) expandCircleEditor(); else setCircleExpanded(false); }}
        allowCompact
        circleUntouched={circleUntouched}
        onCircleNameChange={next => {
          setPendingAiCircleName(null);
          boothField.setCircleName(next);
          setError('');
        }}
        onCircleNameCollapse={collapseCircleEditor}
        onConfirmNameChange={() => {
          boothField.confirmName();
          setError('');
        }}
        afterUrlSlot={tweetQuickTrigger}
        scene={mobileSheet.scene}
      />
      {boothValid && !unavailable && <CrossDayBoothSyncControls {...crossDay} disabled={busy}
        selected={syncBoothToEventDays} onChange={days => updateBoothDraft({ syncBoothToEventDays: days })}
        onUse={applyCandidate} />}
      <BoothSharedNoteDrawer
        scope={scope?.client ? { client: scope.client, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId } : null}
        boothValid={boothValid}
        unselectedHint="选摊位后可查看或补充同摊备注与品书图"
        editable={boothValid && !unavailable}
        canRemoveExisting={key => existingCatalogImagePaths.includes(key)}
        onRemoveExistingImage={key => updateBoothDraft({ existingCatalogImagePaths: existingCatalogImagePaths.filter(path => path !== key) })}
        disabled={busy || !catalog.canAdd || locked}
        noteId={notesId}
        noteText={boothNoteText}
        onNoteTextChange={text => updateBoothDraft({ text })}
        existingImages={[...catalogImages, ...existingCatalogImagePaths.map(path => ({ path, url: '', alt: '已引用品书图' }))]}
        pendingImages={pendingCatalogImages}
        onAddImages={addCatalogImages}
        onRemovePendingImage={id => updateBoothDraft({ catalogImages: boothDraft?.catalogImages.filter(image => image.id !== id) ?? [] })}
        catalogImagesHd={boothDraft?.catalogImagesHd ?? true}
        onCatalogImagesHdChange={catalogImagesHd => {
          const precompress = catalogDemandImageOptions(catalogImagesHd);
          for (const image of pendingCatalogImages) {
            void precompressDemandImage(image.file, precompress);
          }
          updateBoothDraft({ catalogImagesHd });
        }}
        expanded={boothNoteExpanded}
        onExpandedChange={setBoothNoteExpanded}
        lockExpanded={noteConflict}
        conflictSlot={noteConflict ? <div className="task-entry-note-conflict" role="status">
          <strong>摊位资料有更新</strong>
          <p>{boothNote?.text || '当前共享备注为空。'}</p>
          <div>
            <button type="button" className="secondary" onClick={() => reconcileNote(true)}>保留我的备注</button>
            <button type="button" className="secondary" onClick={() => reconcileNote(false)}>采用最新备注</button>
          </div>
        </div> : null}
        scene={mobileSheet.scene}
      />
      <div className="task-entry-customer task-entry-demand-start">
        <div className="task-demand-pair-scope">
        <div className="task-demand-pair" data-priority-mode={priorityMode}>
        <TaskEntryCombobox label="客户" value={customer} maxLength={activePinnedCustomerId ? 218 : 200} placeholder="输入或选择客户名" disabled={fieldsDisabled || locked}
          inputRef={customerInputRef}
          suggestions={customers.map(name => ({ key: name, label: name }))}
          emptyText="输入客户名可新增"
          newValueHint={customer.trim() && !activePinnedCustomerId && !rankedCustomers.some(name => customerNameKey(name) === customerNameKey(customer)) ? `保存时添加「${customer.trim()}」` : undefined}
          onChange={next => {
            setCustomer(next);
            if (pinnedCustomer && next.trim() !== pinnedCustomer.name) setPinnedCustomer(null);
          }}
          onChoose={option => {
            setCustomer(option.label);
            if (pinnedCustomer && option.label.trim() !== pinnedCustomer.name) setPinnedCustomer(null);
            rememberCustomer(option.label);
          }} />
        {quickCustomers.length > 0 && !customerSearching && <div className="task-entry-customer-chips task-demand-pair__full" role="group" aria-label="常用客户">
          {quickCustomers.map(name => {
            const selected = customerNameKey(name) === customerKey;
            return <button key={name} type="button" className="task-entry-customer-chip" data-selected={selected ? '' : undefined}
              aria-pressed={selected} disabled={fieldsDisabled || locked} title={name} onClick={() => chooseQuickCustomer(name)}>
              {selected && <Check size={12} aria-hidden="true" />}
              <span>{name}</span>
            </button>;
          })}
        </div>}
        <TaskPriorityPicker mode={priorityMode} value={priority} disabled={fieldsDisabled || locked} onChange={setPriority} />
        </div>
        </div>
      </div>
      <div className="task-entry-products">
        {productless && <p className="field-notice">纯摊位任务 · 可直接保存，也可以填写商品明细。</p>}
        {products.map((product, index) => {
          const nameId = `${notesId}-product-${product.id}`;
          const priceId = `${nameId}-price`;
          const capId = `${nameId}-cap`;
          const capPanelId = `${nameId}-cap-panel`;
          const capOpen = openCaps.has(product.id) || product.cap.trim() !== '';
          const productImagesDisabled = busy || !catalog.canAdd;
          const addProductImages = (files: File[]) => addImages(files, product.productImages,
            productImages => updateProduct(product.id, { productImages }), 0, { profile: 'default', hd: Boolean(product.productImagesHd) });
          const productImageEvents = imageInputEvents(addProductImages, productImagesDisabled, {
            onDragStateChange: active => setProductDragId(previous => active ? product.id : previous === product.id ? null : previous),
          });
          return <section className="task-entry-product" key={product.id} aria-label={`商品 ${index + 1}`}>
            <div className="task-entry-product-title">
              <label htmlFor={nameId}>{products.length === 1 ? '商品' : `商品 ${index + 1}`}</label>
              <span className="task-entry-product-title-actions">
                <ProductQuickPresetBar
                  value={product.name}
                  presets={quickPresets.presets}
                  onChange={name => updateProduct(product.id, { name })}
                  disabled={busy || !catalog.canAdd}
                  canManage={quickPresets.canManage}
                  onOpenManage={quickPresets.canManage ? () => setPresetDialogOpen(true) : undefined}
                  scene={mobileSheet.scene}
                  compact={!mobileSheet.inSheet}
                  maxLength={300}
                />
                {(!requireTaskProducts || products.length > 1) && <button type="button" className="task-entry-icon task-entry-remove-product" aria-label={`移除商品 ${index + 1}`}
                  title="移除商品" disabled={fieldsDisabled} onClick={() => {
                    setProducts(previous => previous.filter(current => current.id !== product.id));
                    setCapOpen(product.id, false);
                  }}>
                  <X size={14} aria-hidden="true" />
                </button>}
              </span>
            </div>
            <BoothProductNameCombobox
              id={nameId}
              value={product.name}
              products={boothExistingProducts}
              placeholder="输入商品名，可粘贴或拖入商品图"
              maxLength={300}
              disabled={busy || !catalog.canAdd}
              onChange={name => updateProduct(product.id, { name })}
              onSelectProduct={item => updateProduct(product.id, { name: item.name,
                ...(item.referenceUnitPriceMinor != null ? { price: String(item.referenceUnitPriceMinor) } : {}) })}
              endAdornment={productImagesDisabled ? undefined
                : <InlineImageUpload label={`上传商品图 · 第 ${index + 1} 项`} onFiles={addProductImages} />}
              dragOver={productDragId === product.id}
              onPaste={productImageEvents.onPaste}
              onDragEnter={productImageEvents.onDragEnter}
              onDragOver={productImageEvents.onDragOver}
              onDragLeave={productImageEvents.onDragLeave}
              onDrop={productImageEvents.onDrop}
            />
            <DraftImages images={product.productImages} label="待上传商品图" disabled={fieldsDisabled}
              onRemove={id => updateProduct(product.id, { productImages: product.productImages.filter(image => image.id !== id) })}>
              <ImageHdToggle scene={mobileSheet.scene} pressed={Boolean(product.productImagesHd)} disabled={fieldsDisabled}
                onPressedChange={productImagesHd => {
                  for (const image of product.productImages) void precompressDemandImage(image.file, { profile: 'default', hd: productImagesHd });
                  updateProduct(product.id, { productImagesHd });
                }} />
            </DraftImages>
            <div className="task-entry-pricing">
              <div className="task-entry-pricing-field">
                <label htmlFor={priceId}>参考单价（日元）</label>
                <span className="task-entry-price-input">
                  <input id={priceId} inputMode="numeric" value={product.price} maxLength={20} placeholder="可留空" disabled={fieldsDisabled}
                    onChange={event => updateProduct(product.id, { price: event.currentTarget.value })} />
                  <button type="button" className="task-entry-cap-toggle" data-open={capOpen || undefined} disabled={fieldsDisabled}
                    aria-expanded={capOpen} aria-controls={capPanelId}
                    aria-label={!capOpen ? '设置单价上限' : product.cap.trim() ? '清除并收起单价上限' : '收起单价上限'}
                    title={!capOpen ? '设置单价上限' : product.cap.trim() ? '清除并收起单价上限' : '收起单价上限'}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => {
                      if (capOpen) {
                        if (product.cap) updateProduct(product.id, { cap: '' });
                        setCapOpen(product.id, false);
                      } else {
                        setCapOpen(product.id, true);
                        requestAnimationFrame(() => document.getElementById(capId)?.focus());
                      }
                    }}>
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </span>
              </div>
              <label>需求数量<input inputMode="numeric" value={product.quantity} maxLength={10} disabled={fieldsDisabled}
                onChange={event => updateProduct(product.id, { quantity: event.currentTarget.value })} /></label>
            </div>
            <div className="task-entry-cap-expand" id={capPanelId} data-open={capOpen || undefined} inert={!capOpen}>
              <div className="task-entry-cap-expand__inner">
                <label>单价上限（日元）<input id={capId} inputMode="numeric" maxLength={20} value={product.cap} placeholder="超过此价不买，可留空" disabled={fieldsDisabled}
                  onChange={event => updateProduct(product.id, { cap: event.currentTarget.value })} /></label>
              </div>
            </div>
          </section>;
        })}
        <div className="task-entry-products-footer">
          <button type="button" className="task-entry-add-product" disabled={fieldsDisabled || products.length >= maxProducts} onClick={addProduct}>
            <Plus size={15} aria-hidden="true" />
            <span>再加一项商品</span>
          </button>
          {showProductSummary && <p className="task-entry-products-summary">
            共 <span className="ui-mono">{productSummary.itemCount}</span> 项 · {productSummary.totalOverflow
              ? '参考合计超出显示范围'
              : <>参考合计 <span className="ui-mono">{productSummary.knownTotalMinor === null ? '—' : formatYen(productSummary.knownTotalMinor)}</span></>}
            {productSummary.unknownPriceCount > 0 && <span className="task-entry-products-summary-pending">
              （<span className="ui-mono">{productSummary.unknownPriceCount}</span> 项待定）
            </span>}
          </p>}
        </div>
      </div>
      <div className="task-entry-note" {...orderNoteEvents}>
        <label htmlFor={orderNotesId}>客户订单备注</label>
        <div className="task-entry-note-input" data-drag-over={orderNoteDrag ? '' : undefined}>
          <textarea id={orderNotesId} rows={2} maxLength={2000} value={orderNote} disabled={fieldsDisabled}
            placeholder="粘贴或拖入的图片会加入订单备注图"
            onChange={event => setOrderNote(event.currentTarget.value)} />
          <ImagePicker label="上传订单备注图" disabled={fieldsDisabled} onFiles={addOrderPictures} />
        </div>
        <DraftImages images={orderPictures} label="待上传订单备注图" disabled={fieldsDisabled} onRemove={id => setOrderPictures(previous => previous.filter(image => image.id !== id))}>
          <ImageHdToggle scene={mobileSheet.scene} pressed={orderNoteImagesHd} onPressedChange={nextHd => {
            for (const image of orderPictures) void precompressDemandImage(image.file, { profile: 'default', hd: nextHd });
            setOrderNoteImagesHd(nextHd);
          }} disabled={fieldsDisabled} />
        </DraftImages>
      </div>
    </div>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <div className="task-entry-actions" data-layout={mobileSheet.inSheet ? 'sheet' : 'desktop'}>
      <div className="task-entry-saved-banner" role="status" aria-live="polite" data-visible={savedBanner ? '' : undefined}>
        {savedBanner && <>
          <Check size={14} aria-hidden="true" />
          <span className="task-entry-saved-banner__text">已添加：{savedBanner.text}</span>
          <span className="task-entry-saved-banner__badge">本次第 <span className="ui-mono">{savedBanner.count}</span> 笔</span>
        </>}
      </div>
      <div className="task-entry-actions-continue">
        {continueButtons.map(({ mode, label, hint }) => {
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
          title={mobileSheet.inSheet ? undefined : `添加任务（${submitShortcut}）`}>
          {busy && submittingTarget === 'close' ? '正在添加…' : '添加任务'}
          {!mobileSheet.inSheet && <kbd className="task-entry-kbd" aria-hidden="true">{submitShortcut}</kbd>}
        </Button>
      </div>
    </div>
  </form>
  {quickPresets.canManage && (
    <ProductQuickPresetDialog
      open={presetDialogOpen}
      onOpenChange={setPresetDialogOpen}
      presets={quickPresets.presets}
      revision={quickPresets.revision}
      onSave={(drafts, opId) => quickPresets.save(drafts, opId)}
      onReload={quickPresets.reload}
      scene={mobileSheet.scene}
    />
  )}
  </div>;
}
