import type { SupabaseClient } from '@supabase/supabase-js';
import { allowedPrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { checkDemandImageInput } from '../lib/field-task-location.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { ArrowLeftRight, Check, ImagePlus, Pencil, Plus, X } from 'lucide-react';
import { extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import type { TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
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
  summarizeBoothNoteStrip,
  summarizeTaskEntryProducts,
  type TaskEntryContinueMode,
  type TaskEntrySource,
} from '../lib/task-entry-ux.ts';
import type { TweetAiAuthScope } from '../lib/tweet-ai-autofill.ts';
import {
  buildTaskEntryProductsFromAi,
  detectTweetUrlFromInput,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  resolveBoothNameApplyAction,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
} from '../lib/tweet-ai-entry-adapters.ts';
import { Button } from '../ui/index.ts';
import BoothInfoUrlPopover from './BoothInfoUrlPopover.tsx';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger,
  TweetUrlQuickTrigger,
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import './task-entry.css';

type Props = {
  priorityMode?: EventPriorityMode;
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
};

export type TaskEntryTarget = { day: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string };

type DraftImage = { id: number; file: File };
type Product = { id: number; name: string; price: string; quantity: string; cap: string; productImages: DraftImage[]; productImagesHd?: boolean };
type BoothDraft = { text: string; original: string; catalogImages: DraftImage[]; version: string | null };
type BoothUrlDraft = { value: string | null; original: string | null };
type SavedBanner = { id: number; text: string; count: number };

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const maxImages = 10;
const maxProducts = 50;
const savedBannerMs = 4000;
const blankProduct = (id: number): Product => ({ id, name: '', price: '', quantity: '1', cap: '', productImages: [] });
const continueModeLabels: Record<TaskEntryContinueMode, string> = { same_customer: '同客换摊', same_booth: '同摊换客' };
const continueModes: readonly TaskEntryContinueMode[] = ['same_customer', 'same_booth'];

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

function ImagePicker({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-icon" aria-label={label} title={label} onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={imageTypes.join(',')} multiple hidden onChange={event => {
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

function DraftImagePreview({ image, onRemove, onOpen }: { image: DraftImage; onRemove: () => void; onOpen: (opener: HTMLElement) => void }) {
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
    <button type="button" className="task-entry-icon task-entry-image-remove" aria-label={`移除图片 ${name}`} onClick={onRemove}>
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

function DraftImages({ images, label, onRemove, children }: { images: DraftImage[]; label: string; children?: ReactNode; onRemove: (id: number) => void }) {
  const [viewer, setViewer] = useState<{ id: number; opener: HTMLElement } | null>(null);
  if (!images.length) return null;
  return <>
    <ul className="task-entry-images">
      {images.map(image => <DraftImagePreview key={image.id} image={image} onRemove={() => onRemove(image.id)}
        onOpen={opener => setViewer({ id: image.id, opener })} />)}
      {children && <li className="task-entry-images__toggle">{children}</li>}
    </ul>
    {viewer && <DraftImageViewer images={images} label={label} initialId={viewer.id} restoreTo={viewer.opener}
      onClose={() => setViewer(null)} />}
  </>;
}

export default function TaskEntryPanel({ priorityMode = 'three_tier', catalog, scope, customerTaskCounts, initialDay, initialHallId, initialBoothId, initialJoinedBoothCode,
  initialCustomer, initialCustomerId, entrySource, initialAiPrefill, lockedDays,
  renderCatalogImages, onSave, onClose, onDirtyChange, onTargetChange, getExtraBoothProducts, onAiApplied }: Props) {
  const firstHall = catalog.halls.find(hall => hall.id === initialHallId && (initialDay === undefined || hall.day === initialDay)
    && (!initialBoothId || hall.booths.some(booth => booth.id === initialBoothId)))
    ?? (initialBoothId ? catalog.halls.find(hall => hall.booths.some(booth => booth.id === initialBoothId)) : undefined);
  const firstOpenDay = catalog.days.findIndex(date => !lockedDays?.includes(date));
  const [day, setDay] = useState(initialDay !== undefined && catalog.days.includes(initialDay) ? initialDay
    : firstHall ? firstHall.day : catalog.days[Math.max(0, firstOpenDay)] ?? null);
  const halls = catalog.halls.filter(hall => hall.day === day);
  const [hallId, setHallId] = useState(firstHall?.id ?? (halls.length === 1 ? halls[0].id : ''));
  const hall = halls.find(current => current.id === hallId);
  const singleHall = halls.length === 1 && hall ? hall : undefined;
  const singleHallLabel = singleHall ? (singleHall.venueName ? `${singleHall.venueName} · ${singleHall.name}` : singleHall.name) : '';
  const firstBooth = firstHall?.booths.find(booth => booth.id === initialBoothId);
  const boothField = useTaskBoothInput(hall?.booths, {
    code: initialJoinedBoothCode ?? firstBooth?.code,
    boothId: firstBooth?.id,
    partnerId: initialJoinedBoothCode ? firstBooth?.joinedBooth?.boothIds[1] : undefined,
  }, undefined, hall?.numbering);
  const { booth, joined: joinedMatch, selected: selectedBooth, boothName, existingBoothName,
    nameChangeUnconfirmed, locationError: boothLocationError, nameError: boothNameError, error: boothWarning } = boothField;
  const boothValid = Boolean(booth && !boothLocationError);
  const boothNote = selectedBooth?.note;
  const catalogImages = selectedBooth?.catalogImages ?? boothNote?.images ?? [];
  const boothUploadCount = boothNote?.images?.length ?? 0;
  const boothNoteKey = joinedMatch ? `${joinedMatch.left.id}/${joinedMatch.right.id}` : booth?.id;
  const existingBoothInfoUrl = resolveBoothInfoUrl(selectedBooth);
  const boothExistingProducts = useMemo(() => {
    if (!booth || boothLocationError) return [];
    const catalogItems = selectedBooth?.existingProducts ?? [];
    const extraItems = getExtraBoothProducts?.({
      boothId: booth.id,
      joinedBoothId: joinedMatch?.left.joinedBooth?.id,
      partnerBoothId: joinedMatch?.right.id,
    }) ?? [];
    return mergeBoothExistingProducts({ catalogProducts: [...catalogItems, ...extraItems] });
  }, [booth, boothLocationError, selectedBooth?.existingProducts, getExtraBoothProducts, joinedMatch?.left.joinedBooth?.id, joinedMatch?.right.id]);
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
  const [openCaps, setOpenCaps] = useState<ReadonlySet<number>>(() => new Set());
  const [selectedPriority, setPriority] = useState<TaskEntryDraft['priority']>('normal');
  const options = allowedPrioritiesForEventMode(priorityMode);
  const priority = options.includes(selectedPriority) ? selectedPriority : 'normal';
  const [boothDrafts, setBoothDrafts] = useState<Record<string, BoothDraft>>({});
  const [boothUrlDrafts, setBoothUrlDrafts] = useState<Record<string, BoothUrlDraft>>({});
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [circleExpanded, setCircleExpanded] = useState(false);
  const [boothNoteExpanded, setBoothNoteExpanded] = useState(false);
  const [orderNoteDrag, setOrderNoteDrag] = useState(false);
  const [boothNoteDrag, setBoothNoteDrag] = useState(false);
  const [productDragId, setProductDragId] = useState<number | null>(null);
  const resolvedEntrySource: TaskEntrySource = entrySource ?? (initialBoothId ? 'booth' : 'general');
  const [continueMode, setContinueMode] = useState<TaskEntryContinueMode>(() => defaultTaskEntryContinueMode(resolvedEntrySource));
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
  }), [catalog]);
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
  const previousDraft = boothNoteKey ? boothDrafts[boothNoteKey] : undefined;
  const changedBooth = !!previousDraft && (previousDraft.text.trim() !== previousDraft.original.trim() || previousDraft.catalogImages.length > 0);
  const sameNoteVersion = previousDraft?.version === (boothNote?.version ?? null);
  const boothDraft = changedBooth || sameNoteVersion ? previousDraft : undefined;
  const noteConflict = changedBooth && !sameNoteVersion;
  const boothUrlDraft = boothNoteKey ? boothUrlDrafts[boothNoteKey] : undefined;
  const supportsBoothInfoUrl = Boolean(booth && Object.hasOwn(booth, 'boothInfoUrl'));
  const currentBoothInfoUrl = boothUrlDraft ? boothUrlDraft.value : existingBoothInfoUrl;
  const boothUrlChanged = Boolean(supportsBoothInfoUrl && boothUrlDraft && boothUrlDraft.value !== boothUrlDraft.original);
  const locked = lockedDays?.includes(day) ?? false;
  const unavailable = !catalog.canAdd || locked || hall?.canAdd === false || !catalog.days.length;
  const detectedQuickTweetUrl = useMemo(() => (
    detectTweetUrlFromInput(currentBoothInfoUrl)?.canonicalUrl
    ?? detectTweetUrlFromInput(boothField.circleNameValue)?.canonicalUrl
    ?? null
  ), [currentBoothInfoUrl, boothField.circleNameValue]);
  const quickTriggerUrl = detectedQuickTweetUrl && detectedQuickTweetUrl !== dismissedTriggerUrl
    ? detectedQuickTweetUrl
    : null;
  const hasDraft = Boolean(boothNameError) || isTaskEntryDraftDirty({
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
        boothField.reset();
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
            return { ...previous, [urlKey]: { value: normalizedUrl, original } };
          });
        }
      }

      const validCatalogFiles: File[] = [];
      if (payload.uploadCatalogImages && payload.catalogImageFiles.length > 0 && !targetHasCatalogImages) {
        for (const file of payload.catalogImageFiles) {
          if (targetCatalogUploadCount + validCatalogFiles.length >= maxImages) break;
          try {
            checkDemandImageInput(file);
            validCatalogFiles.push(file);
          } catch {
            // Skip invalid image files safely without blocking form autofill.
          }
        }
      }

      const draftKey = targetKey;
      const baseNoteText = targetExistingNoteText;
      const baseNoteVersion = targetExistingNoteVersion;
      if (payload.boothNotice?.trim() || validCatalogFiles.length > 0) {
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
          const remaining = Math.max(0, maxImages - targetCatalogUploadCount - currentDraft.catalogImages.length);
          const addedCatalogImages: DraftImage[] = validCatalogFiles
            .slice(0, remaining)
            .map(file => ({ id: nextId.current++, file }));
          return {
            ...previous,
            [draftKey]: {
              ...currentDraft,
              text: nextText,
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
      const { products: nextProducts, truncatedCount } = buildTaskEntryProductsFromAi(
        products,
        payload.products,
        () => nextId.current++,
        maxProducts,
      );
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

  function updateBoothInfoUrl(next: string | null) {
    if (!boothNoteKey || boothLocationError) return;
    setBoothUrlDrafts(previous => {
      const existing = previous[boothNoteKey];
      const original = existing ? existing.original : existingBoothInfoUrl;
      return { ...previous, [boothNoteKey]: { value: next, original } };
    });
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

  function updateBoothDraft(changes: Partial<Pick<BoothDraft, 'text' | 'catalogImages'>>) {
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

  function addImages(files: File[], current: DraftImage[], update: (images: DraftImage[]) => void, existing = 0) {
    if (!files.length || request.current) return;
    if (existing + current.length + files.length > maxImages) {
      setError(`每处最多可保存 ${maxImages} 张图片。`);
      return;
    }
    try { files.forEach(checkDemandImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请选择有效的图片文件。'); return; }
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

  function expandBoothNote(focus: boolean) {
    setBoothNoteExpanded(true);
    if (focus) requestAnimationFrame(() => document.getElementById(notesId)?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const keepOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
    void submitDraft(keepOpen);
  }

  async function submitDraft(keepOpen: boolean) {
    if (request.current || busy || unavailable || boothWarning) return;
    setError('');
    setAiNotice('');
    if (!booth || !boothNoteKey) { setError('请选择所选展厅地图上的摊位。'); return; }
    if (nameChangeUnconfirmed) { setError('请先确认更新社团名。'); return; }
    if (!customer.trim()) { setError('请填写客户名。'); return; }
    if (noteConflict) { setError('摊位资料有更新，请核对后继续。'); return; }
    if (boothDraft?.catalogImages.length && boothUploadCount + boothDraft.catalogImages.length > maxImages) {
      setError(`品书图最多可保存 ${maxImages} 张，请移除多余的待上传图片。`);
      return;
    }
    const savedCustomer = customer.trim();
    const savedBoothCode = joinedMatch?.code ?? booth.code;
    const savedBoothKey = boothNoteKey;
    const lifetime = new AbortController();
    try {
      const items = products.map((product, index) => {
        const name = product.name.trim();
        if (!name) throw new Error(`请填写第 ${index + 1} 项商品的名称。`);
        return { name, referenceUnitPriceMinor: taskEntryAmount(product.price, `第 ${index + 1} 项商品的参考单价`, 0),
          quantity: taskEntryAmount(product.quantity, `第 ${index + 1} 项商品的需求数量`, 1, 1_000_000)!,
          maxUnitPriceMinor: taskEntryAmount(product.cap, `第 ${index + 1} 项商品的单价上限`, 0),
          productImagesHd: product.productImagesHd, productImages: product.productImages.map(image => image.file) };
      });
      const draftNote = boothDraft && changedBooth ? { text: boothDraft.text.trim(), version: boothDraft.version } : undefined;
      const newCatalogImages = boothDraft?.catalogImages.map(image => image.file);
      const activeCustomerId = pinnedCustomer && savedCustomer === pinnedCustomer.name ? pinnedCustomer.id : undefined;
      request.current = lifetime;
      setBusy(true);
      await onSave({ boothId: booth.id, ...(joinedMatch ? { joinedBoothId: joinedMatch.right.id } : {}),
        ...(boothName !== undefined ? { boothName, expectedBoothName: existingBoothName } : {}),
        ...(boothUrlChanged ? { boothInfoUrl: boothUrlDraft!.value } : {}),
        ...(activeCustomerId ? { customerId: activeCustomerId } : {}),
        customerName: savedCustomer, priority, boothNote: draftNote,
        ...(orderNote.trim() || orderPictures.length ? { orderNote: { text: orderNote.trim(), hd: orderNoteImagesHd, images: orderPictures.map(image => image.file) } } : {}),
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages } : {}), items }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      // 带同名尾码且未出现在目录的展示名依赖 customerId 匹配，不写入跨窗本地记忆以免下次脱离 ID 误建新客户。
      if (!activeCustomerId || catalog.customers.some(name => customerNameKey(name) === customerNameKey(savedCustomer))) {
        rememberCustomer(savedCustomer);
      }
      if (!keepOpen) { onDirtyChangeRef.current?.(false); onClose(); return; }

      const nextCount = sessionAddedCount + 1;
      setSessionAddedCount(nextCount);
      bannerSeq.current += 1;
      setSavedBanner({ id: bannerSeq.current, text: `${savedBoothCode} · ${savedCustomer} · ${items.length} 项商品`, count: nextCount });

      // 两种续录模式共同重置：商品、订单备注、优先级与展开状态；保留活动日与展厅；仅清除本次已保存摊位的草稿，保留其他摊位尚未提交的草稿。
      setProducts([blankProduct(nextId.current++)]);
      setOpenCaps(new Set());
      setOrderNote('');
      setOrderPictures([]);
      setOrderNoteImagesHd(false);
      setPriority('normal');
      setCircleExpanded(false);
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
      if (continueMode === 'same_customer') {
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
      const focusTarget = resolvePostContinueFocus(continueMode);
      requestAnimationFrame(() => (focusTarget === 'booth' ? boothInputRef : customerInputRef).current?.focus());
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存任务。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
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
        void submitDraft(true);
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

  function handleContinueModeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const next = continueMode === 'same_customer' ? 'same_booth' : 'same_customer';
    setContinueMode(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  }

  const orderNoteImagesDisabled = busy || !catalog.canAdd;
  const catalogImagesDisabled = busy || !catalog.canAdd || !booth || !!boothLocationError;
  const addOrderPictures = (files: File[]) => addImages(files, orderPictures, setOrderPictures);
  const addCatalogImages = (files: File[]) => addImages(files, boothDraft?.catalogImages ?? [],
    images => updateBoothDraft({ catalogImages: images }), boothUploadCount);
  const circleDisabled = busy || !catalog.canAdd || !booth || Boolean(boothLocationError) || locked;
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameChangeUnconfirmed || !hall?.booths.length;
  const singleDay = catalog.days.length === 1 ? catalog.days[0] : undefined;
  const singleDayLocked = singleDay !== undefined && (lockedDays?.includes(singleDay) ?? false);
  const circleUntouched = !nameChangeUnconfirmed && !boothName && !boothNameError;
  const circleCompact = boothValid && Boolean(existingBoothName) && !circleExpanded && circleUntouched;
  const canCollapseCircle = boothValid && Boolean(existingBoothName) && circleExpanded && circleUntouched;
  const productSummary = summarizeTaskEntryProducts(products);
  const showProductSummary = products.length > 1 || productSummary.totalOverflow || (productSummary.knownTotalMinor ?? 0) > 0;
  const boothNoteText = boothDraft?.text ?? boothNote?.text ?? '';
  const pendingCatalogImages = boothDraft?.catalogImages ?? [];
  const boothNoteStrip = summarizeBoothNoteStrip({
    text: boothNoteText,
    existingImageCount: catalogImages.length,
    pendingImageCount: pendingCatalogImages.length,
  });
  const boothNoteOpen = boothValid && (boothNoteExpanded || noteConflict);
  const continueLabel = continueModeLabels[continueMode];
  const orderNoteEvents = imageInputEvents(addOrderPictures, orderNoteImagesDisabled, { onDragStateChange: setOrderNoteDrag });
  const boothNoteEvents = imageInputEvents(addCatalogImages, catalogImagesDisabled, {
    onDragStateChange: active => {
      setBoothNoteDrag(active);
      if (active) setBoothNoteExpanded(true);
    },
  });

  const boothInfoPopover = <BoothInfoUrlPopover
    value={currentBoothInfoUrl}
    disabled={circleDisabled || !supportsBoothInfoUrl}
    pulseKey={urlPulseKey}
    announcement={urlAnnouncement}
    onChange={next => {
      if (!supportsBoothInfoUrl) return;
      updateBoothInfoUrl(next);
      const tweet = detectTweetUrlFromInput(next);
      if (tweet && dismissedTriggerUrl === tweet.canonicalUrl) setDismissedTriggerUrl(null);
      setError('');
    }}
  />;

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
    <fieldset disabled={busy || !catalog.canAdd} className="task-entry-fields">
      {locked && <p className="task-entry-hint" role="status">这一天已经结算，请选择其他举办日。</p>}
      <div className="task-entry-location-row" data-single-hall={singleHall ? '' : undefined}>
        {!singleHall && <label className="task-entry-hall-field">展厅<select ref={hallSelectRef} value={hallId} onChange={event => changeHall(event.currentTarget.value)} disabled={!halls.length || locked}>
          <option value="">{halls.length ? '选择展厅' : '暂无已套用地图'}</option>
          {halls.map(current => <option key={current.id} value={current.id}>{current.venueName ? `${current.venueName} · ${current.name}` : current.name}</option>)}
        </select></label>}
        <div className="task-entry-booth-field">
          <TaskBoothInput field={boothField} inputRef={boothInputRef} disabled={busy || !hall || locked} hideCircleNamePreview hideNameConfirm
            labelEnd={singleHallLabel && <span className="task-entry-hall-badge" title={`展厅：${singleHallLabel}`}>{singleHallLabel}</span>}
            onChange={() => { setPendingAiCircleName(null); setError(''); }} />
        </div>
      </div>
      {boothValid && <div className="task-entry-circle-row" data-compact={circleCompact || undefined}>
        {circleCompact ? <div className="task-info-strip task-entry-circle-strip">
          <button type="button" className="task-info-strip__main" disabled={circleDisabled}
            aria-label={`社团名：${existingBoothName}，点击编辑`} onClick={expandCircleEditor}>
            <span className="task-info-strip__label">社团名</span>
            <span className="task-info-strip__value" title={existingBoothName ?? undefined}>{existingBoothName}</span>
          </button>
          <span className="task-info-strip__actions">
            <span className="task-info-strip__popover" onClick={event => event.stopPropagation()}>{boothInfoPopover}</span>
            <button type="button" className="task-entry-icon task-info-strip__edit" aria-label="编辑社团名" title="编辑社团名"
              disabled={circleDisabled} onClick={expandCircleEditor}>
              <Pencil size={13} aria-hidden="true" />
            </button>
          </span>
        </div> : <>
          <div className="task-entry-circle-heading">
            <label htmlFor={circleId}>社团名</label>
            <span className="task-entry-circle-heading-actions">
              {canCollapseCircle && <button type="button" className="task-entry-collapse" onClick={collapseCircleEditor}>收起</button>}
              {boothInfoPopover}
            </span>
          </div>
          <input
            id={circleId}
            value={boothField.circleNameValue}
            maxLength={200}
            disabled={circleDisabled}
            placeholder={supportsBoothInfoUrl ? '输入社团名，可直接粘贴摊位链接' : '输入社团名（迁移后可直接粘贴链接）'}
            aria-invalid={boothNameError ? true : undefined}
            onChange={event => {
              setPendingAiCircleName(null);
              boothField.setCircleName(event.currentTarget.value);
              setError('');
            }}
            onPaste={event => {
              if (circleDisabled || !supportsBoothInfoUrl) return;
              const pasted = event.clipboardData.getData('text');
              const extracted = extractBoothInfoUrlFromPaste(pasted);
              if (!extracted) return;
              event.preventDefault();
              updateBoothInfoUrl(extracted.url);
              const tweet = detectTweetUrlFromInput(extracted.url);
              if (tweet && dismissedTriggerUrl === tweet.canonicalUrl) setDismissedTriggerUrl(null);
              if (extracted.remainingText) {
                const currentText = boothField.circleNameValue;
                const start = event.currentTarget.selectionStart ?? currentText.length;
                const end = event.currentTarget.selectionEnd ?? currentText.length;
                const nextName = currentText.slice(0, start) + extracted.remainingText + currentText.slice(end);
                boothField.setCircleName(nextName);
              }
              setError('');
              triggerUrlFeedback();
            }}
          />
        </>}
        {aiScope && quickTriggerUrl && (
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
        )}
        {!circleCompact && boothNameError && <p className="task-entry-booth-warning" role="status">{boothNameError}</p>}
        {!circleCompact && existingBoothName && !boothField.circleNameValue.trim() && (
          <p className="task-entry-hint">留空将保留现有社团名「{existingBoothName}」。</p>
        )}
        {!circleCompact && boothName && nameChangeUnconfirmed && (
          <div className="task-entry-booth-name-confirm">
            <p><span>现有社团名</span><strong>{existingBoothName}</strong></p>
            <button type="button" className="secondary" disabled={busy || locked} onClick={() => {
              boothField.confirmName();
              setError('');
            }}>确认随任务更新</button>
          </div>
        )}
      </div>}
      <div className="task-entry-customer">
        <TaskEntryCombobox label="客户" value={customer} maxLength={activePinnedCustomerId ? 218 : 200} placeholder="输入或选择客户名" disabled={busy || locked}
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
        {quickCustomers.length > 0 && !customerSearching && <div className="task-entry-customer-chips" role="group" aria-label="常用客户">
          {quickCustomers.map(name => {
            const selected = customerNameKey(name) === customerKey;
            return <button key={name} type="button" className="task-entry-customer-chip" data-selected={selected ? '' : undefined}
              aria-pressed={selected} disabled={busy || locked} title={name} onClick={() => chooseQuickCustomer(name)}>
              {selected && <Check size={12} aria-hidden="true" />}
              <span>{name}</span>
            </button>;
          })}
        </div>}
      </div>
      <TaskPriorityPicker mode={priorityMode} value={priority} disabled={busy || locked} onChange={setPriority} />
      <div className="task-entry-products">
        {products.map((product, index) => {
          const nameId = `${notesId}-product-${product.id}`;
          const priceId = `${nameId}-price`;
          const capId = `${nameId}-cap`;
          const capPanelId = `${nameId}-cap-panel`;
          const capOpen = openCaps.has(product.id) || product.cap.trim() !== '';
          const productImagesDisabled = busy || !catalog.canAdd;
          const isNewWork = product.name.trim() === '新作';
          const addProductImages = (files: File[]) => addImages(files, product.productImages, productImages => updateProduct(product.id, { productImages }));
          const productImageEvents = imageInputEvents(addProductImages, productImagesDisabled, {
            onDragStateChange: active => setProductDragId(previous => active ? product.id : previous === product.id ? null : previous),
          });
          return <section className="task-entry-product" key={product.id} aria-label={`商品 ${index + 1}`}>
            <div className="task-entry-product-title">
              <label htmlFor={nameId}>{products.length === 1 ? '商品' : `商品 ${index + 1}`}</label>
              <span className="task-entry-product-title-actions">
                <button type="button" className="task-entry-quick" data-active={isNewWork || undefined} aria-pressed={isNewWork}
                  title={isNewWork ? '取消新作' : '填入「新作」'}
                  onClick={() => updateProduct(product.id, { name: isNewWork ? '' : '新作' })}>新作</button>
                {products.length > 1 && <button type="button" className="task-entry-icon task-entry-remove-product" aria-label={`移除商品 ${index + 1}`}
                  title="移除商品" onClick={() => {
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
            <DraftImages images={product.productImages} label="待上传商品图"
              onRemove={id => updateProduct(product.id, { productImages: product.productImages.filter(image => image.id !== id) })}>
              <ImageHdToggle scene={mobileSheet.scene} pressed={Boolean(product.productImagesHd)} disabled={busy}
                onPressedChange={productImagesHd => updateProduct(product.id, { productImagesHd })} />
            </DraftImages>
            <div className="task-entry-pricing">
              <div className="task-entry-pricing-field">
                <label htmlFor={priceId}>参考单价（日元）</label>
                <span className="task-entry-price-input">
                  <input id={priceId} inputMode="numeric" value={product.price} maxLength={20} placeholder="可留空"
                    onChange={event => updateProduct(product.id, { price: event.currentTarget.value })} />
                  <button type="button" className="task-entry-cap-toggle" data-open={capOpen || undefined}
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
              <label>需求数量<input inputMode="numeric" value={product.quantity} maxLength={10}
                onChange={event => updateProduct(product.id, { quantity: event.currentTarget.value })} /></label>
            </div>
            <div className="task-entry-cap-expand" id={capPanelId} data-open={capOpen || undefined} inert={!capOpen}>
              <div className="task-entry-cap-expand__inner">
                <label>单价上限（日元）<input id={capId} inputMode="numeric" maxLength={20} value={product.cap} placeholder="超过此价不买，可留空"
                  onChange={event => updateProduct(product.id, { cap: event.currentTarget.value })} /></label>
              </div>
            </div>
          </section>;
        })}
        <div className="task-entry-products-footer">
          <button type="button" className="task-entry-add-product" disabled={products.length >= maxProducts} onClick={addProduct}>
            <Plus size={15} aria-hidden="true" />
            <span>再加一项商品</span>
          </button>
          {showProductSummary && <p className="task-entry-products-summary">
            共 <span className="ui-mono">{productSummary.itemCount}</span> 项 · {productSummary.totalOverflow
              ? '参考合计超出显示范围'
              : <>参考合计 <span className="ui-mono">{formatYen(productSummary.knownTotalMinor ?? 0)}</span></>}
            {productSummary.unknownPriceCount > 0 && <span className="task-entry-products-summary-pending">
              （<span className="ui-mono">{productSummary.unknownPriceCount}</span> 项待定）
            </span>}
          </p>}
        </div>
      </div>
      <div className="task-entry-note" {...orderNoteEvents}>
        <label htmlFor={orderNotesId}>客户订单备注</label>
        <div className="task-entry-note-input" data-drag-over={orderNoteDrag ? '' : undefined}>
          <textarea id={orderNotesId} rows={2} maxLength={2000} value={orderNote}
            placeholder="粘贴或拖入的图片会加入订单备注图"
            onChange={event => setOrderNote(event.currentTarget.value)} />
          <ImagePicker label="上传订单备注图" onFiles={addOrderPictures} />
        </div>
        <DraftImages images={orderPictures} label="待上传订单备注图" onRemove={id => setOrderPictures(previous => previous.filter(image => image.id !== id))}>
          <ImageHdToggle scene={mobileSheet.scene} pressed={orderNoteImagesHd} onPressedChange={setOrderNoteImagesHd} disabled={busy} />
        </DraftImages>
      </div>
      <div className="task-entry-booth-note" {...boothNoteEvents}>
        {!boothValid ? <div className="task-info-strip" data-muted="">
          <span className="task-info-strip__label">摊位备注</span>
          <span className="task-info-strip__value">选摊位后可查看或补充同摊备注与品书图</span>
        </div> : !boothNoteOpen ? <button type="button" className="task-info-strip task-entry-booth-note-strip"
          aria-expanded={false} aria-label="展开摊位备注与品书图" onClick={() => expandBoothNote(true)}>
          <span className="task-info-strip__label">摊位备注</span>
          <span className="task-info-strip__value" data-empty={boothNoteStrip.preview ? undefined : ''}>
            {boothNoteStrip.preview || '暂无备注，点击补充或拖入品书图'}
          </span>
          {boothNoteStrip.totalImageCount > 0 && <span className="task-info-strip__meta">品书图 <span className="ui-mono">{boothNoteStrip.totalImageCount}</span> 张</span>}
        </button> : <div className="task-entry-note">
          <div className="task-entry-note-heading">
            <label htmlFor={notesId}>摊位备注</label>
            {!noteConflict && <button type="button" className="task-entry-collapse" aria-expanded onClick={() => setBoothNoteExpanded(false)}>收起</button>}
          </div>
          <div className="task-entry-note-input" data-drag-over={boothNoteDrag ? '' : undefined}>
            <textarea id={notesId} rows={3} value={boothNoteText} maxLength={2000}
              placeholder="同摊任务共享，粘贴或拖入的图片会加入品书图" onChange={event => updateBoothDraft({ text: event.currentTarget.value })} />
            <ImagePicker label="上传品书图" onFiles={addCatalogImages} />
          </div>
          {(catalogImages.length > 0 || pendingCatalogImages.length > 0) && <section className="task-entry-catalog-images" aria-label="品书图">
            <strong>品书图</strong>
            {catalogImages.length > 0 && renderCatalogImages?.(catalogImages)}
            <DraftImages images={pendingCatalogImages} label="待上传品书图"
              onRemove={id => updateBoothDraft({ catalogImages: boothDraft?.catalogImages.filter(image => image.id !== id) ?? [] })} />
          </section>}
          {noteConflict && <div className="task-entry-note-conflict" role="status">
            <strong>摊位资料有更新</strong>
            <p>{boothNote?.text || '当前共享备注为空。'}</p>
            <div>
              <button type="button" className="secondary" onClick={() => reconcileNote(true)}>保留我的备注</button>
              <button type="button" className="secondary" onClick={() => reconcileNote(false)}>采用最新备注</button>
            </div>
          </div>}
        </div>}
      </div>
    </fieldset>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <div className="task-entry-actions" data-layout={mobileSheet.inSheet ? 'sheet' : 'desktop'}>
      <div className="task-entry-saved-banner" role="status" aria-live="polite" data-visible={savedBanner ? '' : undefined}>
        {savedBanner && <>
          <Check size={14} aria-hidden="true" />
          <span className="task-entry-saved-banner__text">已添加：{savedBanner.text}</span>
          <span className="task-entry-saved-banner__badge">本次第 <span className="ui-mono">{savedBanner.count}</span> 笔</span>
        </>}
      </div>
      {mobileSheet.inSheet ? <>
        <div className="task-entry-actions-meta">
          <button type="button" className="task-entry-continue-switch" disabled={busy}
            aria-label={`续录方式：${continueLabel}，点击切换为${continueModeLabels[continueMode === 'same_customer' ? 'same_booth' : 'same_customer']}`}
            onClick={() => setContinueMode(previous => previous === 'same_customer' ? 'same_booth' : 'same_customer')}>
            <span>续录：{continueLabel}</span>
            <ArrowLeftRight size={13} aria-hidden="true" />
          </button>
          {sessionAddedCount > 0 && <span className="task-entry-session-count">本次已录 <span className="ui-mono">{sessionAddedCount}</span> 笔</span>}
        </div>
        <div className="task-entry-actions-buttons">
          <Button type="submit" variant="secondary" size="lg" scene={mobileSheet.scene} value="continue" disabled={saveDisabled}>
            添加并继续
          </Button>
          <Button type="submit" variant="primary" size="lg" scene={mobileSheet.scene} loading={busy} disabled={saveDisabled}>
            {busy ? '正在添加…' : '添加任务'}
          </Button>
        </div>
      </> : <>
        <div className="task-entry-actions-meta">
          <div className="task-entry-continue-mode" role="radiogroup" aria-label="添加并继续后" onKeyDown={handleContinueModeKeyDown}>
            {continueModes.map(mode => <button key={mode} type="button" role="radio" data-mode={mode}
              aria-checked={continueMode === mode} data-selected={continueMode === mode ? '' : undefined}
              tabIndex={continueMode === mode ? 0 : -1} disabled={busy}
              title={mode === 'same_customer' ? '添加并继续后保留客户，换下一个摊位' : '添加并继续后保留摊位，换下一位客户'}
              onClick={() => setContinueMode(mode)}>{continueModeLabels[mode]}</button>)}
          </div>
          {sessionAddedCount > 0 && <span className="task-entry-session-count">已录 <span className="ui-mono">{sessionAddedCount}</span></span>}
        </div>
        <div className="task-entry-actions-buttons">
          <Button type="submit" variant="secondary" size="sm" scene={mobileSheet.scene} value="continue" disabled={saveDisabled}
            title={`添加并继续（${continueShortcut}）`}>
            添加并继续
            <kbd className="task-entry-kbd" aria-hidden="true">{continueShortcut}</kbd>
          </Button>
          <Button type="submit" variant="primary" size="sm" scene={mobileSheet.scene} loading={busy} disabled={saveDisabled}
            title={`添加任务（${submitShortcut}）`}>
            {busy ? '正在添加…' : '添加任务'}
            <kbd className="task-entry-kbd" aria-hidden="true">{submitShortcut}</kbd>
          </Button>
        </div>
      </>}
    </div>
  </form>
  </div>;
}
