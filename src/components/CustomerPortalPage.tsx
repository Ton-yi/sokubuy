import {
  PRIORITY_LABELS as priorityLabels, PRIORITY_SHORT_LABELS, defaultPriorityForAllowed,
  type DemandPriority, type EventPriorityMode,
} from '../domain/priority.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, Check, ChevronRight, ClipboardList, Clock, ExternalLink, ImagePlus, Info, KeyRound, Lock, MessageSquare, Pencil, Plus, ReceiptText, RotateCw, Search,
  ShieldAlert, SlidersHorizontal, Trash2, Undo2, X,
} from 'lucide-react';
import { extractBoothInfoUrlFromPaste } from '../lib/booth-info-url.ts';
import {
  addCustomerPortalDemand, buildCustomerPortalUrl, CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES,
  CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError,
  CustomerPortalOverlapError, CustomerPortalPolicyError, CustomerPortalQuotaError, CustomerPortalReadOnlyError,
  createCustomerPortalDemandImageDraft, discardCustomerPortalDemandImages, isCustomerPortalDemandImagePath,
  resolveEffectivePortalAiPolicy, sameCustomerPortalDemandImages, signCustomerPortalDemandImages, updateCustomerPortalBoothPriority, uploadCustomerPortalDemandImage,
  type CustomerPortalBoothPriorityInput, type CustomerPortalCatalogHall, type CustomerPortalDemandImageUploadResult, type CustomerPortalDemandImageUploadScope,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, editCustomerPortalTask, getCustomerPortalAnonClient,
  loadCustomerPortalSnapshot, parseCustomerPortalHash, portalLockReasonLabel,
  portalTaskToManagedTask, removeCustomerPortalTask, shouldShowPortalNotice, summarizePortalTasks, writePortalNoticeAck,
  type CustomerPortalActiveNotice, type CustomerPortalAddDraft, type CustomerPortalAddResult,
  type CustomerPortalEditPatch, type CustomerPortalEditResult, type CustomerPortalExternalImage, type CustomerPortalFieldMode,
  type CustomerPortalFieldPolicy, type CustomerPortalInfo, type CustomerPortalLockReason, type CustomerPortalSnapshot,
  type CustomerPortalTask, type EffectivePortalAiPolicy,
} from '../lib/customer-portal.ts';
import { checkDemandImageInput } from '../lib/field-task-location.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { operationId } from '../lib/id.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import { splitTaskEntryBoothInput } from '../lib/task-entry-booth.ts';
import { portalBoothIndex, portalCatalogIndex } from '../lib/customer-portal/portal-booth-dictionary-cache.ts';
import { managedTaskStatus, sortManagedTasks, taskBoothGroup, type ManagedTask } from '../lib/task-management.ts';
import { isInteractiveRowTarget, shouldGuardEditorSwitch } from '../lib/task-management-ux.ts';
import type { TweetAiAuthScope } from '../lib/tweet-ai-autofill.ts';
import {
  buildPortalProductsFromAi,
  computePortalFillIfEmptyState,
  detectPublicAutofillUrlFromInput,
  finalizePortalSubmissionDraft,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  preparePortalSubmissionWithUploads,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
  type PortalCroppedImageDraft,
  type PortalProductRow,
  type PortalSubmissionPreparedResult,
} from '../lib/tweet-ai-entry-adapters.ts';
import {
  AppearanceSwitcher, Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger, SegmentedControl, SegmentedControlItem,
} from '../ui/index.ts';
import {
  PortalDemandImageField, PortalDemandImages, PortalImageLightbox, PortalRowImageStrip,
  type DemandImageDraft, type PortalImagePreviewItem, type SignedDemandImageEntry,
} from './PortalDemandImages.tsx';
import { PortalNoticeImages } from './PortalNoticeImages.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import {
  mergeBoothExistingProducts, resolveBoothCatalogProducts, type BoothExistingProduct,
} from '../lib/booth-product-catalog.ts';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import CustomerPortalChatPanel, { PortalChatRoomTabs } from './CustomerPortalChatPanel.tsx';
import ProductQuickPresetBar from './ProductQuickPresetBar.tsx';
import { TaskEntryCombobox } from './TaskBoothInput.tsx';
import type { ProductQuickPreset } from '../lib/team-product-quick-presets.ts';
import TaskManagementGroups, { type TaskRenderMeta } from './TaskManagementGroups.tsx';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger,
  TweetUrlQuickTrigger,
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import type { AppearanceScene } from '../lib/appearance.ts';
import { activePortalSecondaryFilters, blankProduct, initialPortalPriority, isPortalSheetOpen, MOBILE_PORTAL_MEDIA_QUERY, nextPortalAddDraft, resolvePortalScene } from '../lib/customer-portal-mobile.ts';
import { MobilePortalFilters, MobilePortalStream, MobilePortalSummary, MobilePortalThumbBar } from './CustomerPortalMobileShell.tsx';
import { MobileBottomSheet, useMobileSheetHost } from './MobileBottomSheet.tsx';
import { PortalIdentityPinDialog, PortalIntakeWelcomeBanner } from './PortalIdentityPinSheet.tsx';
import './customer-portal.css';
import './customer-portal-mobile.css';

type Phase = 'loading' | 'ready' | 'invalid' | 'unavailable';
type StatusFilter = 'all' | 'pending' | 'pending_allocation' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
type TaskStatus = Exclude<StatusFilter, 'all'>;
type AddTarget = { day?: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string; aiExpanded?: boolean };
type Panel =
  | { kind: 'none' }
  | { kind: 'task'; taskId: string }
  | { kind: 'booth'; taskId: string }
  | ({ kind: 'add'; key: number } & AddTarget);
type PendingSwitch = { label: string; run: () => void };
type Notice = { tone: 'ok' | 'warn' | 'danger'; text: string };
type EditFields = {
  itemName: string; quantity: string; reference: string; max: string; priority: DemandPriority; note: string;
  demandImages: string[];
};
type FieldKey = keyof EditFields;
type Choice = 'mine' | 'theirs';
const EMPTY_QUICK_PRESETS: readonly ProductQuickPreset[] = [];
type ProductDraft = PortalProductRow;
type LocalCatalogDraft = PortalCroppedImageDraft;
type EditSession = {
  base: CustomerPortalTask;
  fields: EditFields;
  conflict: boolean;
  showDiff: boolean;
  choices: Partial<Record<FieldKey, Choice>>;
  error: string;
  attempt?: { payload: string; id: string };
};
type PortalAddAttempt = {
  draftKey: string;
  payload: string;
  id: string;
  prepared?: PortalSubmissionPreparedResult;
};
type AddSession = {
  day: string | null;
  hallId: string;
  boothValue: string;
  boothId?: string;
  partnerId?: string;
  draftBoothName: string;
  draftBoothInfoUrl: string;
  pendingCatalogFiles: LocalCatalogDraft[];
  priority: DemandPriority | '';
  note: string;
  demandImages: string[];
  products: ProductDraft[];
  nextId: number;
  error: string;
  submitting: boolean;
  feedback?: string;
  attempt?: PortalAddAttempt;
};

type BoothPriorityUpdateResult = { eventBoothId: string; eventDay: string | null; priority: DemandPriority;
  updatedTaskVersions: Record<string, string>; revision: string };
type PortalActions = {
  edit: (patch: CustomerPortalEditPatch, opId: string, signal: AbortSignal) => Promise<CustomerPortalEditResult>;
  add: (draft: CustomerPortalAddDraft, opId: string, signal: AbortSignal) => Promise<CustomerPortalAddResult>;
  updateBoothPriority: (input: CustomerPortalBoothPriorityInput, signal: AbortSignal) => Promise<BoothPriorityUpdateResult>;
  uploadDemandImage: (file: File, scope: CustomerPortalDemandImageUploadScope, signal: AbortSignal, options?: { hd?: boolean }) => Promise<CustomerPortalDemandImageUploadResult>;
  discardDemandImages: (paths: readonly string[]) => void;
  getEditDraft: (taskId: string) => DemandImageDraft;
  signedUrls: ReadonlyMap<string, SignedDemandImageEntry>;
  failedImagePaths: ReadonlySet<string>;
  onImageError: (path: string) => void;
  onRetryImage: (path: string) => void;
  onOpenPreview: (title: string, items: readonly PortalImagePreviewItem[], index: number) => void;
  reportError: (cause: unknown) => string;
  reload: () => void;
};

const INVALID_MESSAGE = '此分享链接无效、已过期或已被主办团队撤销。';
const noDay = 'undated';
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const expiryPartsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });

const statusLabels: Record<TaskStatus, string> = {
  pending: '待执行', pending_allocation: '待分配', purchased: '已买到', partial: '少货', unavailable: '无货', cancelled: '已取消',
};
const baseStatusFilters: readonly [StatusFilter, string][] = [
  ['all', '全部'], ['pending', statusLabels.pending], ['purchased', statusLabels.purchased],
  ['partial', statusLabels.partial], ['unavailable', statusLabels.unavailable], ['cancelled', statusLabels.cancelled],
];
const statusFiltersWithAllocation: readonly [StatusFilter, string][] = [
  ['all', '全部'], ['pending', statusLabels.pending], ['pending_allocation', statusLabels.pending_allocation],
  ['purchased', statusLabels.purchased], ['partial', statusLabels.partial],
  ['unavailable', statusLabels.unavailable], ['cancelled', statusLabels.cancelled],
];
const executionLabels: Record<CustomerPortalTask['executionStatus'], string> = {
  assigned: '等待前往', en_route: '前往中', queuing: '排队中', buying: '购买中', done: '已完成',
};
const fieldLabels: Record<FieldKey, string> = {
  itemName: '商品名称', quantity: '需求数量', reference: '参考单价', max: '单价上限', priority: '优先级', note: '备注',
  demandImages: '需求附图',
};
const fieldKeys: readonly FieldKey[] = ['itemName', 'quantity', 'reference', 'max', 'priority', 'note', 'demandImages'];
const MAX_PRODUCTS = 50;
const SIGN_BATCH_SIZE = 50;
const DISCARD_BATCH_SIZE = 20;

function demandPreviewItems(paths: readonly string[]): PortalImagePreviewItem[] {
  return paths.map((path, i) => ({ key: path, kind: 'demand', path, alt: `需求附图 ${i + 1}` }));
}

function revokeLocalImages(images: readonly PortalCroppedImageDraft[] | undefined) {
  if (!images) return;
  for (const image of images) {
    try { URL.revokeObjectURL(image.previewUrl); } catch { /* ignore */ }
  }
}

function revokeAddSessionUrls(session: AddSession | undefined) {
  if (!session) return;
  revokeLocalImages(session.pendingCatalogFiles);
  for (const product of session.products) revokeLocalImages(product.croppedImages);
}

function clearAddSessionsWithRevoke(sessions: Map<number, AddSession>) {
  for (const session of sessions.values()) revokeAddSessionUrls(session);
  sessions.clear();
}

function discardPathsFor(client: ReturnType<typeof getCustomerPortalAnonClient>, token: ReturnType<typeof parseCustomerPortalHash>,
  paths: readonly string[]) {
  if (!client || !token) return;
  for (let i = 0; i < paths.length; i += DISCARD_BATCH_SIZE) {
    void discardCustomerPortalDemandImages(client, token, paths.slice(i, i + DISCARD_BATCH_SIZE)).catch(() => undefined);
  }
}

function imageExpiryMs(expiresAt: string) {
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) ? parsed : Date.now() + 5 * 60_000;
}

function money(value: number | bigint | null | undefined): string {
  return value == null ? '—' : yen.format(value);
}

function dayLabel(day: string | null | undefined, days: readonly string[]): string {
  if (!day) return '未指定日期';
  const index = days.indexOf(day);
  return index < 0 ? day : `第 ${index + 1} 天 · ${dateFormat.format(new Date(`${day}T12:00:00+09:00`))}`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? timeFormat.format(parsed) : '—';
}

/** Link expiry in Asia/Tokyo as strict `YYYY-MM-DD HH:MM`; null for missing or invalid input. */
export function formatPortalExpiryTokyo(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of expiryPartsFormat.formatToParts(parsed)) parts[part.type] = part.value;
  const { year, month, day, minute } = parts;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  if (!year || !month || !day || !hour || !minute) return null;
  return `${year}-${month}-${day} ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}

function normalizeDigits(value: string): string {
  return value.normalize('NFKC').replace(/[,\s，]/gu, '').replace(/^[¥]/u, '');
}

function parseAmount(value: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number | null {
  const text = normalizeDigits(value);
  if (!text) return null;
  if (!/^\d+$/u.test(text)) throw new Error(`${label}请填写整数。`);
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label}须介于 ${min.toLocaleString('ja-JP')} 至 ${max.toLocaleString('ja-JP')} 之间。`);
  }
  return parsed;
}

function softAmount(value: string): number | null {
  try { return parseAmount(value, '', 0); } catch { return null; }
}

function taskStatus(task: ManagedTask, info?: CustomerPortalTask): TaskStatus {
  const base = managedTaskStatus(task) as TaskStatus;
  if (base === 'pending' && info?.pendingAllocation) return 'pending_allocation';
  return base;
}

function fieldsOf(task: CustomerPortalTask): EditFields {
  return {
    itemName: task.itemName,
    quantity: String(task.quantityRequested),
    reference: task.referenceUnitPriceMinor == null ? '' : String(task.referenceUnitPriceMinor),
    max: task.maxUnitPriceMinor == null ? '' : String(task.maxUnitPriceMinor),
    priority: task.priority,
    note: task.note ?? '',
    demandImages: [...task.demandImages],
  };
}

function comparable(key: FieldKey, value: string): string {
  if (key === 'quantity' || key === 'reference' || key === 'max') return normalizeDigits(value);
  return value.trim();
}

function sameField(key: FieldKey, a: EditFields, b: EditFields): boolean {
  if (key === 'demandImages') return sameCustomerPortalDemandImages(a.demandImages, b.demandImages);
  return comparable(key, a[key]) === comparable(key, b[key]);
}

function displayField(key: FieldKey, fields: EditFields): string {
  if (key === 'demandImages') return fields.demandImages.length ? `已附 ${fields.demandImages.length} 张` : '未附图片';
  if (key === 'priority') return priorityLabels[fields.priority];
  const value = fields[key];
  if (key === 'reference' || key === 'max') {
    const amount = softAmount(value);
    return amount == null ? '未填写' : money(amount);
  }
  return value.trim() || (key === 'note' ? '无备注' : '—');
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);
  return matches;
}

function fieldModeOf(key: FieldKey, policy: CustomerPortalFieldPolicy): CustomerPortalFieldMode {
  switch (key) {
    case 'itemName':
    case 'quantity':
      return 'required';
    case 'reference':
      return policy.referenceUnitPriceMinor;
    case 'max':
      return policy.maxUnitPriceMinor;
    case 'priority':
      return policy.priority;
    case 'note':
      return policy.note;
    case 'demandImages':
      return 'optional';
  }
}

function noticeKeyOf(linkId: string, notice: CustomerPortalActiveNotice): string {
  return `${linkId}:${notice.version}:${notice.contentHash}`;
}

/* --------------------------------------------------------------------------
   Shared pricing block — ref-price (with embedded + toggle) + quantity,
   expandable max-price row. Used by TaskEditor and AddDemandForm.
   -------------------------------------------------------------------------- */

function PortalPricingBlock({ refMode, maxMode, quantityValue, onQuantityChange,
  refValue, onRefChange, maxValue, onMaxChange, capWarning, optionalPlaceholder }: {
  refMode: CustomerPortalFieldMode;
  maxMode: CustomerPortalFieldMode;
  quantityValue: string; onQuantityChange: (value: string) => void;
  refValue: string; onRefChange: (value: string) => void;
  maxValue: string; onMaxChange: (value: string) => void;
  capWarning: boolean;
  optionalPlaceholder: string;
}) {
  const showRef = refMode !== 'hidden';
  const showMax = maxMode !== 'hidden';
  const maxInput = useRef<HTMLInputElement>(null);
  const [capOpen, setCapOpen] = useState(() => showMax && (
    Boolean(normalizeDigits(maxValue)) || maxMode === 'required'
  ));
  // Auto-expand on external signals (policy flip to required, or cap-warning surfaces) —
  // deliberately omit maxValue so an explicit user-collapse is not undone by stored input.
  useEffect(() => {
    if (!showMax) return;
    if (maxMode === 'required' || capWarning) setCapOpen(true);
  }, [showMax, maxMode, capWarning]);

  function toggleCap() {
    const next = !capOpen;
    setCapOpen(next);
    if (next) window.requestAnimationFrame(() => maxInput.current?.focus({ preventScroll: true }));
  }

  const showMaxDirectly = !showRef && showMax;
  const showExpandable = showRef && showMax;
  const requirePlaceholder = '必填';

  const quantityField = <label className="customer-portal-detail__field">
    <span>{fieldLabels.quantity}<span className="customer-portal-detail__req" aria-hidden="true">*</span></span>
    <input value={quantityValue} inputMode="numeric" pattern="[0-9]*" required
      onChange={event => onQuantityChange(event.currentTarget.value)} />
  </label>;

  return <div className="customer-portal-detail__pricing">
    <div className="customer-portal-detail__pricing-row">
      {showRef ? <label className="customer-portal-detail__field">
        <span>
          {fieldLabels.reference}（日元）
          {refMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </span>
        <div className="customer-portal-detail__price-input">
          <input value={refValue} inputMode="numeric" pattern="[0-9]*"
            required={refMode === 'required'}
            placeholder={refMode === 'required' ? requirePlaceholder : optionalPlaceholder}
            onChange={event => onRefChange(event.currentTarget.value)} />
          {showMax && <button type="button" className="customer-portal-detail__cap-toggle"
            aria-expanded={capOpen} data-open={capOpen || undefined}
            aria-label={capOpen ? '收起单价上限' : '添加单价上限'}
            onClick={toggleCap}>
            <Plus size={14} aria-hidden="true" />
          </button>}
        </div>
      </label> : showMaxDirectly ? <label className="customer-portal-detail__field">
        <span>
          {fieldLabels.max}（日元）
          {maxMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </span>
        <input value={maxValue} inputMode="numeric" pattern="[0-9]*"
          required={maxMode === 'required'}
          placeholder={maxMode === 'required' ? requirePlaceholder : optionalPlaceholder}
          aria-invalid={capWarning || undefined}
          onChange={event => onMaxChange(event.currentTarget.value)} />
      </label> : null}
      {quantityField}
    </div>
    {showExpandable && <div className="customer-portal-detail__pricing-expand" data-open={capOpen || undefined}
      aria-hidden={!capOpen}>
      <div>
        <label className="customer-portal-detail__field">
          <span>
            {fieldLabels.max}（日元）
            {maxMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
          </span>
          <input ref={maxInput} value={maxValue} inputMode="numeric" pattern="[0-9]*"
            required={maxMode === 'required'}
            placeholder={maxMode === 'required' ? requirePlaceholder : optionalPlaceholder}
            aria-invalid={capWarning || undefined}
            tabIndex={capOpen ? undefined : -1}
            onChange={event => onMaxChange(event.currentTarget.value)} />
        </label>
      </div>
    </div>}
  </div>;
}

/* --------------------------------------------------------------------------
   Small presentational pieces
   -------------------------------------------------------------------------- */

function LockReasonPopover({ scene: portalScene, reason, itemName }: { scene: AppearanceScene; reason: CustomerPortalLockReason | null; itemName: string }) {
  const label = portalLockReasonLabel(reason) || '该需求当前已锁定，暂不可修改';
  return <Popover>
    <PopoverTrigger className="customer-portal__lock-trigger" aria-label={`查看锁定原因：${itemName}`} title="查看锁定原因">
      <Lock size={14} aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent scene={portalScene} side="top" align="end" className="max-w-[260px]">
      <PopoverTitle>暂不可修改</PopoverTitle>
      <PopoverDescription>{label}</PopoverDescription>
    </PopoverContent>
  </Popover>;
}

function ImageStrip({ images, label }: { images: readonly CustomerPortalExternalImage[]; label: string }) {
  if (!images.length) return null;
  return <section className="customer-portal-detail__section" aria-label={label}>
    <h3>{label}</h3>
    <div className="customer-portal-detail__images">
      {images.map((image, index) => <a key={image.url} href={image.url} target="_blank" rel="noopener noreferrer"
        referrerPolicy="no-referrer" className="customer-portal-detail__image" aria-label={`在新窗口打开${label} ${index + 1}`}>
        <img src={image.url} alt={`${label} ${index + 1}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
      </a>)}
    </div>
  </section>;
}

function BoothInfoLink({ url, label }: { url: string | null | undefined; label: string }) {
  if (!url) return null;
  return <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="customer-portal-detail__circle-link">
    <span>{label}</span><ExternalLink size={12} aria-hidden="true" />
  </a>;
}

function WithdrawDialog({ scene: portalScene, task, open, onOpenChange, onConfirm }: {
  scene: AppearanceScene;
  task?: CustomerPortalTask;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (task: CustomerPortalTask) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) setError(''); }, [open]);

  async function confirm() {
    if (!task || busy) return;
    setBusy(true);
    setError('');
    const message = await onConfirm(task);
    setBusy(false);
    if (message === null) onOpenChange(false);
    else setError(message);
  }

  return <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
    <DialogContent size="sm" scene={portalScene} closeLabel="取消撤回">
      <DialogHeader>
        <DialogTitle>撤回这项需求？</DialogTitle>
        <DialogDescription>
          撤回后，主办团队将不再为你购买「{task?.itemName ?? '该商品'}」。此操作无法恢复，如需再次提交，请重新新增需求。
        </DialogDescription>
      </DialogHeader>
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" size="md" scene={portalScene} disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
        <Button variant="danger" size="md" scene={portalScene} loading={busy} onClick={() => void confirm()}>
          <Undo2 size={14} aria-hidden="true" />撤回需求
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/* --------------------------------------------------------------------------
   Task editor (editable links, unlocked tasks only)
   -------------------------------------------------------------------------- */

function TaskEditor({ scene: portalScene, task, existingProducts, productQuickPresets, draft, fieldPolicy, priorityMode, allowedPriorities, sessions, actions, onSaved, onDirtyChange }: {
  scene: AppearanceScene;
  task: CustomerPortalTask;
  existingProducts: readonly BoothExistingProduct[];
  productQuickPresets: readonly ProductQuickPreset[];
  draft: DemandImageDraft;
  fieldPolicy: CustomerPortalFieldPolicy;
  priorityMode: EventPriorityMode;
  allowedPriorities: readonly DemandPriority[];
  sessions: MutableRefObject<Map<string, EditSession>>;
  actions: PortalActions;
  onSaved: (taskId: string, message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const savedSession = sessions.current.get(task.taskId);
  const [base, setBase] = useState(() => savedSession?.base ?? task);
  const [fields, setFields] = useState(() => savedSession?.fields ?? fieldsOf(task));
  const [conflict, setConflict] = useState(() => savedSession?.conflict ?? false);
  const [showDiff, setShowDiff] = useState(() => savedSession?.showDiff ?? false);
  const [choices, setChoices] = useState<Partial<Record<FieldKey, Choice>>>(() => savedSession?.choices ?? {});
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(() => savedSession?.error ?? '');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(savedSession?.attempt);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  const formId = useId();
  const baseFields = fieldsOf(base);
  const latestFields = fieldsOf(task);
  const priorityOff = priorityMode === 'off';
  const priorityFieldVisible = !priorityOff && fieldModeOf('priority', fieldPolicy) !== 'hidden' && allowedPriorities.length > 0;
  const visibleKeys = useMemo(() => fieldKeys.filter(key => {
    if (key === 'priority') return priorityFieldVisible;
    return fieldModeOf(key, fieldPolicy) !== 'hidden';
  }), [fieldPolicy, priorityFieldVisible]);
  const showRef = fieldModeOf('reference', fieldPolicy) !== 'hidden';
  const showMax = fieldModeOf('max', fieldPolicy) !== 'hidden';
  const showPriority = priorityFieldVisible;
  const legacyPriority = priorityFieldVisible && !allowedPriorities.includes(fields.priority) ? fields.priority : null;
  const showNote = fieldModeOf('note', fieldPolicy) !== 'hidden';
  const hasHiddenField = visibleKeys.length !== fieldKeys.length;
  const dirty = visibleKeys.some(key => !sameField(key, fields, baseFields));
  const versionDrift = task.taskVersion !== base.taskVersion;
  const diffKeys = visibleKeys.filter(key => !sameField(key, fields, latestFields));
  const capWarning = (() => {
    if (!showRef || !showMax) return false;
    const reference = softAmount(fields.reference);
    const cap = softAmount(fields.max);
    return reference != null && cap != null && cap < reference;
  })();

  function setAttempt(next: { payload: string; id: string } | undefined) {
    attempt.current = next;
    const current = sessions.current.get(task.taskId);
    if (current) current.attempt = next;
  }

  useEffect(() => {
    sessions.current.set(task.taskId, {
      base,
      fields,
      conflict,
      showDiff,
      choices,
      error,
      attempt: attempt.current,
    });
  }, [sessions, task.taskId, base, fields, conflict, showDiff, choices, error]);

  useEffect(() => { dirtyReporter.current(dirty); }, [dirty]);
  // 跨 959px 桌面／行动切换时仅卸载布局外壳而不清空 dirty；未保存状态由页面层在真正切换或关闭面板时统一归零。
  useEffect(() => () => {
    request.current?.abort();
  }, []);

  useEffect(() => {
    if (task.taskVersion === base.taskVersion) return;
    // 保存成功后本地基准已是新版本；重新读取完成前收到的旧快照不应把基准倒退。
    if (BigInt(task.taskVersion) < BigInt(base.taskVersion)) return;
    if (!dirty) {
      draft.retain();
      setBase(task);
      setFields(fieldsOf(task));
      setConflict(false);
      setShowDiff(false);
      return;
    }
    setConflict(true);
  }, [task, base, dirty, draft]);

  function update<K extends Exclude<FieldKey, 'demandImages'>>(key: K, value: EditFields[K]) {
    setFields(previous => ({ ...previous, [key]: value }));
    setError('');
  }

  function acceptLatest() {
    draft.retain();
    setBase(task);
    setFields(fieldsOf(task));
    setConflict(false);
    setShowDiff(false);
    setChoices({});
    setError('');
  }

  function applyChoices() {
    const merged = { ...fields, demandImages: [...fields.demandImages] };
    for (const key of fieldKeys) {
      const hidden = fieldModeOf(key, fieldPolicy) === 'hidden';
      const choice = choices[key] ?? (sameField(key, fields, baseFields) ? 'theirs' : 'mine');
      if (!hidden && (!diffKeys.includes(key) || choice !== 'theirs')) continue;
      if (key === 'demandImages') merged.demandImages = [...latestFields.demandImages];
      else if (key === 'priority') merged.priority = latestFields.priority;
      else merged[key] = latestFields[key];
    }
    draft.retain(merged.demandImages);
    setBase(task);
    setFields(merged);
    setConflict(false);
    setShowDiff(false);
    setChoices({});
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || uploading || conflict || submitting.current) return;
    setError('');
    let patch: CustomerPortalEditPatch;
    let next: CustomerPortalTask;
    try {
      const itemName = fields.itemName.trim();
      if (!itemName) throw new Error('请填写必填项「商品名称」。');
      const minQuantity = base.quantityRequested === 0 ? 0 : 1;
      const quantity = parseAmount(fields.quantity, '需求数量', minQuantity, 1_000_000);
      if (quantity == null) throw new Error('请填写必填项「需求数量」。');
      if (quantity === 0 && quantity !== base.quantityRequested) {
        throw new Error('需求数量须介于 1 至 1,000,000 之间。');
      }
      if (fieldPolicy.referenceUnitPriceMinor === 'required' && !normalizeDigits(fields.reference)) {
        throw new Error('请填写必填项「参考单价」。');
      }
      if (fieldPolicy.maxUnitPriceMinor === 'required' && !normalizeDigits(fields.max)) {
        throw new Error('请填写必填项「单价上限」。');
      }
      if (showPriority && fieldPolicy.priority === 'required'
        && (!fields.priority || (fields.priority !== base.priority && !allowedPriorities.includes(fields.priority)))) {
        throw new Error('请选择必填项「优先级」。');
      }
      if (fieldPolicy.note === 'required' && !fields.note.trim()) {
        throw new Error('请填写必填项「备注」。');
      }
      const reference = showRef ? parseAmount(fields.reference, '参考单价', 0) : base.referenceUnitPriceMinor;
      const max = showMax ? parseAmount(fields.max, '单价上限', 0) : base.maxUnitPriceMinor;
      const priorityValue = showPriority ? (fields.priority as DemandPriority) : base.priority;
      const note = showNote ? (fields.note.trim() ? fields.note : null) : base.note;
      const baseNote = base.note?.trim() ? base.note : null;
      patch = { taskId: base.taskId, expectedVersion: base.taskVersion };
      if (itemName !== base.itemName) patch.itemName = itemName;
      if (quantity !== base.quantityRequested) patch.quantityRequested = quantity;
      if (showRef && reference !== base.referenceUnitPriceMinor) patch.referenceUnitPriceMinor = reference;
      if (showMax && max !== base.maxUnitPriceMinor) patch.maxUnitPriceMinor = max;
      if (showPriority && priorityValue !== base.priority) patch.priority = priorityValue;
      if (showNote && note !== baseNote) patch.note = note;
      if (!sameCustomerPortalDemandImages(fields.demandImages, base.demandImages)) patch.demandImages = [...fields.demandImages];
      if (Object.keys(patch).length === 2) throw new Error('没有需要保存的修改。');
      next = {
        ...base, itemName, quantityRequested: quantity, referenceUnitPriceMinor: reference, maxUnitPriceMinor: max,
        priority: priorityValue, note, demandImages: [...fields.demandImages],
      };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '请核对输入内容。');
      return;
    }
    const payload = JSON.stringify(patch);
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    setAttempt({ payload, id });
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await actions.edit(patch, id, controller.signal);
      const detached = base.demandImages.filter(path => !next.demandImages.includes(path));
      draft.commit(next.demandImages);
      draft.retain();
      if (detached.length > 0) actions.discardDemandImages(detached);
      if (controller.signal.aborted) return;
      setAttempt(undefined);
      const saved = { ...next, taskVersion: result.taskVersion };
      setBase(saved);
      setFields(fieldsOf(saved));
      onSaved(result.taskId, `「${saved.itemName}」的修改已保存。`);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        setAttempt(undefined);
        setConflict(true);
        actions.reload();
        return;
      }
      if (
        cause instanceof CustomerPortalPolicyError ||
        cause instanceof CustomerPortalLockedError ||
        cause instanceof CustomerPortalAccessError ||
        cause instanceof CustomerPortalReadOnlyError
      ) {
        setAttempt(undefined);
      }
      setError(actions.reportError(cause));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="customer-portal-detail__form" onSubmit={submit} aria-labelledby={`${formId}-title`} noValidate>
    <h3 id={`${formId}-title`}>修改需求</h3>
    {conflict && <section className="customer-portal-detail__conflict" role="group" aria-label="冲突恢复">
      <div className="customer-portal-detail__conflict-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <div>
          <strong>现场或主办团队刚刚更新了这项需求</strong>
          <p>你的修改仍保留在下方。请先查看最新内容，再决定保留哪一方。</p>
        </div>
      </div>
      {versionDrift ? <div className="customer-portal-detail__conflict-actions">
        <Button variant="tonal" size="sm" scene={portalScene} aria-expanded={showDiff} onClick={() => setShowDiff(value => !value)}>
          {showDiff ? '收起差异' : '查看差异'}
        </Button>
        <Button variant="secondary" size="sm" scene={portalScene} disabled={uploading} onClick={acceptLatest}>载入最新状态</Button>
      </div> : <div className="customer-portal-detail__conflict-actions">
        <span className="customer-portal-detail__hint" role="status">正在载入最新状态…</span>
        <Button variant="ghost" size="sm" scene={portalScene} onClick={actions.reload}><RotateCw size={13} aria-hidden="true" />重新载入</Button>
      </div>}
      {showDiff && versionDrift && <div className="customer-portal-detail__diff">
        {diffKeys.length === 0 ? <p className="customer-portal-detail__hint">最新内容与你的修改一致，可直接继续。</p>
          : <ul>
            {diffKeys.map(key => {
              const choice = choices[key] ?? (sameField(key, fields, baseFields) ? 'theirs' : 'mine');
              return <li key={key}>
                <span className="customer-portal-detail__diff-label">{fieldLabels[key]}</span>
                <div className="customer-portal-detail__diff-values">
                  {(['mine', 'theirs'] as const).map(side => {
                    const values = side === 'mine' ? fields : latestFields;
                    const label = side === 'mine' ? '我的修改' : '最新内容';
                    return <div key={side} data-side={side} data-chosen={choice === side || undefined}>
                      <small>{label}</small>
                      <span>{displayField(key, values)}</span>
                      {key === 'demandImages' && <PortalDemandImages images={values.demandImages}
                        labelPrefix={`${label}的需求附图`} signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths}
                        onImageError={actions.onImageError} onRetry={actions.onRetryImage}
                        onPreview={index => actions.onOpenPreview(`${task.itemName} · ${label}`, demandPreviewItems(values.demandImages), index)} />}
                    </div>;
                  })}
                </div>
                <SegmentedControl<Choice> aria-label={`${fieldLabels[key]}保留哪一方`} size="sm" scene={portalScene} value={choice}
                  onValueChange={value => setChoices(previous => ({ ...previous, [key]: value }))}>
                  <SegmentedControlItem value="mine">保留我的</SegmentedControlItem>
                  <SegmentedControlItem value="theirs">采用最新</SegmentedControlItem>
                </SegmentedControl>
              </li>;
            })}
          </ul>}
        <Button variant="primary" size="sm" scene={portalScene} disabled={uploading} onClick={applyChoices}>按所选内容继续编辑</Button>
      </div>}
    </section>}
    {hasHiddenField && <p className="customer-portal-detail__hint" role="status">
      部分字段由主办团队统一维护，此处仅显示允许编辑的项目。
    </p>}
    <div className="customer-portal-detail__field">
      <div className="customer-portal-detail__field-head">
        <label htmlFor={`${formId}-item-name`}>{fieldLabels.itemName}<span className="customer-portal-detail__req" aria-hidden="true">*</span></label>
        {productQuickPresets.length > 0 && (
          <ProductQuickPresetBar
            value={fields.itemName}
            presets={productQuickPresets}
            onChange={value => update('itemName', value)}
            disabled={busy}
            canManage={false}
            scene={portalScene}
            compact={portalScene === 'crisp'}
            maxLength={300}
          />
        )}
      </div>
      <BoothProductNameCombobox
        id={`${formId}-item-name`}
        value={fields.itemName}
        products={existingProducts}
        hideReferencePrice={!showRef}
        placeholder="输入或选择商品名"
        maxLength={300}
        required
        disabled={busy}
        onChange={value => update('itemName', value)}
        onSelectProduct={product => {
          setFields(previous => ({
            ...previous,
            itemName: product.name,
            ...(showRef && product.referenceUnitPriceMinor != null ? { reference: String(product.referenceUnitPriceMinor) } : {}),
          }));
          setError('');
        }}
      />
    </div>
    <PortalPricingBlock refMode={fieldPolicy.referenceUnitPriceMinor} maxMode={fieldPolicy.maxUnitPriceMinor}
      quantityValue={fields.quantity} onQuantityChange={value => update('quantity', value)}
      refValue={fields.reference} onRefChange={value => update('reference', value)}
      maxValue={fields.max} onMaxChange={value => update('max', value)}
      capWarning={capWarning} optionalPlaceholder="未填写" />
    {capWarning && <p className="customer-portal-detail__warn" role="status">单价上限低于参考单价，请确认。</p>}
    {showPriority && <fieldset className="customer-portal-detail__radio-group">
      <legend>
        {fieldLabels.priority}
        {fieldPolicy.priority === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
      </legend>
      {allowedPriorities.map(value => <label key={value} data-tier={value} data-checked={fields.priority === value || undefined}>
        <input type="radio" name={`${formId}-priority`} value={value} checked={fields.priority === value}
          onChange={() => update('priority', value)} />
        <span>{priorityLabels[value]}</span>
      </label>)}
      {legacyPriority && <p className="customer-portal-detail__hint" role="status">
        当前为「{priorityLabels[legacyPriority]}」（已停用此档位，可改选以下档位）
      </p>}
    </fieldset>}
    <PortalDemandImageField idPrefix={formId} showNote={showNote} noteRequired={fieldPolicy.note === 'required'}
      noteValue={fields.note} onNoteChange={value => update('note', value)}
      notePlaceholder={fieldPolicy.note === 'required' ? '必填：给主办团队的补充说明；粘贴或拖入的图片会加入需求附图' : '给主办团队的补充说明；粘贴或拖入的图片会加入需求附图'}
      images={fields.demandImages} onImagesChange={updater => {
        setFields(prev => ({ ...prev, demandImages: updater(prev.demandImages) }));
        setError('');
      }}
      draft={draft} scope={{ mode: 'edit', taskId: base.taskId }} upload={actions.uploadDemandImage}
      discard={actions.discardDemandImages} reportError={actions.reportError} signedUrls={actions.signedUrls}
      failedPaths={actions.failedImagePaths} onImageError={actions.onImageError} onRetry={actions.onRetryImage}
      onPreview={index => actions.onOpenPreview(task.itemName, demandPreviewItems(fields.demandImages), index)}
      onUploadingChange={setUploading} disabled={busy} />
    {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
    <div className="customer-portal-detail__actions">
      <Button variant="ghost" size="md" scene={portalScene} disabled={!dirty || busy || uploading} onClick={acceptLatest}>还原</Button>
      <Button type="submit" variant="primary" size="md" scene={portalScene} loading={busy} disabled={!dirty || busy || uploading || conflict}>
        {busy ? '正在保存…' : '保存修改'}
      </Button>
    </div>
  </form>;
}

/* --------------------------------------------------------------------------
   Task detail (view + optional editor)
   -------------------------------------------------------------------------- */

function TaskDetail({ scene: portalScene, compact, task, existingProducts, managed, portal, canEdit, canRemove, fieldPolicy, editSessions, actions, onClose, onOpenBooth, onSaved, onRequestWithdraw, onDirtyChange }: {
  scene: AppearanceScene;
  compact: boolean;
  task: CustomerPortalTask;
  existingProducts: readonly BoothExistingProduct[];
  managed: ManagedTask;
  portal: CustomerPortalInfo;
  canEdit: boolean;
  canRemove: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  editSessions: MutableRefObject<Map<string, EditSession>>;
  actions: PortalActions;
  onClose: () => void;
  onOpenBooth: () => void;
  onSaved: (taskId: string, message: string) => void;
  onRequestWithdraw: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const status = taskStatus(managed, task);
  const editable = canEdit && !task.locked;
  const purchase = task.purchase;
  const unit = task.unitLabel ? ` ${task.unitLabel}` : '';
  const requestImages = task.externalImages.filter(image => image.source === 'request');
  const boothImages = task.externalImages.filter(image => image.source === 'booth');
  const boothCode = task.boothCode;

  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        <button type="button" className="customer-portal-detail__booth-pill" onClick={onOpenBooth}
          aria-label={`查看摊位 ${boothCode || '未匹配摊位'} 的全部需求`}>
          <span className="ui-mono">{boothCode || '未匹配摊位'}</span>
          {task.joinedBoothCodes && <span className="customer-portal-detail__tag">合摊</span>}
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="customer-portal__status" data-status={status}>{statusLabels[status]}</span>
        {portal.priorityMode !== 'off' && task.priority !== 'normal' && <span className="customer-portal__priority" data-priority={task.priority}>{priorityLabels[task.priority]}</span>}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭需求详情" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header>
    <h2 className="customer-portal-detail__title">{task.itemName}</h2>
    {task.boothInfoUrl ? <BoothInfoLink url={task.boothInfoUrl} label={task.boothName || '摊位资讯链接'} />
      : task.boothName && <p className="customer-portal-detail__circle">{task.boothName}</p>}
    <p className="customer-portal-detail__location ui-num">
      {[dayLabel(task.eventDay, portal.days), task.venueName, task.hallName].filter(Boolean).join(' · ')}
    </p>

    <section className="customer-portal-detail__compare" aria-label="需求与现场结果对照">
      <div>
        <span>原需求</span>
        <strong className="ui-mono">{money(task.referenceUnitPriceMinor)} × {task.quantityRequested}{unit}</strong>
        <small className="ui-num">{task.maxUnitPriceMinor != null ? `单价上限 ${money(task.maxUnitPriceMinor)}` : '未设单价上限'}</small>
      </div>
      <ChevronRight size={16} aria-hidden="true" className="customer-portal-detail__compare-arrow" />
      <div>
        <span>现场结果</span>
        {purchase ? <>
          <strong className="ui-mono">{money(purchase.unitPriceMinor)} × {purchase.quantity}{unit}</strong>
          <small className="ui-num">{statusLabels[status]} · 实付 {money(purchase.amountMinor)} · {formatTime(purchase.recordedAt)}</small>
        </> : status === 'pending_allocation' ? <>
          <strong>{statusLabels.pending_allocation}</strong>
          <small>现场已购入此摊位商品，等待工作人员分配各客户件数。</small>
        </> : <>
          <strong>{task.provisional ? statusLabels[task.provisional] : executionLabels[task.executionStatus]}</strong>
          <small>{task.provisional ? '现场已初步标记，待最终记录' : '尚未记录购买结果'}</small>
        </>}
      </div>
    </section>

    {task.locked && <p className="customer-portal-detail__lock" role="status">
      <Lock size={14} aria-hidden="true" /><span>{portalLockReasonLabel(task.lockReason) || '该需求当前已锁定，暂不可修改'}</span>
    </p>}
    {(!editable || fieldPolicy.note === 'hidden') && task.note && <section className="customer-portal-detail__section" aria-label="备注">
      <h3>备注</h3>
      <p className="customer-portal-detail__note">{task.note}</p>
    </section>}
    <ImageStrip images={requestImages} label="商品图" />
    <ImageStrip images={boothImages} label="品书图" />
    {!editable && task.demandImages.length > 0 && <section className="customer-portal-detail__section" aria-label="需求附图">
      <h3>需求附图</h3>
      <PortalDemandImages images={task.demandImages} signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths}
        onImageError={actions.onImageError} onRetry={actions.onRetryImage}
        onPreview={index => actions.onOpenPreview(task.itemName, demandPreviewItems(task.demandImages), index)} />
    </section>}

    {editable && <TaskEditor scene={portalScene} key={task.taskId} task={task} existingProducts={existingProducts}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      draft={actions.getEditDraft(task.taskId)} fieldPolicy={fieldPolicy}
      priorityMode={portal.priorityMode} allowedPriorities={portal.allowedPriorities}
      sessions={editSessions} actions={actions} onSaved={onSaved} onDirtyChange={onDirtyChange} />}
    {editable && canRemove && <div className="customer-portal-detail__withdraw">
      <div>
        <strong>不再需要这项商品？</strong>
        <p>尚未开始购买的需求可以撤回。</p>
      </div>
      <Button variant="danger" size="sm" scene={portalScene} onClick={onRequestWithdraw}>
        <Trash2 size={13} aria-hidden="true" />撤回需求
      </Button>
    </div>}
  </div>;
}

/* --------------------------------------------------------------------------
   Booth detail
   -------------------------------------------------------------------------- */

function BoothPrioritySection({ scene: portalScene, task, boothTasks, portal, canEdit, actions, onBoothPriorityUpdated }: {
  scene: AppearanceScene;
  task: CustomerPortalTask;
  boothTasks: readonly CustomerPortalTask[];
  portal: CustomerPortalInfo;
  canEdit: boolean;
  actions: PortalActions;
  onBoothPriorityUpdated: (message: string) => void;
}) {
  const allowedPriorities = portal.allowedPriorities;
  const editableTasks = useMemo(() => boothTasks.filter(item => !item.priorityLocked), [boothTasks]);
  const lockedCount = boothTasks.length - editableTasks.length;
  const [busy, setBusy] = useState<DemandPriority | null>(null);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const request = useRef<AbortController>(undefined);
  const pendingOpRef = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => { setError(''); setConflict(false); pendingOpRef.current = null; }, [task.eventBoothId, task.eventDay]);

  const priorityCounts = new Map<DemandPriority, number>();
  for (const item of boothTasks) priorityCounts.set(item.priority, (priorityCounts.get(item.priority) ?? 0) + 1);
  const uniquePriorities = [...priorityCounts.keys()];
  const currentPriority: DemandPriority | null = uniquePriorities.length === 1 ? uniquePriorities[0] : null;
  const mixed = uniquePriorities.length > 1;

  const interactive = canEdit && editableTasks.length > 0;

  async function choose(tier: DemandPriority) {
    if (!interactive || busy) return;
    setError('');
    setConflict(false);
    const expectedVersions = Object.fromEntries(editableTasks.map(item => [item.taskId, item.taskVersion]));
    const payloadKey = JSON.stringify([task.eventBoothId, task.eventDay ?? null, tier, expectedVersions]);
    const opId = pendingOpRef.current?.key === payloadKey ? pendingOpRef.current.id : operationId();
    pendingOpRef.current = { key: payloadKey, id: opId };
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(tier);
    try {
      await actions.updateBoothPriority({
        operationId: opId,
        eventBoothId: task.eventBoothId,
        eventDay: task.eventDay ?? null,
        priority: tier,
        expectedVersions,
      }, controller.signal);
      if (controller.signal.aborted) return;
      pendingOpRef.current = null;
      onBoothPriorityUpdated(`已将你在此摊位的优先级调整为「${priorityLabels[tier]}」。`);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        pendingOpRef.current = null;
        setConflict(true);
        actions.reload();
        return;
      }
      if (cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalAccessError
        || cause instanceof CustomerPortalPolicyError || cause instanceof CustomerPortalReadOnlyError) {
        pendingOpRef.current = null;
      }
      setError(actions.reportError(cause));
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const readOnlyLabel = !canEdit
    ? (portalLockReasonLabel(portal.writeLockReason) || '当前为只读模式')
    : editableTasks.length === 0
      ? '此摊位需求均已锁定，无法修改优先级'
      : '';

  return <section className="customer-portal-detail__section customer-portal-detail__booth-priority" aria-label="我在此摊位的优先级">
    <h3>我在此摊位的优先级</h3>
    <div className="customer-portal-detail__priority-pills" role="group" aria-label="选择此摊位优先级">
      {allowedPriorities.map(tier => {
        const active = currentPriority === tier;
        const loading = busy === tier;
        return <button key={tier} type="button" className="customer-portal-detail__priority-pill" data-tier={tier}
          data-active={active || undefined} data-busy={loading || undefined}
          aria-pressed={active} aria-label={`将此摊位优先级设为${priorityLabels[tier]}`}
          disabled={!interactive || busy !== null}
          onClick={() => void choose(tier)}>
          <span>{PRIORITY_SHORT_LABELS[tier]}</span>
          {loading && <RotateCw size={12} aria-hidden="true" data-spinning="true" />}
        </button>;
      })}
      {mixed && <span className="customer-portal-detail__priority-mixed" aria-label="当前此摊位需求含多个优先级">多档混合</span>}
    </div>
    {interactive ? <p className="customer-portal-detail__hint">
      仅调整你本人在此摊位名下未锁定需求的优先级，不影响摊位本身或其他客户。
      {lockedCount > 0 && ` 已锁定的 ${lockedCount} 项需求保持原样。`}
    </p> : <p className="customer-portal-detail__hint" role="status">
      {readOnlyLabel}
      {lockedCount > 0 && canEdit && ` · 已锁定的 ${lockedCount} 项需求无法修改`}
    </p>}
    {conflict && <p className="customer-portal-detail__warn" role="status">
      优先级或任务已更新，请核对最新状态后再试。
      <Button variant="ghost" size="sm" scene={portalScene} onClick={actions.reload}>
        <RotateCw size={13} aria-hidden="true" />重新载入
      </Button>
    </p>}
    {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
  </section>;
}

function BoothDetail({ scene: portalScene, compact, task, boothTasks, portal, canEdit, canAdd, actions, onClose, onOpenTask, onAdd, onBoothPriorityUpdated }: {
  scene: AppearanceScene;
  compact: boolean;
  task: CustomerPortalTask;
  boothTasks: readonly CustomerPortalTask[];
  portal: CustomerPortalInfo;
  canEdit: boolean;
  canAdd: boolean;
  actions: PortalActions;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onAdd?: () => void;
  onBoothPriorityUpdated: (message: string) => void;
}) {
  const images = [...new Map(boothTasks.flatMap(item => item.externalImages.filter(image => image.source === 'booth'))
    .map(image => [image.url, image] as const)).values()];
  const priorityFieldVisible = portal.supportsBoothPriority && portal.priorityMode !== 'off'
    && portal.fieldPolicy.priority !== 'hidden' && portal.allowedPriorities.length > 0;
  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    {(!compact || task.joinedBoothCodes?.length) ? <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        {!compact && <span className="customer-portal-detail__booth-code ui-mono">{task.boothCode || '未匹配摊位'}</span>}
        {task.joinedBoothCodes && <span className="customer-portal-detail__tag" title={task.joinedBoothCodes.join(' ＋ ')}>合摊</span>}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭摊位详情" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header> : null}
    <h2 className="customer-portal-detail__title">{task.boothName || '未登记社团名'}</h2>
    <BoothInfoLink url={task.boothInfoUrl} label="打开摊位资讯链接" />
    <p className="customer-portal-detail__location">{[task.venueName, task.hallName].filter(Boolean).join(' · ')}</p>
    {task.joinedBoothCodes && <p className="customer-portal-detail__hint ui-mono">合摊范围 {task.joinedBoothCodes.join(' ＋ ')}</p>}
    {priorityFieldVisible && boothTasks.length > 0 && <BoothPrioritySection scene={portalScene} task={task}
      boothTasks={boothTasks} portal={portal} canEdit={canEdit} actions={actions}
      onBoothPriorityUpdated={onBoothPriorityUpdated} />}
    <section className="customer-portal-detail__section" aria-label="此摊位的需求">
      <h3>此摊位的需求 · <span className="ui-num">{boothTasks.length}</span> 项</h3>
      <ul className="customer-portal-detail__items">
        {boothTasks.map(item => <li key={item.taskId}>
          <button type="button" className="customer-portal-detail__item-button" onClick={() => onOpenTask(item.taskId)}>
            <span>{item.itemName}</span>
            <span className="ui-mono">{money(item.referenceUnitPriceMinor)} × {item.quantityRequested}</span>
            {item.locked && <Lock size={12} aria-label="已锁定" />}
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>
    <ImageStrip images={images} label="品书图" />
    <p className="customer-portal-detail__hint">社团名、摊位链接与品书图由主办团队维护，此处仅供核对。</p>
    {canAdd && onAdd && <div className="customer-portal-detail__actions">
      <Button variant="primary" size="md" scene={portalScene} onClick={onAdd}><Plus size={14} aria-hidden="true" />为此摊位新增需求</Button>
    </div>}
  </div>;
}

/* --------------------------------------------------------------------------
   Add demand form (editable links only)
   -------------------------------------------------------------------------- */

function usePortalBoothInput(hall: CustomerPortalCatalogHall | undefined, initial: {
  code?: string; boothId?: string; partnerId?: string;
}) {
  const [value, setValue] = useState(initial.code ?? '');
  const [chosen, setChosen] = useState(() => initial.boothId
    ? { id: initial.boothId, partnerId: initial.partnerId } : undefined);
  const input = splitTaskEntryBoothInput(value);
  const index = hall && portalBoothIndex(hall.booths);
  const candidates = useMemo(() => index?.candidates(input.code, hall?.numbering), [index, input.code, hall?.numbering]);
  const pair = candidates?.joined;
  const joined = pair && (!chosen || (pair.left.id === chosen.id && (!chosen.partnerId || chosen.partnerId === pair.right.id)))
    ? pair : undefined;
  const booth = candidates?.joinedRequested ? joined?.left : chosen ? index?.byId(chosen.id) : candidates?.match;
  const code = joined?.code ?? booth?.code ?? input.code.trim();
  const occupied = joined ? [joined.left, joined.right].filter(half => half.hasIndependentTasks) : [];
  let locationError: string | undefined;
  if (candidates?.joinedRequested && !joined) locationError = '同一个双格内需要有两个相邻半摊，请核对摊位号。';
  else if (occupied.length) locationError = `${occupied.map(half => half.code).join('、')} 已有独立任务，无法合摊。`;
  else if (!joined && booth?.joinedBooth?.hasTasks) {
    locationError = `${booth.code} 已归入合摊 ${booth.joinedBooth.code}，请输入 ${booth.joinedBooth.code}。`;
  }
  return {
    value, code, booth, joined, locationError,
    hideOptions: candidates?.joinedRequested || Boolean(booth && input.suffix),
    suggestions: candidates?.suggestions.map(row => ({ key: row.id, label: row.code })) ?? [],
    change(next: string) {
      setValue(next);
      if (splitTaskEntryBoothInput(next).code !== input.code) setChosen(undefined);
    },
    choose(option: { key: string; label: string }) {
      setChosen({ id: option.key, partnerId: undefined });
      setValue(option.label + input.suffix);
    },
    confirm() {
      if (!booth) return;
      setChosen({ id: booth.id, partnerId: joined?.right.id });
      setValue(code);
    },
    reset(next = '') { setValue(next); setChosen(undefined); },
  };
}

function AddDemandForm({ scene: portalScene, compact, client, token, sessionKey, sessions, draft, transitioning, catalog, existingTasks, productQuickPresets, fieldPolicy, effectiveAi, priorityMode, allowedPriorities, frozenDays, days, target, actions, onClose, onAdded, onDirtyChange }: {
  scene: AppearanceScene;
  compact: boolean;
  client: ReturnType<typeof getCustomerPortalAnonClient>;
  token: ReturnType<typeof parseCustomerPortalHash>;
  sessionKey: number;
  draft: DemandImageDraft;
  sessions: MutableRefObject<Map<number, AddSession>>;
  transitioning: boolean;
  catalog: ReturnType<typeof portalCatalogIndex>;
  existingTasks?: readonly CustomerPortalTask[];
  productQuickPresets: readonly ProductQuickPreset[];
  fieldPolicy: CustomerPortalFieldPolicy;
  effectiveAi: EffectivePortalAiPolicy;
  priorityMode: EventPriorityMode;
  allowedPriorities: readonly DemandPriority[];
  frozenDays: readonly (string | null)[];
  days: readonly string[];
  target: AddTarget;
  actions: PortalActions;
  onClose: () => void;
  onAdded: (taskIds: readonly string[], message: string, options?: { keepOpen: boolean }) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const formId = useId();
  const savedSession = sessions.current.get(sessionKey);
  const shell = useRef<HTMLDivElement>(null);
  const mobileSheet = useMobileSheetHost(shell);
  const boothInput = useRef<HTMLDivElement>(null);
  const catalogFileInput = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState(savedSession?.feedback ?? '');
  const usableHalls = catalog.usable;
  const dayOptions = useMemo(() => [...catalog.byDay.keys()]
    .sort((a, b) => (a ?? '\uffff').localeCompare(b ?? '\uffff')), [catalog]);
  const targetLocation = target.boothId ? catalog.locate(target.boothId) : undefined;
  const initialHall = catalog.usableHall(target.hallId, target.day)
    ?? (targetLocation && catalog.usableHall(targetLocation.hall.id, targetLocation.hall.day));
  const [day, setDay] = useState<string | null>(() => savedSession ? savedSession.day
    : initialHall ? initialHall.day
      : target.day !== undefined && dayOptions.includes(target.day) ? target.day : dayOptions[0] ?? null);
  const halls = useMemo(() => [...(catalog.byDay.get(day) ?? [])]
    .sort((a, b) => nameOrder.compare(a.venueName, b.venueName) || nameOrder.compare(a.name, b.name)), [catalog, day]);
  const [hallId, setHallId] = useState(() => savedSession ? savedSession.hallId
    : initialHall?.id ?? (halls.length === 1 ? halls[0].id : ''));
  const hall = catalog.usableHall(hallId, day);
  const firstBooth = initialHall === targetLocation?.hall ? targetLocation?.booth : undefined;
  const field = usePortalBoothInput(hall, savedSession ? {
    code: savedSession.boothValue,
    boothId: savedSession.boothId,
    partnerId: savedSession.partnerId,
  } : {
    code: target.joinedBoothCode ?? firstBooth?.code,
    boothId: firstBooth?.id,
    partnerId: target.joinedBoothCode ? firstBooth?.joinedBooth?.boothIds[1] : undefined,
  });
  const priorityInitial = initialPortalPriority(fieldPolicy.priority, allowedPriorities);
  const [priority, setPriority] = useState<DemandPriority | ''>(() => savedSession?.priority ?? priorityInitial);
  const [note, setNote] = useState(() => savedSession?.note ?? '');
  const [demandImages, setDemandImages] = useState<string[]>(() => savedSession?.demandImages ?? []);
  const [draftBoothName, setDraftBoothName] = useState(() => savedSession?.draftBoothName ?? '');
  const [draftBoothInfoUrl, setDraftBoothInfoUrl] = useState(() => savedSession?.draftBoothInfoUrl ?? '');
  const [pendingCatalogFiles, setPendingCatalogFiles] = useState<LocalCatalogDraft[]>(() => savedSession?.pendingCatalogFiles ?? []);
  const [catalogFileError, setCatalogFileError] = useState('');
  const [aiInitialUrl, setAiInitialUrl] = useState<string | null>(null);
  const [aiAutoOpenKey, setAiAutoOpenKey] = useState(0);
  const [aiExpanded, setAiExpanded] = useState(() => Boolean(target.aiExpanded));
  const [aiHasDraft, setAiHasDraft] = useState(false);
  const [dismissedTriggerUrl, setDismissedTriggerUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [products, setProducts] = useState<ProductDraft[]>(() => savedSession?.products ?? [blankProduct(0)]);
  const [busy, setBusy] = useState(() => Boolean(savedSession?.submitting) || transitioning);
  const [error, setError] = useState(() => savedSession?.error ?? '');
  const nextId = useRef(savedSession?.nextId ?? 1);
  const submitting = useRef(Boolean(savedSession?.submitting) || transitioning);
  const locked = busy || transitioning;
  const formLocked = locked || uploading;
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<PortalAddAttempt>(savedSession?.attempt);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  const current = field.booth && catalog.locate(field.booth.id)?.booth;
  const selected = field.joined
    ? current?.joinedBooth?.boothIds.includes(field.joined.right.id) && current.joinedBooth.boothIds.includes(field.joined.left.id)
      ? current.joinedBooth : undefined
    : current;
  const showRef = fieldPolicy.referenceUnitPriceMinor !== 'hidden';
  const showMax = fieldPolicy.maxUnitPriceMinor !== 'hidden';
  const priorityOff = priorityMode === 'off';
  const showPriority = !priorityOff && fieldPolicy.priority !== 'hidden' && allowedPriorities.length > 0;
  const showNote = fieldPolicy.note !== 'hidden';
  const fillState = useMemo(() => computePortalFillIfEmptyState({
    selectedBooth: selected && !field.locationError ? {
      boothName: selected.boothName ?? null, boothInfoUrl: selected.boothInfoUrl ?? null,
      hasCatalogImages: Boolean(selected.hasCatalogImages),
    } : null,
    allowCatalogImageUpload: effectiveAi.allowCatalogImageUpload,
  }), [selected, field.locationError, effectiveAi.allowCatalogImageUpload]);
  const aiScope = useMemo<TweetAiAuthScope | null>(() => (
    effectiveAi.aiAutofillEnabled && client && token ? { kind: 'customer_portal', token } : null
  ), [effectiveAi.aiAutofillEnabled, client, token]);
  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    days: dayOptions,
    halls: usableHalls.map(item => ({
      id: item.id,
      day: item.day,
      name: item.name,
      venueName: item.venueName,
      canAdd: item.canAdd,
    })),
    resolveBoothState: (query: { eventDay: string | null; hallId: string | null; boothCode: string | null }) => {
      const portalCatalog = catalog.forAi(query.boothCode);
      return resolveCatalogBoothStateForAi(portalCatalog.halls, query, { portalCatalog });
    },
  }), [dayOptions, usableHalls, catalog]);
  const detectedQuickSourceUrl = useMemo(() => (
    detectPublicAutofillUrlFromInput(draftBoothInfoUrl)?.canonicalUrl
    ?? detectPublicAutofillUrlFromInput(draftBoothName)?.canonicalUrl
    ?? null
  ), [draftBoothInfoUrl, draftBoothName]);
  const quickTriggerUrl = aiScope && detectedQuickSourceUrl && detectedQuickSourceUrl !== dismissedTriggerUrl
    ? detectedQuickSourceUrl
    : null;
  useEffect(() => {
    if (!showPriority) return;
    if (fieldPolicy.priority === 'optional' && (priority === '' || !allowedPriorities.includes(priority))) {
      setPriority(defaultPriorityForAllowed(allowedPriorities));
    }
  }, [showPriority, fieldPolicy.priority, priority, allowedPriorities]);
  const priorityDirty = showPriority && priority !== priorityInitial;
  const noteDirty = showNote && Boolean(note.trim());
  const boothMetaDirty = Boolean(
    (fillState.canFillBoothName && draftBoothName.trim())
    || (fillState.canFillBoothInfoUrl && draftBoothInfoUrl.trim())
    || (fillState.canFillCatalogImages && pendingCatalogFiles.length > 0),
  );
  const dirty = products.length > 1 || priorityDirty || noteDirty || demandImages.length > 0 || boothMetaDirty
    || products.some(product => {
      if (product.name.trim()) return true;
      if (normalizeDigits(product.quantity) !== '1') return true;
      if (showRef && normalizeDigits(product.price)) return true;
      if (showMax && normalizeDigits(product.cap)) return true;
      if ((product.croppedImages?.length ?? 0) > 0) return true;
      return false;
    });

  function setAttempt(next: PortalAddAttempt | undefined) {
    attempt.current = next;
    const current = sessions.current.get(sessionKey);
    if (current) current.attempt = next;
  }

  function setSessionSubmitting(next: boolean) {
    submitting.current = next;
    const current = sessions.current.get(sessionKey);
    if (current) current.submitting = next;
  }

  const boothValue = field.value;
  const selectedBoothId = field.booth?.id;
  const selectedPartnerId = field.joined?.right.id;
  useEffect(() => {
    sessions.current.set(sessionKey, {
      day,
      hallId,
      boothValue,
      feedback,
      boothId: selectedBoothId,
      partnerId: selectedPartnerId,
      draftBoothName,
      draftBoothInfoUrl,
      pendingCatalogFiles,
      priority,
      note,
      demandImages,
      products,
      nextId: nextId.current,
      error,
      submitting: submitting.current || transitioning,
      attempt: attempt.current,
    });
  }, [sessions, sessionKey, day, hallId, boothValue, selectedBoothId, selectedPartnerId, draftBoothName, draftBoothInfoUrl, pendingCatalogFiles, priority, note, products, demandImages, error, feedback, transitioning]);

  useEffect(() => { dirtyReporter.current(dirty); }, [dirty]);
  useEffect(() => () => {
    request.current?.abort();
  }, []);

  function clearPendingBoothMetadata() {
    revokeLocalImages(pendingCatalogFiles);
    setDraftBoothName('');
    setDraftBoothInfoUrl('');
    setPendingCatalogFiles([]);
    setCatalogFileError('');
  }

  function selectDay(value: string) {
    const next = value === noDay ? null : value;
    if (next === day) return;
    const nextHalls = catalog.byDay.get(next) ?? [];
    setDay(next);
    setHallId(nextHalls.length === 1 ? nextHalls[0].id : '');
    field.reset();
    clearPendingBoothMetadata();
    setError('');
  }

  function selectHall(id: string) {
    setHallId(id);
    field.reset();
    clearPendingBoothMetadata();
    setError('');
  }

  function updateProduct(id: number, changes: Partial<ProductDraft>) {
    setProducts(previous => previous.map(product => product.id === id ? { ...product, ...changes } : product));
    setError('');
  }

  function removeProduct(productId: number) {
    const targetProduct = products.find(item => item.id === productId);
    revokeLocalImages(targetProduct?.croppedImages);
    setProducts(previous => previous.filter(item => item.id !== productId));
    setError('');
  }

  function removeProductCroppedImage(productId: number, imageId: number) {
    const targetProduct = products.find(item => item.id === productId);
    const targetImg = targetProduct?.croppedImages?.find(img => img.id === imageId);
    if (targetImg) revokeLocalImages([targetImg]);
    setProducts(previous => previous.map(item => (
      item.id === productId
        ? { ...item, croppedImages: (item.croppedImages ?? []).filter(img => img.id !== imageId) }
        : item
    )));
    setError('');
  }

  function addPendingCatalogFiles(files: File[]) {
    if (!files.length || formLocked || !fillState.canFillCatalogImages) return;
    const remaining = CUSTOMER_PORTAL_MAX_CATALOG_IMAGES - pendingCatalogFiles.length;
    if (remaining <= 0) {
      setCatalogFileError(`品书图最多补录 ${CUSTOMER_PORTAL_MAX_CATALOG_IMAGES} 张。`);
      return;
    }
    if (files.length > remaining) {
      setCatalogFileError(`品书图最多补录 ${CUSTOMER_PORTAL_MAX_CATALOG_IMAGES} 张，本次还可选择 ${remaining} 张。`);
      return;
    }
    try {
      files.forEach(checkDemandImageInput);
    } catch (cause) {
      setCatalogFileError(cause instanceof Error ? cause.message : '请选择有效的图片文件。');
      return;
    }
    setCatalogFileError('');
    setError('');
    const staged: LocalCatalogDraft[] = files.map(file => ({
      id: nextId.current++,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setPendingCatalogFiles(previous => [...previous, ...staged]);
  }

  function removePendingCatalogFile(imageId: number) {
    const targetImg = pendingCatalogFiles.find(img => img.id === imageId);
    if (targetImg) revokeLocalImages([targetImg]);
    setPendingCatalogFiles(previous => previous.filter(img => img.id !== imageId));
    setCatalogFileError('');
  }

  function handleAiApply(payload: TweetAiApplyPayload) {
    setError('');
    setCatalogFileError('');
    const notices: string[] = [];
    const portalCatalog = catalog.forAi(payload.boothCode, payload.boothMatch?.boothId, payload.boothMatch?.joinedBoothId);
    const resolved = resolveEntryTargetLocationFromAi(portalCatalog.halls, payload, {
      lockedDays: frozenDays,
      portalCatalog,
    });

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
        notices.push('AI 识别到的活动日已冻结，未能自动切换日期，请手动选择可用活动日与摊位。');
      } else if (resolved.hallId) {
        targetChanged = resolved.hallId !== hallId || resolved.day !== day || Boolean(field.booth);
        setDay(resolved.day);
        setHallId(resolved.hallId);
        field.reset();
        if (payload.boothCode) notices.push(`AI 识别到摊位「${payload.boothCode}」，请手动核对摊位编号。`);
      } else if (resolved.day !== null && dayOptions.includes(resolved.day)) {
        const nextHalls = catalog.byDay.get(resolved.day) ?? [];
        const nextHallId = nextHalls.length === 1 ? nextHalls[0].id : '';
        targetChanged = resolved.day !== day || nextHallId !== hallId || Boolean(field.booth);
        setDay(resolved.day);
        setHallId(nextHallId);
        field.reset();
        if (payload.boothCode) notices.push(`AI 识别到摊位「${payload.boothCode}」，请手动选择展厅与摊位。`);
      } else if (payload.boothCode) {
        notices.push(`AI 识别到摊位「${payload.boothCode}」，未在开放新增的展厅中匹配，请手动选择。`);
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
      const { products: nextProducts, truncatedCount } = buildPortalProductsFromAi(products, payload.products, {
        showRef,
        allocateId: () => nextId.current++,
        createPreviewUrl: file => URL.createObjectURL(file),
        maxProducts: MAX_PRODUCTS,
      });
      if (truncatedCount > 0) {
        notices.push(`单次最多提交 ${MAX_PRODUCTS} 项商品，已带入前 ${nextProducts.length} 项。`);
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

    setFeedback(notices.length ? notices.join(' ') : '已将 AI 识别结果填入表单，请核对后点击「提交需求」。');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formLocked || submitting.current) return;
    const keepOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
    setFeedback('');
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
      if (!hall) throw new Error('请选择活动日与展厅。');
      if (!field.booth) throw new Error('请从所选展厅的地图中选择摊位。');
      if (field.locationError) throw new Error(field.locationError);
      if (showPriority && fieldPolicy.priority === 'required' && (!priority || !allowedPriorities.includes(priority))) {
        throw new Error('请选择必填项「优先级」。');
      }
      if (showNote && fieldPolicy.note === 'required' && !note.trim()) {
        throw new Error('请填写必填项「备注」。');
      }
      targetBoothId = field.booth.id;
      targetJoinedBoothId = field.joined ? field.joined.right.id : undefined;
      validatedItems = products.map((product, index) => {
        const label = products.length > 1 ? `第 ${index + 1} 项商品的` : '';
        const name = product.name.trim();
        if (!name) throw new Error(`请填写${label}商品名称。`);
        const quantity = parseAmount(product.quantity, `${label}需求数量`, 1, 1_000_000);
        if (quantity == null) throw new Error(`请填写${label}需求数量。`);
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
          const ref = parseAmount(product.price, `${label}参考单价`, 0);
          if (fieldPolicy.referenceUnitPriceMinor === 'required' && ref == null) {
            throw new Error(`请填写${label}必填项「参考单价」。`);
          }
          item.referenceUnitPriceMinor = ref;
        }
        if (showMax) {
          const cap = parseAmount(product.cap, `${label}单价上限`, 0);
          if (fieldPolicy.maxUnitPriceMinor === 'required' && cap == null) {
            throw new Error(`请填写${label}必填项「单价上限」。`);
          }
          item.maxUnitPriceMinor = cap;
        }
        return item;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '请核对输入内容。');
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
      const catalogSkipSuffix = catalogSkippedAlreadyExists ? '（此摊位已有品书图，已跳过品书图补录）' : '';
      if (keepOpen) {
        revokeLocalImages(pendingCatalogFiles);
        for (const product of products) revokeLocalImages(product.croppedImages);
        const reset = nextPortalAddDraft(day, hallId, nextId.current++, fieldPolicy);
        const message = `已新增 ${result.taskIds.length} 项需求，可以继续录入。${catalogSkipSuffix}`;
        sessions.current.set(sessionKey, {
          ...reset,
          draftBoothName: '',
          draftBoothInfoUrl: '',
          pendingCatalogFiles: [],
          feedback: message,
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
      await onAdded(result.taskIds, `已新增 ${result.taskIds.length} 项需求。${catalogSkipSuffix}`);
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

  const boothName = fillState.existingBoothName;
  const boothInfoUrl = fillState.existingBoothInfoUrl;
  const boothExistingProducts = useMemo(() => {
    if (!field.booth || field.locationError) return [];
    const ownRows = (existingTasks ?? []).filter(item => {
      if (field.joined) {
        if (item.joinedBoothIds) {
          return item.joinedBoothIds.includes(field.joined.left.id) && item.joinedBoothIds.includes(field.joined.right.id);
        }
        return Boolean(selected && item.eventBoothId === selected.id);
      }
      return !item.joinedBoothIds && item.eventBoothId === field.booth?.id;
    });
    return mergeBoothExistingProducts({
      catalogProducts: selected?.existingProducts ?? [],
      rows: ownRows,
      hideReferencePrice: !showRef,
      allowMaxPriceFallback: false,
    });
  }, [field.booth, field.joined, field.locationError, selected, existingTasks, showRef]);
  const catalogInputEvents = imageInputEvents(addPendingCatalogFiles, formLocked || !fillState.canFillCatalogImages);
  const aiTrigger = aiScope && usableHalls.length > 0 && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={formLocked}
      scene={portalScene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  return <div className="customer-portal-detail customer-portal-detail--add" data-ui-scene={portalScene} ref={shell}>
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    {!compact && <header className="customer-portal-detail__head">
      <h2 id={`${formId}-title`} className="customer-portal-detail__title">新增需求</h2>
      <div className="customer-portal-detail__head-actions">
        {aiTrigger}
        <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭新增需求" disabled={formLocked} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </Button>
      </div>
    </header>}
    {feedback && <p className="customer-portal-detail__hint" role="status">{feedback}</p>}
    {!usableHalls.length ? <p className="customer-portal-detail__hint" role="status">目前没有可新增需求的展厅或活动日。</p> : <>
      {aiScope && (
        <TweetAiAutofillPanel
          client={client}
          scope={aiScope}
          initialTweetUrl={aiInitialUrl}
          autoOpenKey={aiAutoOpenKey}
          expanded={aiExpanded}
          onExpandedChange={setAiExpanded}
          hideCollapsedBar
          onDraftStateChange={setAiHasDraft}
          boothContext={aiBoothContext}
          allowCatalogImageUpload={effectiveAi.allowCatalogImageUpload}
          catalogUploadDisabledReason={!effectiveAi.allowCatalogImageUpload ? '主办团队未开放客户补空品书图' : undefined}
          fillIfEmptyHint
          hideReferencePrice={!showRef}
          hideBoothNotice={!showNote}
          scene={portalScene}
          compact={compact}
          disabled={formLocked}
          defaultExpanded={Boolean(target.aiExpanded)}
          onApply={handleAiApply}
        />
      )}
      <form className="customer-portal-detail__form" onSubmit={submit} aria-label={compact ? '新增需求' : undefined}
        aria-labelledby={compact ? undefined : `${formId}-title`} noValidate>
      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>摊位</legend>
        <div className="customer-portal-detail__grid" data-columns="2">
          <label className="customer-portal-detail__field">
            <span>活动日</span>
            <select value={day ?? noDay} onChange={event => selectDay(event.currentTarget.value)}>
              {dayOptions.map(value => <option key={value ?? noDay} value={value ?? noDay}>{dayLabel(value, days)}</option>)}
            </select>
          </label>
          <label className="customer-portal-detail__field">
            <span>展厅</span>
            <select value={hallId} onChange={event => selectHall(event.currentTarget.value)}>
              <option value="" disabled>请选择展厅</option>
              {halls.map(item => <option key={item.id} value={item.id}>{[item.venueName, item.name].filter(Boolean).join(' · ') || '未命名展厅'}</option>)}
            </select>
          </label>
        </div>
        <div ref={boothInput} className="customer-portal-detail__booth-input">
          <TaskEntryCombobox label="摊位编号" value={field.value} maxLength={40} required disabled={!hall || locked}
            placeholder={hall ? '例如 A-01、A-01a 或合摊 A-01ab' : '请先选择展厅'} emptyText="没有匹配的摊位"
            hideOptions={field.hideOptions} message={field.locationError}
            labelEnd={field.joined && !field.locationError ? <span className="task-entry-joined-tag"
              title={`${field.joined.left.code} ＋ ${field.joined.right.code}`}>合摊</span> : undefined}
            suggestions={field.suggestions}
            onChange={value => {
              field.change(value);
              clearPendingBoothMetadata();
              setError('');
            }}
            onChoose={option => {
              field.choose(option);
              clearPendingBoothMetadata();
              setError('');
            }}
            onConfirm={field.confirm} />
        </div>
        {field.booth && !field.locationError && <div className="customer-portal-detail__booth-info" aria-live="polite">
          <span className="ui-mono">{field.code}</span>
          {boothInfoUrl ? <BoothInfoLink url={boothInfoUrl} label={boothName || '摊位资讯链接'} />
            : <span>{boothName || '未登记社团名'}</span>}
        </div>}
        {field.booth && !field.locationError && (fillState.canFillBoothName || fillState.canFillBoothInfoUrl || effectiveAi.allowCatalogImageUpload) && (
          <div className="customer-portal-detail__booth-fill">
            {fillState.canFillBoothName && (
              <label className="customer-portal-detail__field">
                <span>补充社团名（空缺时补录）</span>
                <input
                  value={draftBoothName}
                  maxLength={200}
                  placeholder="选填；粘贴推文链接将自动识别"
                  onChange={event => { setDraftBoothName(event.currentTarget.value); setError(''); }}
                  onPaste={event => {
                    const pasted = event.clipboardData.getData('text');
                    const extracted = extractBoothInfoUrlFromPaste(pasted);
                    if (!extracted) return;
                    const source = detectPublicAutofillUrlFromInput(extracted.url);
                    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
                    if (fillState.canFillBoothInfoUrl) {
                      event.preventDefault();
                      setDraftBoothInfoUrl(extracted.url);
                      if (extracted.remainingText) {
                        const targetEl = event.currentTarget;
                        const start = targetEl.selectionStart ?? draftBoothName.length;
                        const end = targetEl.selectionEnd ?? draftBoothName.length;
                        setDraftBoothName(draftBoothName.slice(0, start) + extracted.remainingText + draftBoothName.slice(end));
                      }
                      setError('');
                    }
                  }}
                />
              </label>
            )}
            {fillState.canFillBoothInfoUrl && (
              <label className="customer-portal-detail__field">
                <span>补充摊位链接（空缺时补录）</span>
                <input
                  type="url"
                  inputMode="url"
                  value={draftBoothInfoUrl}
                  maxLength={2048}
                  placeholder="选填；例如 https://x.com/… 推文或主页链接"
                  onChange={event => {
                    const nextVal = event.currentTarget.value;
                    setDraftBoothInfoUrl(nextVal);
                    const source = detectPublicAutofillUrlFromInput(nextVal);
                    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
                    setError('');
                  }}
                />
              </label>
            )}
            {quickTriggerUrl && (
              <TweetUrlQuickTrigger
                tweetUrl={quickTriggerUrl}
                disabled={formLocked}
                scene={portalScene}
                compact={compact}
                onTrigger={(canonicalUrl: string) => {
                  setAiInitialUrl(canonicalUrl);
                  setAiAutoOpenKey(previous => previous + 1);
                }}
                onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
              />
            )}
            {fillState.hasCatalogImages ? (
              <p className="customer-portal-detail__hint" role="status">此摊位已有品书图，不重复追加。</p>
            ) : effectiveAi.allowCatalogImageUpload ? (
              <div className="customer-portal-detail__catalog-stage" {...catalogInputEvents}>
                <div className="customer-portal-detail__catalog-head">
                  <span>补充品书图（最多 {CUSTOMER_PORTAL_MAX_CATALOG_IMAGES} 张，提交时上传）</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    scene={portalScene}
                    disabled={formLocked || pendingCatalogFiles.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES}
                    onClick={() => catalogFileInput.current?.click()}
                  >
                    <ImagePlus size={13} aria-hidden="true" />选择品书图
                  </Button>
                  <input
                    ref={catalogFileInput}
                    type="file"
                    accept={CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT}
                    multiple
                    hidden
                    disabled={formLocked || pendingCatalogFiles.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES}
                    onChange={event => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = '';
                      addPendingCatalogFiles(files);
                    }}
                  />
                </div>
                {catalogFileError && <p className="customer-portal-detail__error" role="alert">{catalogFileError}</p>}
                {pendingCatalogFiles.length > 0 && (
                  <ul className="customer-portal-detail__local-thumbs" aria-label="待提交品书图">
                    {pendingCatalogFiles.map((image, idx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={`待提交品书图 ${idx + 1}`} />
                        <button
                          type="button"
                          aria-label={`移除待提交品书图 ${idx + 1}`}
                          disabled={formLocked}
                          onClick={() => removePendingCatalogFile(image.id)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        )}
        <p className="customer-portal-detail__hint">已有社团名、摊位链接与品书图由主办团队维护，不会覆盖；空缺项可在提交需求时同步补录。</p>
      </fieldset>

      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>商品</legend>
        <ol className="customer-portal-detail__products">
          {products.map((product, index) => {
            const price = softAmount(product.price);
            const cap = softAmount(product.cap);
            const capWarning = showRef && showMax && price != null && cap != null && cap < price;
            const croppedImages = product.croppedImages ?? [];
            return <li key={product.id} className="customer-portal-detail__product">
              <div className="customer-portal-detail__product-head">
                <strong className="ui-num">商品 {index + 1}</strong>
                {products.length > 1 && <Button variant="ghost" size="sm" scene={portalScene} disabled={locked} aria-label={`移除商品 ${index + 1}`}
                  onClick={() => removeProduct(product.id)}>
                  <X size={13} aria-hidden="true" />移除
                </Button>}
              </div>
              <div className="customer-portal-detail__field">
                <div className="customer-portal-detail__field-head">
                  <label htmlFor={`${formId}-product-name-${product.id}`}>商品名称<span className="customer-portal-detail__req" aria-hidden="true">*</span></label>
                  {productQuickPresets.length > 0 && (
                    <ProductQuickPresetBar
                      value={product.name}
                      presets={productQuickPresets}
                      onChange={value => updateProduct(product.id, { name: value })}
                      disabled={locked}
                      canManage={false}
                      scene={portalScene}
                      compact={portalScene === 'crisp'}
                      maxLength={300}
                    />
                  )}
                </div>
                <BoothProductNameCombobox
                  id={`${formId}-product-name-${product.id}`}
                  value={product.name}
                  products={boothExistingProducts}
                  hideReferencePrice={!showRef}
                  placeholder="输入或选择商品名"
                  maxLength={300}
                  required
                  disabled={locked}
                  onChange={value => updateProduct(product.id, { name: value })}
                  onSelectProduct={item => updateProduct(product.id, {
                    name: item.name,
                    ...(showRef && item.referenceUnitPriceMinor != null ? { price: String(item.referenceUnitPriceMinor) } : {}),
                  })}
                />
              </div>
              {croppedImages.length > 0 && (
                <div className="customer-portal-detail__cropped-row">
                  <small className="customer-portal-detail__hint">单品裁切图（提交时随此商品上传）</small>
                  <ul className="customer-portal-detail__local-thumbs" aria-label={`商品 ${index + 1} 单品裁切图`}>
                    {croppedImages.map((image, imgIdx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={`商品 ${index + 1} 裁切图 ${imgIdx + 1}`} />
                        <button
                          type="button"
                          aria-label={`移除商品 ${index + 1} 裁切图 ${imgIdx + 1}`}
                          disabled={formLocked}
                          onClick={() => removeProductCroppedImage(product.id, image.id)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <PortalPricingBlock refMode={fieldPolicy.referenceUnitPriceMinor} maxMode={fieldPolicy.maxUnitPriceMinor}
                quantityValue={product.quantity} onQuantityChange={value => updateProduct(product.id, { quantity: value })}
                refValue={product.price} onRefChange={value => updateProduct(product.id, { price: value })}
                maxValue={product.cap} onMaxChange={value => updateProduct(product.id, { cap: value })}
                capWarning={capWarning} optionalPlaceholder="选填" />
              {capWarning && <p className="customer-portal-detail__warn" role="status">单价上限低于参考单价，请确认。</p>}
            </li>;
          })}
        </ol>
        <Button variant="secondary" size="sm" scene={portalScene} disabled={locked || products.length >= MAX_PRODUCTS}
          onClick={() => setProducts(previous => [...previous, blankProduct(nextId.current++)])}>
          <Plus size={13} aria-hidden="true" />再加一项商品
        </Button>
      </fieldset>

      {showPriority && <fieldset className="customer-portal-detail__radio-group" disabled={locked}>
        <legend>
          优先级
          {fieldPolicy.priority === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </legend>
        {allowedPriorities.map(value => <label key={value} data-tier={value} data-checked={priority === value || undefined}>
          <input type="radio" name={`${formId}-priority`} value={value} checked={priority === value} onChange={() => { setPriority(value); setError(''); }} />
          <span>{priorityLabels[value]}</span>
        </label>)}
      </fieldset>}
      <PortalDemandImageField idPrefix={formId} showNote={showNote} noteRequired={fieldPolicy.note === 'required'}
        noteValue={note} onNoteChange={value => { setNote(value); setError(''); }}
        notePlaceholder={fieldPolicy.note === 'required' ? '必填：给主办团队的补充说明；粘贴或拖入的图片会加入需求附图' : '给主办团队的补充说明（选填）；粘贴或拖入的图片会加入需求附图'}
        images={demandImages} onImagesChange={updater => { setDemandImages(updater); setError(''); }} draft={draft}
        scope={{ mode: 'add', ...(field.booth && !field.locationError ? { boothId: field.booth.id } : {}) }}
        upload={actions.uploadDemandImage} discard={actions.discardDemandImages} reportError={actions.reportError}
        signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths} onImageError={actions.onImageError}
        onRetry={actions.onRetryImage} onPreview={index => actions.onOpenPreview('需求附图', demandPreviewItems(demandImages), index)}
        onUploadingChange={setUploading} disabled={locked} multiProductHint={products.length > 1 && demandImages.length > 0} />
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <div className="customer-portal-detail__actions">
        <Button variant="ghost" size="md" scene={portalScene} disabled={formLocked} onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" size="md" scene={portalScene} loading={locked} disabled={formLocked}>
          {locked ? '正在提交…' : '提交需求'}
        </Button>
        <Button type="submit" value="continue" variant="secondary" size="md" scene={portalScene} disabled={formLocked}>添加并继续</Button>
      </div>
      </form>
    </>}
  </div>;
}

/* --------------------------------------------------------------------------
   Page shell states
   -------------------------------------------------------------------------- */

export function PortalNoticeExpiryBar({ expiresAt }: { expiresAt: string | null | undefined }) {
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <p className="customer-portal-notice-dialog__expiry">
    <Clock size={13} aria-hidden="true" />
    <span className="customer-portal-notice-dialog__expiry-label">链接有效至</span>
    <time className="ui-num" dateTime={expiresAt}>{formattedExpiry}</time>
    <span className="customer-portal-notice-dialog__expiry-zone">日本时间</span>
  </p>;
}

export function PortalTopbarNoticeSlot({ scene: portalScene, isMobileTouch, hasNotice, expiresAt, onOpenNotice }: {
  scene: AppearanceScene;
  isMobileTouch: boolean;
  hasNotice: boolean;
  expiresAt: string | null | undefined;
  onOpenNotice: () => void;
}) {
  if (hasNotice) {
    return <Button variant="ghost" size="sm" scene={portalScene} className="customer-portal__notice-trigger"
      aria-label="查看填写须知" title="查看填写须知" onClick={onOpenNotice}>
      <ReceiptText size={14} aria-hidden="true" />{!isMobileTouch && '填写须知'}
    </Button>;
  }
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <span
    className="customer-portal__expiry-pill ui-num"
    title={`链接有效至 ${formattedExpiry}（日本时间）`}
    aria-label={`链接有效至 ${formattedExpiry}`}
  >
    <Clock size={13} aria-hidden="true" />
    <time dateTime={expiresAt}>{formattedExpiry}</time>
  </span>;
}

export function PortalNoticeDialog({ scene: portalScene, client, token, notice, expiresAt, open, mustRead, updated, onConfirm, onClose }: {
  scene: AppearanceScene;
  client: ReturnType<typeof getCustomerPortalAnonClient>;
  notice: CustomerPortalActiveNotice;
  token: string | null;
  expiresAt?: string | null;
  open: boolean;
  mustRead: boolean;
  updated: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return <Dialog open={open} onOpenChange={next => {
    if (next) return;
    if (mustRead) return;
    onClose();
  }}>
    <DialogContent size="md" scene={portalScene} showClose={!mustRead} closeLabel="关闭填写须知"
      className="customer-portal-notice-dialog">
      <DialogHeader className="customer-portal-notice-dialog__head" data-must-read={mustRead || undefined}>
        <span className="customer-portal-notice-dialog__icon" data-tone={updated ? 'warn' : 'accent'} aria-hidden="true">
          {updated ? <AlertTriangle size={18} /> : <ReceiptText size={18} />}
        </span>
        <div className="customer-portal-notice-dialog__title-wrap">
          <DialogTitle className="customer-portal-notice-dialog__title">{notice.title || '填写须知'}</DialogTitle>
          <div className="customer-portal-notice-dialog__meta">
            <span className="customer-portal-notice-dialog__subtitle">主办团队填写说明</span>
            <span className={updated ? 'customer-portal-notice-dialog__badge' : 'customer-portal-notice-dialog__version'}
              data-tone={updated ? 'warn' : undefined}>
              {updated ? <>说明已更新 · 第 <span className="ui-num">v{notice.version}</span> 版</>
                : <>第 <span className="ui-num">v{notice.version}</span> 版</>}
            </span>
          </div>
          <DialogDescription className="customer-portal-notice-dialog__desc">
            {mustRead ? '请先阅读本须知再继续填写需求。' : '以下为主办团队提供的填写说明，可随时回来重看。'}
          </DialogDescription>
        </div>
      </DialogHeader>
      <PortalNoticeExpiryBar expiresAt={expiresAt} />
      <DialogBody className="customer-portal-notice-dialog__body">
        {notice.body && <SafeMarkdown content={notice.body} compact headingOffset={2}
          className="customer-portal-notice-dialog__content" />}
        <PortalNoticeImages client={client} kind="portal" token={token} images={notice.images} />
      </DialogBody>
      <DialogFooter>
        {mustRead
          ? <Button variant="primary" size="md" scene={portalScene} onClick={onConfirm}>
            <Check size={14} aria-hidden="true" />我已阅读并知晓
          </Button>
          : <Button variant="primary" size="md" scene={portalScene} onClick={onClose}>我知道了</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function PortalTopbar({ scene: portalScene, children }: { scene: AppearanceScene; children?: ReactNode }) {
  return <header className="customer-portal__topbar">
    <div className="customer-portal__brand">
      <img src="/icon.svg" alt="" width="28" height="28" className="customer-portal__brand-mark" />
      <span>ソクバイ</span>
    </div>
    <div className="customer-portal__topbar-main">{children}</div>
    <div className="customer-portal__topbar-actions" data-ui-root="" data-ui-scene={portalScene}>
      <AppearanceSwitcher compact={portalScene === 'expressive'} variant="popover" scene={portalScene} side="bottom" align="end" />
    </div>
  </header>;
}

function PortalSkeleton() {
  return <div className="customer-portal__main" aria-busy="true">
    <p className="customer-portal__sr" role="status">正在打开客户需求清单…</p>
    <div className="customer-portal__kpi" aria-hidden="true">
      {[0, 1, 2].map(index => <div key={index} className="customer-portal__kpi-card customer-portal__skeleton-card">
        <span className="customer-portal__skeleton-line" data-size="sm" />
        <span className="customer-portal__skeleton-line" data-size="lg" />
        <span className="customer-portal__skeleton-line" data-size="md" />
      </div>)}
    </div>
    <div className="customer-portal__table-wrap customer-portal__skeleton-list" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map(index => <div key={index} className="customer-portal__skeleton-row">
        <span className="customer-portal__skeleton-line" data-size="lg" />
        <span className="customer-portal__skeleton-line" data-size="sm" />
        <span className="customer-portal__skeleton-line" data-size="md" />
      </div>)}
    </div>
  </div>;
}

function PortalStateCard({ tone, title, message, action }: { tone: 'danger' | 'warn'; title: string; message: string; action?: ReactNode }) {
  return <div className="customer-portal__main customer-portal__state">
    <section className="customer-portal__state-card" data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="customer-portal__state-icon" aria-hidden="true">
        {tone === 'danger' ? <ShieldAlert size={22} /> : <AlertTriangle size={22} />}
      </span>
      <h1>{title}</h1>
      <p>{message}</p>
      <div className="customer-portal__state-actions">
        {action}
        <a href="#environment" className="customer-portal__home-link">前往ソクバイ首页</a>
      </div>
    </section>
  </div>;
}

/* --------------------------------------------------------------------------
   Page
   -------------------------------------------------------------------------- */

export default function CustomerPortalPage({ hash }: { hash: string }) {
  const token = useMemo(() => parseCustomerPortalHash(hash), [hash]);
  // Each link owns its snapshot, drafts and signed URLs, including during the first render after a switch.
  return <CustomerPortalSession key={token ?? ''} token={token} />;
}

function CustomerPortalSession({ token }: { token: ReturnType<typeof parseCustomerPortalHash> }) {
  const client = useMemo(() => getCustomerPortalAnonClient(), []);
  const [phase, setPhase] = useState<Phase>(token ? 'loading' : 'invalid');
  const [snapshot, setSnapshot] = useState<CustomerPortalSnapshot>();
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [day, setDay] = useState('');
  const [hall, setHall] = useState('');
  const [panel, setPanel] = useState<Panel>({ kind: 'none' });
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch>();
  const [dirty, setDirty] = useState(false);
  const [highlight, setHighlight] = useState<ReadonlySet<string>>(() => new Set());
  const [rowWithdrawId, setRowWithdrawId] = useState<string>();
  const [addingSessionKey, setAddingSessionKey] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [noticeManualOpen, setNoticeManualOpen] = useState(false);
  const [identityDialog, setIdentityDialog] = useState<{ open: boolean; section: 'identity' | 'pin' }>({
    open: false,
    section: 'identity',
  });
  const [ackedNotices, setAckedNotices] = useState<ReadonlySet<string>>(() => new Set());
  const [noticeUpdated, setNoticeUpdated] = useState(false);
  const [activeTab, setActiveTab] = useState<'demands' | 'chat'>('demands');
  const [selectedChatRoomId, setSelectedChatRoomId] = useState('');
  const [chatSendingRoomId, setChatSendingRoomId] = useState<string | null>(null);
  const seenNoticeRef = useRef<{ linkId: string; version: number; contentHash: string } | null>(null);
  const dirtyRef = useRef(false);
  const editSessions = useRef<Map<string, EditSession>>(new Map());
  const addSessions = useRef<Map<number, AddSession>>(new Map());
  const editDrafts = useRef<Map<string, DemandImageDraft>>(new Map());
  const addDrafts = useRef<Map<number, DemandImageDraft>>(new Map());
  const [signedUrls, setSignedUrls] = useState<ReadonlyMap<string, SignedDemandImageEntry>>(() => new Map());
  const signedUrlsRef = useRef(signedUrls);
  const [failedImagePaths, setFailedImagePaths] = useState<ReadonlySet<string>>(() => new Set());
  const signingInFlightRef = useRef<Set<string>>(new Set());
  const retriedFailedUrlRef = useRef<Map<string, string>>(new Map());
  const signControllersRef = useRef<Set<AbortController>>(new Set());
  const [lightbox, setLightbox] = useState<{ title: string; items: readonly PortalImagePreviewItem[]; index: number } | null>(null);
  const loadSeq = useRef(0);
  const loadRequest = useRef<AbortController>(undefined);
  const removeAttempt = useRef<{ key: string; id: string }>(undefined);
  const returnFocus = useRef<HTMLElement | null>(null);
  const guardRef = useRef<HTMLDivElement>(null);
  const highlightTimer = useRef<number>(undefined);
  const addKey = useRef(0);
  const guardTitleId = useId();
  const guardDescriptionId = useId();
  const isMobileTouch = useMediaQuery(MOBILE_PORTAL_MEDIA_QUERY);
  const portalScene = resolvePortalScene(isMobileTouch);
  const compact = useMediaQuery('(max-width: 959px)');

  function getEditDraft(taskId: string) {
    let draft = editDrafts.current.get(taskId);
    if (!draft) {
      draft = createCustomerPortalDemandImageDraft(paths => discardPathsFor(client, token, paths));
      editDrafts.current.set(taskId, draft);
    }
    return draft;
  }

  function getAddDraft(sessionKey: number) {
    let draft = addDrafts.current.get(sessionKey);
    if (!draft) {
      draft = createCustomerPortalDemandImageDraft(paths => discardPathsFor(client, token, paths));
      addDrafts.current.set(sessionKey, draft);
    }
    return draft;
  }

  const discardAllDrafts = useCallback(() => {
    for (const draft of editDrafts.current.values()) draft.retain();
    for (const draft of addDrafts.current.values()) draft.retain();
    editDrafts.current.clear();
    addDrafts.current.clear();
  }, []);

  useEffect(() => {
    const controllers = signControllersRef.current;
    const sessions = addSessions.current;
    return () => {
      for (const controller of controllers) controller.abort();
      clearAddSessionsWithRevoke(sessions);
      discardAllDrafts();
    };
  }, [token, discardAllDrafts]);

  function seedSignedUrl(path: string, url: string, expiresAt: string) {
    const next = new Map(signedUrlsRef.current).set(path, { url, expiresAtMs: imageExpiryMs(expiresAt) });
    signedUrlsRef.current = next;
    setSignedUrls(next);
    retriedFailedUrlRef.current.delete(path);
    setFailedImagePaths(prev => {
      if (!prev.has(path)) return prev;
      const remaining = new Set(prev);
      remaining.delete(path);
      return remaining;
    });
  }

  const load = useCallback(async (): Promise<CustomerPortalSnapshot | null> => {
    if (!token) { setPhase('invalid'); return null; }
    if (!client) { setPhase(previous => previous === 'ready' ? previous : 'unavailable'); return null; }
    const seq = ++loadSeq.current;
    loadRequest.current?.abort();
    const request = new AbortController();
    loadRequest.current = request;
    setRefreshing(true);
    try {
      const next = await loadCustomerPortalSnapshot(client, token, request.signal);
      if (request.signal.aborted || seq !== loadSeq.current) return null;
      setSnapshot(next);
      setPhase('ready');
      setRefreshError('');
      return next;
    } catch (cause) {
      if (request.signal.aborted || seq !== loadSeq.current) return null;
      if (cause instanceof CustomerPortalAccessError) {
        setSnapshot(undefined);
        setPanel({ kind: 'none' });
        editSessions.current.clear();
        clearAddSessionsWithRevoke(addSessions.current);
        editDrafts.current.clear();
        addDrafts.current.clear();
        for (const controller of signControllersRef.current) controller.abort();
        setLightbox(null);
        dirtyRef.current = false;
        setDirty(false);
        setPhase('invalid');
        return null;
      }
      setRefreshError(cause instanceof Error ? cause.message : '暂时无法读取客户清单，请稍后刷新重试。');
      setPhase(previous => previous === 'ready' ? previous : 'unavailable');
      return null;
    } finally {
      if (seq === loadSeq.current) setRefreshing(false);
    }
  }, [client, token]);

  const ensureSignedUrls = useCallback(async (paths: readonly string[], force = false) => {
    if (!client || !token) return;
    const now = Date.now();
    const needed = [...new Set(paths)].filter(path => {
      if (!isCustomerPortalDemandImagePath(path) || signingInFlightRef.current.has(path)) return false;
      const entry = signedUrlsRef.current.get(path);
      return force || !entry || entry.expiresAtMs - now <= 60_000;
    });
    if (!needed.length) return;
    const controller = new AbortController();
    signControllersRef.current.add(controller);
    for (const path of needed) signingInFlightRef.current.add(path);
    let processed = 0;
    try {
      for (let i = 0; i < needed.length; i += SIGN_BATCH_SIZE) {
        if (controller.signal.aborted) break;
        const chunk = needed.slice(i, i + SIGN_BATCH_SIZE);
        try {
          const result = await signCustomerPortalDemandImages(client, token, chunk, controller.signal);
          if (controller.signal.aborted) break;
          const next = new Map(signedUrlsRef.current);
          const expiresAtMs = imageExpiryMs(result.expiresAt);
          for (const path of chunk) {
            const url = result.urls[path];
            if (!url) continue;
            next.set(path, { url, expiresAtMs });
            // A replacement URL gets one display attempt, even if the signer rotates it on every call.
            if (retriedFailedUrlRef.current.has(path)) retriedFailedUrlRef.current.set(path, url);
          }
          signedUrlsRef.current = next;
          setSignedUrls(next);
          setFailedImagePaths(prev => {
            const failed = new Set(prev);
            for (const path of chunk) {
              if (result.urls[path]) failed.delete(path);
              else failed.add(path);
            }
            return failed;
          });
        } catch (cause) {
          if (controller.signal.aborted) break;
          if (cause instanceof CustomerPortalAccessError) {
            void load();
            break;
          }
          setFailedImagePaths(prev => new Set([...prev, ...chunk]));
        } finally {
          for (const path of chunk) signingInFlightRef.current.delete(path);
          processed += chunk.length;
        }
      }
    } finally {
      // Release queued chunks if the link expired or the page closed before their turn.
      for (const path of needed.slice(processed)) signingInFlightRef.current.delete(path);
      signControllersRef.current.delete(controller);
    }
  }, [client, token, load]);

  useEffect(() => {
    const allPaths = (snapshot?.tasks ?? []).flatMap(task => task.demandImages);
    for (const session of editSessions.current.values()) allPaths.push(...session.fields.demandImages);
    for (const session of addSessions.current.values()) allPaths.push(...session.demandImages);
    void ensureSignedUrls(allPaths);
  }, [snapshot?.tasks, token, client, ensureSignedUrls]);

  function handleSignedImageError(path: string) {
    const url = signedUrlsRef.current.get(path)?.url ?? '';
    if (!url && signingInFlightRef.current.has(path)) return;
    if (retriedFailedUrlRef.current.get(path) !== url) {
      retriedFailedUrlRef.current.set(path, url);
      const next = new Map(signedUrlsRef.current);
      next.delete(path);
      signedUrlsRef.current = next;
      setSignedUrls(next);
      void ensureSignedUrls([path], true);
    } else if (!signingInFlightRef.current.has(path)) {
      setFailedImagePaths(prev => new Set(prev).add(path));
    }
  }

  function handleRetrySignedImage(path: string) {
    retriedFailedUrlRef.current.delete(path);
    const cache = new Map(signedUrlsRef.current);
    cache.delete(path);
    signedUrlsRef.current = cache;
    setSignedUrls(cache);
    setFailedImagePaths(prev => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    void ensureSignedUrls([path], true);
  }

  function openPreview(title: string, items: readonly PortalImagePreviewItem[], index: number) {
    if (!items.length) return;
    void ensureSignedUrls(items.flatMap(item => item.kind === 'demand' ? [item.path] : []));
    setLightbox({ title, items, index });
  }

  const portal = snapshot?.portal;
  const isLiveDirectThrough = Boolean(
    portal?.effectiveCanEdit && portal.allowRealtimeImport && portal.eventStatus === 'active',
  );
  const pollIntervalMs = isLiveDirectThrough ? 15_000 : 60_000;

  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      loadSeq.current += 1;
      loadRequest.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refresh, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [load, pollIntervalMs]);

  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
      if (highlightTimer.current !== undefined) window.clearTimeout(highlightTimer.current);
    };
  }, []);

  useEffect(() => {
    document.title = phase === 'ready' && portal
      ? (portal.showEventName === false || !portal.eventName.trim()
        ? '我的需求清单 · 即売会オーダーメイド'
        : `${portal.eventName} · 我的需求清单 · 即売会オーダーメイド`)
      : phase === 'invalid' ? '分享链接不可用 · 即売会オーダーメイド' : '客户需求清单 · 即売会オーダーメイド';
  }, [phase, portal]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) setPendingSwitch(undefined);
  }, [dirty]);

  useEffect(() => {
    if (!pendingSwitch) return;
    guardRef.current?.scrollIntoView({ block: 'nearest' });
    guardRef.current?.focus({ preventScroll: true });
  }, [pendingSwitch]);

  const portalTasks = snapshot?.tasks;
  const taskMap = useMemo(() => new Map((portalTasks ?? []).map(task => [task.taskId, task] as const)), [portalTasks]);
  useEffect(() => {
    if (panel.kind === 'booth' && !taskMap.has(panel.taskId)) setPanel({ kind: 'none' });
  }, [panel, taskMap]);
  const managed = useMemo(() => (portalTasks ?? []).map(task => portalTaskToManagedTask(task, portal?.customerName ?? ''))
    .sort(sortManagedTasks), [portalTasks, portal?.customerName]);
  const managedMap = useMemo(() => new Map(managed.map(task => [task.row.taskId, task] as const)), [managed]);
  const catalog = useMemo(() => snapshot?.catalog && portalCatalogIndex(snapshot.catalog, snapshot.portal.frozenDays),
    [snapshot?.catalog, snapshot?.portal.frozenDays]);
  const groupCatalog = useMemo(() => catalog?.forTasks((portalTasks ?? []).map(task =>
    task.joinedBoothIds?.[0] ?? task.eventBoothId)), [catalog, portalTasks]);
  const summary = useMemo(() => summarizePortalTasks(portalTasks ?? []), [portalTasks]);
  const days = portal?.days ?? [];
  const canEdit = Boolean(portal?.effectiveCanEdit);
  const fieldPolicy: CustomerPortalFieldPolicy = portal?.fieldPolicy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  const effectiveAi = useMemo(() => resolveEffectivePortalAiPolicy(fieldPolicy), [fieldPolicy]);
  const priorityMode: EventPriorityMode = portal?.priorityMode ?? 'three_tier';
  const allowedPriorities: readonly DemandPriority[] = portal?.allowedPriorities ?? [];
  const priorityOff = priorityMode === 'off';
  const priorityFieldVisible = !priorityOff && fieldPolicy.priority !== 'hidden' && allowedPriorities.length > 0;
  const canAdd = canEdit && fieldPolicy.allowAdd && Boolean(snapshot?.catalog?.canAdd && catalog?.usable.length);
  const canUseAi = canAdd && effectiveAi.aiAutofillEnabled && Boolean(client && token);
  const canRemove = canEdit && fieldPolicy.allowRemove;
  const panelHasEditor = canEdit && (
    (panel.kind === 'add' && fieldPolicy.allowAdd && Boolean(catalog))
    || (panel.kind === 'task' && Boolean(taskMap.get(panel.taskId)) && !taskMap.get(panel.taskId)!.locked)
  );
  useEffect(() => {
    if (panelHasEditor) return;
    discardAllDrafts();
    editSessions.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    if (dirtyRef.current) {
      dirtyRef.current = false;
      setDirty(false);
    }
  }, [panelHasEditor, discardAllDrafts]);
  const statusFilters = summary.pendingAllocation > 0 || status === 'pending_allocation'
    ? statusFiltersWithAllocation
    : baseStatusFilters;
  const hasUndated = managed.some(({ row }) => !row.eventDay);
  const dayOptions = [...new Set(managed.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []))].sort();
  const hallOptions = [...new Map(managed.map(({ row }) => [JSON.stringify([row.venueName, row.hallName]),
    [row.venueName, row.hallName].filter(Boolean).join(' · ') || '未指定展厅'] as const)).entries()]
    .sort((a, b) => nameOrder.compare(a[1], b[1]));
  const terms = query.normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  const filtered = managed.filter(task => {
    const { row } = task;
    if (day && day !== (row.eventDay ?? noDay)) return false;
    if (hall && hall !== JSON.stringify([row.venueName, row.hallName])) return false;
    if (status !== 'all' && taskStatus(task, taskMap.get(row.taskId)) !== status) return false;
    if (terms.length) {
      const haystack = [row.itemName, row.boothCode, row.boothName ?? '', row.note ?? '', row.hallName, row.venueName]
        .join(' ').normalize('NFKC').toLowerCase();
      if (!terms.every(term => haystack.includes(term))) return false;
    }
    return true;
  });
  const secondaryFilterCount = activePortalSecondaryFilters(day, hall);
  const activeFilterCount = secondaryFilterCount + Number(status !== 'all');
  const hasFilters = Boolean(activeFilterCount || terms.length);
  const progressPercent = summary.total ? Math.round((summary.recorded / summary.total) * 100) : 0;

  const activeTaskId = panel.kind === 'task' ? panel.taskId : undefined;
  const boothAnchor = panel.kind === 'booth' ? managedMap.get(panel.taskId) : undefined;
  const activeBoothId = boothAnchor ? taskBoothGroup(boothAnchor.row) : undefined;

  useEffect(() => {
    setNoticeManualOpen(false);
    setNoticeUpdated(false);
    setAckedNotices(new Set());
    setActiveTab('demands');
    setSelectedChatRoomId('');
    setChatSendingRoomId(null);
    seenNoticeRef.current = null;
  }, [token]);

  const hasChatRooms = (portal?.chatRooms.length ?? 0) > 0;
  useEffect(() => {
    if (!hasChatRooms) setChatSendingRoomId(null);
    if (!hasChatRooms && activeTab === 'chat') setActiveTab('demands');
  }, [hasChatRooms, activeTab]);
  const chatRooms = portal?.chatRooms ?? [];
  const activeChatRoomId = chatRooms.some(room => room.roomId === selectedChatRoomId)
    ? selectedChatRoomId : (chatRooms[0]?.roomId ?? '');

  // Chat tab locks the viewport; reset any document scroll left over from the demands list.
  const isChatTabActive = phase === 'ready' && hasChatRooms && activeTab === 'chat';
  useEffect(() => {
    if (isChatTabActive && typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [isChatTabActive]);

  const activeNotice = portal?.notice ?? null;
  const activeLinkId = portal?.linkId;
  useEffect(() => {
    if (phase !== 'ready' || !activeNotice || !activeLinkId) return;
    const seen = seenNoticeRef.current;
    if (seen && seen.linkId === activeLinkId
      && (seen.version !== activeNotice.version || seen.contentHash !== activeNotice.contentHash)) {
      setNoticeUpdated(true);
    }
    seenNoticeRef.current = { linkId: activeLinkId, version: activeNotice.version, contentHash: activeNotice.contentHash };
  }, [phase, activeLinkId, activeNotice]);

  useEffect(() => {
    if (activeNotice) return;
    seenNoticeRef.current = null;
    if (noticeUpdated) setNoticeUpdated(false);
    if (noticeManualOpen) setNoticeManualOpen(false);
  }, [activeNotice, noticeManualOpen, noticeUpdated]);

  useEffect(() => {
    if (phase !== 'ready') return;
    if (canEdit && fieldPolicy.allowAdd) return;
    if (panel.kind !== 'add') {
      for (const draft of addDrafts.current.values()) draft.retain();
      addDrafts.current.clear();
      return;
    }
    if (addingSessionKey === panel.key) return;
    for (const draft of addDrafts.current.values()) draft.retain();
    addDrafts.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    dirtyRef.current = false;
    setDirty(false);
    setPendingSwitch(undefined);
    setPanel({ kind: 'none' });
    setNotice({ tone: 'warn', text: '主办团队已关闭新增需求功能，已自动关闭新增表单。' });
  }, [phase, canEdit, fieldPolicy.allowAdd, panel, addingSessionKey]);

  useEffect(() => {
    if (!canRemove && rowWithdrawId) setRowWithdrawId(undefined);
  }, [canRemove, rowWithdrawId]);

  const reportDirty = useCallback((value: boolean) => {
    if (dirtyRef.current === value) return;
    dirtyRef.current = value;
    setDirty(value);
  }, []);

  function commitSwitch(run: () => void) {
    discardAllDrafts();
    editSessions.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    dirtyRef.current = false;
    setDirty(false);
    setPendingSwitch(undefined);
    run();
  }

  function guardSwitch(label: string, same: boolean, run: () => void) {
    if (same) { setPendingSwitch(undefined); return; }
    if (shouldGuardEditorSwitch(dirtyRef.current, same)) {
      setPendingSwitch({ label, run });
      return;
    }
    commitSwitch(run);
  }

  function rememberFocus() {
    if (panel.kind === 'none' && document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
  }

  function restoreFocus() {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (compact) return;
    window.requestAnimationFrame(() => { if (target?.isConnected) target.focus({ preventScroll: true }); });
  }

  function requestOpenTask(taskId: string) {
    const task = taskMap.get(taskId);
    rememberFocus();
    guardSwitch(task ? [task.boothCode, task.itemName].filter(Boolean).join(' · ') : '需求详情',
      panel.kind === 'task' && panel.taskId === taskId, () => setPanel({ kind: 'task', taskId }));
  }

  function requestOpenBooth(task: ManagedTask) {
    rememberFocus();
    guardSwitch(`摊位 ${task.row.boothCode || '未匹配摊位'}`,
      panel.kind === 'booth' && boothAnchor !== undefined && taskBoothGroup(boothAnchor.row) === taskBoothGroup(task.row),
      () => setPanel({ kind: 'booth', taskId: task.row.taskId }));
  }

  function requestAdd(target: AddTarget = {}) {
    if (!canAdd) return;
    rememberFocus();
    const label = target.boothId ? `为 ${target.joinedBoothCode ?? '所选摊位'} 新增需求` : '新增需求';
    guardSwitch(label, false, () => setPanel({ kind: 'add', key: ++addKey.current, ...target }));
  }

  function requestQuickAdd(location: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) {
    if (!canAdd) return;
    requestAdd({ day: location.day, hallId: location.id, boothId: booth.id, joinedBoothCode: joinedBoothCode ?? booth.code });
  }

  function requestClose() {
    if (panel.kind === 'add' && (addingSessionKey === panel.key || addSessions.current.get(panel.key)?.submitting)) return;
    guardSwitch('需求清单', panel.kind === 'none', () => {
      setPanel({ kind: 'none' });
      restoreFocus();
    });
  }

  function flash(ids: readonly string[]) {
    setHighlight(new Set(ids));
    if (highlightTimer.current !== undefined) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlight(new Set()), 1400);
    window.requestAnimationFrame(() => {
      const first = ids[0];
      if (first) document.querySelector(`[data-task-trigger="${first}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function reportError(cause: unknown): string {
    if (cause instanceof DOMException && cause.name === 'AbortError') return '';
    if (cause instanceof CustomerPortalAccessError) {
      void load();
      return '该需求当前无法操作，已重新读取清单。';
    }
    if (cause instanceof CustomerPortalReadOnlyError) {
      void load();
      setNotice({ tone: 'warn', text: cause.message });
      return cause.message;
    }
    if (cause instanceof CustomerPortalPolicyError) {
      void load();
      setNotice({ tone: 'warn', text: cause.message });
      return cause.message;
    }
    if (cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalConflictError) {
      void load();
      return cause.message;
    }
    if (cause instanceof CustomerPortalQuotaError || cause instanceof CustomerPortalOverlapError) return cause.message;
    return cause instanceof Error ? cause.message : '暂时无法确认提交结果，可保留当前输入稍后重试。';
  }

  const actions: PortalActions = {
    edit: (patch, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return editCustomerPortalTask(client, token, patch, opId, signal);
    },
    add: (draft, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return addCustomerPortalDemand(client, token, draft, opId, signal);
    },
    updateBoothPriority: (input, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return updateCustomerPortalBoothPriority(client, token, input, signal);
    },
    uploadDemandImage: async (file, scope, signal, options) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      const result = await uploadCustomerPortalDemandImage(client, token, file, scope, signal, options);
      seedSignedUrl(result.path, result.url, result.expiresAt);
      return result;
    },
    discardDemandImages: paths => discardPathsFor(client, token, paths),
    getEditDraft,
    signedUrls,
    failedImagePaths,
    onImageError: handleSignedImageError,
    onRetryImage: handleRetrySignedImage,
    onOpenPreview: openPreview,
    reportError,
    reload: () => { void load(); },
  };

  async function withdraw(task: CustomerPortalTask): Promise<string | null> {
    if (!canRemove) return '主办团队已关闭撤回需求功能。';
    if (!client || !token) return INVALID_MESSAGE;
    const key = `${task.taskId}:${task.taskVersion}`;
    const id = removeAttempt.current?.key === key ? removeAttempt.current.id : operationId();
    removeAttempt.current = { key, id };
    try {
      await removeCustomerPortalTask(client, token, { taskId: task.taskId, expectedVersion: task.taskVersion }, id,
        new AbortController().signal);
      removeAttempt.current = undefined;
      editDrafts.current.get(task.taskId)?.retain();
      editDrafts.current.delete(task.taskId);
      editSessions.current.delete(task.taskId);
      if (panel.kind !== 'none' && (panel.kind === 'task' || panel.kind === 'booth') && panel.taskId === task.taskId) {
        commitSwitch(() => setPanel({ kind: 'none' }));
      }
      setNotice({ tone: 'ok', text: `已撤回「${task.itemName}」。` });
      setAnnouncement(`已撤回 ${task.itemName}`);
      void load();
      return null;
    } catch (cause) {
      if (
        cause instanceof CustomerPortalConflictError ||
        cause instanceof CustomerPortalLockedError ||
        cause instanceof CustomerPortalPolicyError ||
        cause instanceof CustomerPortalAccessError ||
        cause instanceof CustomerPortalReadOnlyError
      ) {
        removeAttempt.current = undefined;
      }
      return reportError(cause) || '暂时无法撤回，请稍后重试。';
    }
  }

  function handleBoothPriorityUpdated(message: string) {
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    void load();
  }

  function handleSaved(taskId: string, message: string) {
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    flash([taskId]);
    void load();
  }

  async function handleAdded(taskIds: readonly string[], message: string, options?: { keepOpen: boolean }) {
    if (options?.keepOpen) {
      setPendingSwitch(undefined);
      void load();
      return;
    }
    const activeKey = panel.kind === 'add' ? panel.key : null;
    if (activeKey !== null) {
      const current = addSessions.current.get(activeKey);
      if (current) current.submitting = true;
      setAddingSessionKey(activeKey);
    }
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    if (hasFilters) { setQuery(''); setStatus('all'); setDay(''); setHall(''); }
    try {
      await load();
    } finally {
      if (activeKey !== null) addDrafts.current.delete(activeKey);
      clearAddSessionsWithRevoke(addSessions.current);
      setAddingSessionKey(null);
      dirtyRef.current = false;
      setDirty(false);
    }
    setPanel(taskIds[0] ? { kind: 'task', taskId: taskIds[0] } : { kind: 'none' });
    flash(taskIds);
  }

  function clearFilters() {
    setQuery('');
    setStatus('all');
    setDay('');
    setHall('');
  }

  if (phase === 'invalid') {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="invalid">
      <PortalTopbar scene={portalScene} />
      <PortalStateCard tone="danger" title="分享链接不可用" message={INVALID_MESSAGE} />
    </main>;
  }

  if (phase === 'unavailable' || (phase === 'loading' && !client)) {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="unavailable">
      <PortalTopbar scene={portalScene} />
      <PortalStateCard tone="warn" title="暂时无法打开需求清单"
        message={client ? '暂时无法读取客户清单，请检查网络后重试。' : '服务暂时不可用，请稍后再试。'}
        action={client ? <Button variant="primary" size="md" scene={portalScene} loading={refreshing} onClick={() => void load()}>
          <RotateCw size={14} aria-hidden="true" />重新读取
        </Button> : undefined} />
    </main>;
  }

  if (phase === 'loading' || !snapshot || !portal) {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="loading">
      <PortalTopbar scene={portalScene} />
      <PortalSkeleton />
    </main>;
  }

  const portalState = portal.eventFinalized ? 'event-finalized' : portal.eventClosed ? 'event-closed' : 'ok';
  const expiresAt = portal.expiresAt ? new Date(portal.expiresAt) : null;
  const expiresSoon = expiresAt !== null && expiresAt.getTime() - Date.now() < 3 * 24 * 60 * 60 * 1000;
  const formattedExpiry = formatPortalExpiryTokyo(portal.expiresAt);
  const rowWithdrawTask = rowWithdrawId ? taskMap.get(rowWithdrawId) : undefined;
  const noticeKey = activeNotice ? noticeKeyOf(portal.linkId, activeNotice) : null;
  const noticeAcked = noticeKey ? ackedNotices.has(noticeKey) : false;
  const needsAutoNotice = activeNotice !== null && !noticeAcked && shouldShowPortalNotice(portal.linkId, activeNotice);
  const mustReadNotice = needsAutoNotice || noticeUpdated;
  const noticeOpen = Boolean(activeNotice) && (mustReadNotice || noticeManualOpen);

  function confirmNotice() {
    if (!activeNotice || !portal) return;
    writePortalNoticeAck(portal.linkId, { version: activeNotice.version, contentHash: activeNotice.contentHash });
    const key = noticeKeyOf(portal.linkId, activeNotice);
    setAckedNotices(previous => {
      const next = new Set(previous);
      next.add(key);
      return next;
    });
    setNoticeUpdated(false);
    setNoticeManualOpen(false);
  }

  function detailPlaceholderText(): string {
    if (!canEdit) return '可查看每项需求的现场进度与购买结果。';
    const parts: string[] = ['数量'];
    if (fieldPolicy.referenceUnitPriceMinor !== 'hidden' || fieldPolicy.maxUnitPriceMinor !== 'hidden') parts.push('价格');
    if (priorityFieldVisible) parts.push('优先级');
    if (fieldPolicy.note !== 'hidden') parts.push('备注');
    const withdraw = canRemove ? '，或撤回尚未开始购买的需求' : '';
    return `可在详情中修改${parts.join('、')}${withdraw}。`;
  }

  function renderRow(task: ManagedTask, meta?: TaskRenderMeta) {
    const info = taskMap.get(task.row.taskId);
    if (!info) return null;
    const id = info.taskId;
    const rowStatus = taskStatus(task, info);
    const current = activeTaskId === id;
    const editable = canEdit && !info.locked;
    const purchase = info.purchase;
    const rowImages: PortalImagePreviewItem[] = [
      ...demandPreviewItems(info.demandImages),
      ...info.externalImages.filter(image => image.source === 'request').map((image, i) => ({
        key: `request-${i}-${image.url}`, kind: 'external' as const, url: image.url, alt: `商品图 ${i + 1}`,
      })),
    ];
    const itemHeading = <span className="customer-portal__item-line">
      <strong>{info.itemName}</strong>
      {!priorityOff && info.priority !== 'normal' && <span className="customer-portal__priority" data-priority={info.priority}>{priorityLabels[info.priority]}</span>}
      {info.locked && <span className="customer-portal__lock-chip"><Lock size={10} aria-hidden="true" />已锁定</span>}
    </span>;
    const images = <PortalRowImageStrip items={rowImages} signedUrls={signedUrls} failedPaths={failedImagePaths}
      onImageError={handleSignedImageError} onOpenPreview={(items, index) => openPreview(info.itemName, items, index)} />;
    const statusBadge = <><span className="customer-portal__status" data-status={rowStatus}>{statusLabels[rowStatus]}</span>
        {rowStatus === 'pending' && info.executionStatus !== 'assigned' && <small className="customer-portal__exec">{executionLabels[info.executionStatus]}</small>}</>;
    const prices = <><span className="ui-mono">{money(info.referenceUnitPriceMinor)} × {info.quantityRequested}</span>
        {purchase ? <span className="ui-mono" data-kind="actual">实 {money(purchase.unitPriceMinor)} × {purchase.quantity}</span>
          : info.maxUnitPriceMinor != null && <span className="ui-mono" data-kind="cap">上限 {money(info.maxUnitPriceMinor)}</span>}</>;
    if (!meta) return <div className="portal-mobile-product" data-highlight={highlight.has(id) || undefined}>
      <button type="button" data-task-trigger={id} aria-current={current || undefined} onClick={() => requestOpenTask(id)}>
        <span className="portal-mobile-product__heading">{itemHeading}<span>{statusBadge}</span></span>
        <span className="portal-mobile-product__prices ui-mono">{prices}</span>
        {info.note && <small className="customer-portal__note-preview">{info.note}</small>}
      </button>
      {images}
    </div>;
    return <tr className="task-management-task-row customer-portal__row" data-flat-row={meta.hideCustomerRow || undefined}
      data-last-item={meta.isLastInCustomer || undefined} data-locked={info.locked || undefined}
      data-current={current || undefined} data-highlight={highlight.has(id) || undefined}
      onClick={event => { if (!isInteractiveRowTarget(event.target)) requestOpenTask(id); }}>
      <td>
        <button type="button" className="customer-portal__item-trigger" data-task-trigger={id}
          aria-current={current ? 'true' : undefined} onClick={() => requestOpenTask(id)}>
          {itemHeading}
          {info.note && <small className="customer-portal__note-preview">{info.note}</small>}
        </button>
        {images}
      </td>
      <td>
        {statusBadge}
      </td>
      <td className="customer-portal__money">
        {prices}
      </td>
      <td data-stop-row className="customer-portal__actions">
        {editable ? <span className="customer-portal__action-group">
          <Button variant="ghost" size="icon" scene={portalScene} className="size-8" aria-label={`编辑 ${info.itemName}`} title="编辑需求"
            onClick={() => requestOpenTask(id)}>
            <Pencil size={14} aria-hidden="true" />
          </Button>
          {canRemove && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__withdraw-action size-8"
            aria-label={`撤回 ${info.itemName}`} title="撤回需求" onClick={() => setRowWithdrawId(id)}>
            <Undo2 size={14} aria-hidden="true" />
          </Button>}
        </span> : info.locked ? <LockReasonPopover scene={portalScene} reason={info.lockReason} itemName={info.itemName} />
          : <span className="customer-portal__row-chevron" aria-hidden="true"><ChevronRight size={15} /></span>}
      </td>
    </tr>;
  }

  let detail: ReactNode = null;
  let detailTitle = '需求详情';
  if (panel.kind === 'task') {
    const task = taskMap.get(panel.taskId);
    const managedTask = managedMap.get(panel.taskId);
    if (task && managedTask) {
      const boothKey = taskBoothGroup(managedTask.row);
      const ownBoothTasks = managed.filter(item => taskBoothGroup(item.row) === boothKey)
        .flatMap(item => taskMap.get(item.row.taskId) ?? []);
      const owner = catalog?.locate(task.joinedBoothIds?.[0] ?? task.eventBoothId)?.booth
        ?? catalog?.joined.get(task.eventBoothId);
      const catalogItems = resolveBoothCatalogProducts(owner && { halls: [{ booths: [owner] }] }, {
        eventBoothId: task.eventBoothId,
        boothId: task.joinedBoothIds?.[0],
        joinedBoothId: task.joinedBoothIds?.[1],
      });
      const existingProducts = mergeBoothExistingProducts({
        catalogProducts: catalogItems,
        rows: ownBoothTasks,
        hideReferencePrice: fieldPolicy.referenceUnitPriceMinor === 'hidden',
        allowMaxPriceFallback: false,
      });
      detail = <TaskDetail scene={portalScene} compact={compact} key={task.taskId} task={task} existingProducts={existingProducts} managed={managedTask} portal={portal}
        canEdit={canEdit} canRemove={canRemove} fieldPolicy={fieldPolicy}
        editSessions={editSessions} actions={actions} onClose={requestClose} onOpenBooth={() => requestOpenBooth(managedTask)} onSaved={handleSaved}
        onRequestWithdraw={() => setRowWithdrawId(task.taskId)} onDirtyChange={reportDirty} />;
    } else {
      detail = <div className="customer-portal-detail" data-ui-scene={portalScene}>
        <p className="customer-portal-detail__hint" role="status">这项需求已不在清单中，可能已被撤回或调整。</p>
        <div className="customer-portal-detail__actions">
          <Button variant="secondary" size="md" scene={portalScene} onClick={requestClose}>返回清单</Button>
        </div>
      </div>;
    }
  } else if (panel.kind === 'booth') {
    const task = taskMap.get(panel.taskId);
    if (task) {
      const boothKey = taskBoothGroup(managedMap.get(task.taskId)!.row);
      const boothTasks = managed.filter(item => taskBoothGroup(item.row) === boothKey)
        .flatMap(item => taskMap.get(item.row.taskId) ?? []);
      const found = catalog?.locate(task.joinedBoothIds?.[0] ?? task.eventBoothId);
      const location = found && (found.hall.mapId === task.eventMapId || found.hall.day === task.eventDay)
        ? catalog?.usableHall(found.hall.id, found.hall.day) : undefined;
      const booth = found?.booth;
      detailTitle = `摊位 ${task.boothCode || '未匹配摊位'}`;
      detail = <BoothDetail scene={portalScene} compact={compact} key={boothKey} task={task} boothTasks={boothTasks} portal={portal}
        canEdit={canEdit} canAdd={canAdd && Boolean(location && booth)} actions={actions}
        onClose={requestClose} onOpenTask={requestOpenTask} onBoothPriorityUpdated={handleBoothPriorityUpdated}
        onAdd={location && booth ? () => requestQuickAdd(location, booth, task.joinedBoothIds ? task.boothCode : undefined) : undefined} />;
    }
  } else if (panel.kind === 'add' && catalog && ((canEdit && fieldPolicy.allowAdd) || addingSessionKey === panel.key)) {
    detailTitle = '新增需求';
    detail = <AddDemandForm scene={portalScene} compact={compact} client={client} token={token} key={panel.key} sessionKey={panel.key} sessions={addSessions} draft={getAddDraft(panel.key)}
      transitioning={addingSessionKey === panel.key} catalog={catalog} existingTasks={snapshot.tasks}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      fieldPolicy={fieldPolicy}
      effectiveAi={effectiveAi}
      priorityMode={priorityMode} allowedPriorities={allowedPriorities}
      frozenDays={portal.frozenDays} days={days}
      target={{ day: panel.day, hallId: panel.hallId, boothId: panel.boothId, joinedBoothCode: panel.joinedBoothCode, aiExpanded: panel.aiExpanded }}
      actions={actions} onClose={requestClose} onAdded={handleAdded} onDirtyChange={reportDirty} />;
  }

  const mobileSheetOpen = isPortalSheetOpen(panel.kind, detail !== null);
  const guard = pendingSwitch && dirty ? <div ref={guardRef} className="customer-portal-detail__guard" role="alertdialog"
    aria-labelledby={guardTitleId} aria-describedby={guardDescriptionId} tabIndex={-1}>
    <div>
      <strong id={guardTitleId}>当前编辑有尚未保存的修改</strong>
      <p id={guardDescriptionId}>切换到「{pendingSwitch.label}」会放弃未保存的内容。</p>
    </div>
    <div className="customer-portal-detail__guard-actions">
      <Button variant="secondary" size="sm" scene={portalScene} onClick={() => commitSwitch(pendingSwitch.run)}>放弃修改并切换</Button>
      <Button variant="ghost" size="sm" scene={portalScene} onClick={() => setPendingSwitch(undefined)}>留在当前编辑</Button>
    </div>
  </div> : null;

  const filterFields = <>
    <label className="customer-portal__filter">
      <span>活动日</span>
      <select value={day} onChange={event => setDay(event.currentTarget.value)}>
        <option value="">全部日期</option>
        {dayOptions.map(value => <option key={value} value={value}>{dayLabel(value, days)}</option>)}
        {hasUndated && <option value={noDay}>未指定日期</option>}
      </select>
    </label>
    <label className="customer-portal__filter">
      <span>展厅</span>
      <select value={hall} onChange={event => setHall(event.currentTarget.value)}>
        <option value="">全部展厅</option>
        {hallOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  </>;

  const effectiveTab = hasChatRooms ? activeTab : 'demands';
  const modePillLabel = canEdit
    ? '可编辑需求'
    : portal.writeLockReason === 'cutoff_locked'
      ? '已截单锁定'
      : portal.writeLockReason === 'realtime_import_disabled'
        ? '活动期只读'
        : '只读查看';
  const displayCustomerName = portal.customerName.trim() || '未命名客户';
  const portalUrl = (() => {
    if (!token) return window.location.href;
    try {
      return buildCustomerPortalUrl(window.location.origin, window.location.pathname, token);
    } catch {
      return '';
    }
  })();
  const hasIdentityOrPinControls = Boolean(
    portal.identity?.hasCollision || portal.identity?.canEditIdentity || portal.recoveryPin?.fromPublicIntake,
  );

  const modeBadges = <>
      {isLiveDirectThrough && (
        <span className="customer-portal__live-pill" role="status">
          <i className="customer-portal__live-dot" aria-hidden="true" />
          即时直通中
        </span>
      )}
      <span className="customer-portal__mode-pill" data-mode={canEdit ? 'editable' : 'read_only'}>
        {canEdit ? <Pencil size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
        {modePillLabel}
      </span>
  </>;
  const viewTabs = hasChatRooms ? (
        <nav className="customer-portal__view-tabs" role="tablist" aria-label="客户页视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'demands'}
            className="customer-portal__view-tab"
            data-active={effectiveTab === 'demands' || undefined}
            onClick={() => setActiveTab('demands')}
          >
            <ClipboardList size={15} aria-hidden="true" />
            <span>需求清单</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'chat'}
            className="customer-portal__view-tab"
            data-active={effectiveTab === 'chat' || undefined}
            onClick={() => setActiveTab('chat')}
          >
            <MessageSquare size={15} aria-hidden="true" />
            <span>现场聊天</span>
            <span className="customer-portal__view-tab-count ui-num">{portal.chatRooms.length}</span>
          </button>
        </nav>
      ) : null;
  // Claimed child portals may hide the event name; never render an empty title.
  const visibleEventTitle = portal && portal.showEventName !== false && portal.eventName.trim()
    ? portal.eventName : '我的需求清单';

  return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-mode={portal.accessMode}
    data-portal-state={portalState} data-active-tab={effectiveTab}>
    <PortalTopbar scene={portalScene}>
      <div className="customer-portal__identity">
        <strong className="customer-portal__event" title={visibleEventTitle}>{visibleEventTitle}</strong>
        <span className="customer-portal__customer">
          <span title={displayCustomerName}>{displayCustomerName}</span> 的需求清单
        </span>
      </div>
      {!isMobileTouch && modeBadges}
      {hasIdentityOrPinControls && (
        <Button
          variant="ghost"
          size="sm"
          scene={portalScene}
          className="customer-portal__notice-trigger"
          aria-label="名称、尾码与 6 位找回码设置"
          title="名称、尾码与 6 位找回码设置"
          onClick={() => setIdentityDialog({
            open: true,
            section: portal.identity?.hasCollision ? 'identity' : 'pin',
          })}
        >
          <KeyRound size={14} aria-hidden="true" />
          {!isMobileTouch && (
            portal.recoveryPin?.fromPublicIntake
              ? (portal.recoveryPin.enabled ? '找回码已设' : '名称 / 找回码')
              : '名称 / 尾码'
          )}
        </Button>
      )}
      <PortalTopbarNoticeSlot scene={portalScene} isMobileTouch={isMobileTouch} hasNotice={Boolean(activeNotice)}
        expiresAt={portal.expiresAt} onOpenNotice={() => setNoticeManualOpen(true)} />
      <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__refresh size-9" aria-label="刷新清单"
        title="刷新清单" disabled={refreshing} onClick={() => void load()}>
        <RotateCw size={15} aria-hidden="true" data-spinning={refreshing || undefined} />
      </Button>
    </PortalTopbar>

    <div className="customer-portal__main">
      <p className="customer-portal__sr" role="status" aria-live="polite">{announcement}</p>
      {effectiveTab === 'demands' && <>
        {portal.eventFinalized ? <section className="customer-portal__banner" data-tone="danger" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动已完成最终结算，清单仅供查看。</span>
        </section> : portal.eventClosed ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动已结束，清单仅供查看。如有疑问，请联系主办团队。</span>
        </section> : portal.accessMode === 'read_only' ? <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>此链接为只读查看，可随时了解现场进度。如需修改需求，请联系主办团队。</span>
        </section> : portal.writeLockReason === 'cutoff_locked' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>主办团队已开启截单锁定，当前仅供查看进度，暂不可修改需求。</span>
        </section> : portal.writeLockReason === 'realtime_import_disabled' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动进行中已暂停即时直通改单，未锁定需求暂不可修改，可实时查看现场进度。</span>
        </section> : null}
        {expiresSoon && formattedExpiry && <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>此链接将于 <span className="ui-num">{formattedExpiry}</span> 到期。</span>
        </section>}
        {portal.recoveryPin?.fromPublicIntake && (
          <PortalIntakeWelcomeBanner
            linkId={portal.linkId}
            portalUrl={portalUrl}
            recoveryPin={portal.recoveryPin}
            onOpenPinDialog={() => setIdentityDialog({ open: true, section: 'pin' })}
          />
        )}
        {portal.identity?.hasCollision && (
          <section className="customer-portal__banner" data-tone="info" role="status">
            <Info size={15} aria-hidden="true" />
            <span>
              当前活动存在同名客户，已为您自动附加尾码 <strong>#{portal.identity.nameSuffix}</strong>。可随时自定义尾码或修改名称以消除尾码。
            </span>
            {portal.identity.canEditIdentity !== false && (
              <Button
                variant="ghost"
                size="sm"
                scene={portalScene}
                onClick={() => setIdentityDialog({ open: true, section: 'identity' })}
              >
                修改名称 / 尾码
              </Button>
            )}
          </section>
        )}
      </>}
      {refreshError && <section className="customer-portal__banner" data-tone="warn" role="alert">
        <AlertTriangle size={15} aria-hidden="true" /><span>{refreshError}</span>
        <Button variant="ghost" size="sm" scene={portalScene} onClick={() => void load()}>重试</Button>
      </section>}
      {notice && <section className="customer-portal__notice" data-tone={notice.tone} role="status">
        <span>{notice.text}</span>
        <Button variant="ghost" size="icon" scene={portalScene} className="size-7" aria-label="关闭提示" onClick={() => setNotice(undefined)}>
          <X size={13} aria-hidden="true" />
        </Button>
      </section>}

      {!isMobileTouch && hasChatRooms && (
        <div className="customer-portal__view-bar" data-active-tab={effectiveTab}>
          {viewTabs}
          {effectiveTab === 'chat' && (
            <PortalChatRoomTabs
              rooms={portal.chatRooms}
              days={portal.days}
              selectedRoomId={activeChatRoomId}
              sendingRoomId={chatSendingRoomId}
              onSelectRoom={setSelectedChatRoomId}
              className="customer-portal__chat-rooms"
            />
          )}
        </div>
      )}

      {hasChatRooms && client && token && (
        <div className="customer-portal__chat-pane" hidden={effectiveTab !== 'chat'}>
          <CustomerPortalChatPanel scene={portalScene} mobileShell={isMobileTouch}
            client={client}
            token={token}
            portal={portal}
            days={portal.days}
            active={effectiveTab === 'chat'}
            selectedRoomId={activeChatRoomId}
            onSelectRoom={setSelectedChatRoomId}
            onSendingRoomChange={setChatSendingRoomId}
            hideRoomTabs={!isMobileTouch}
            onReloadPortal={() => void load()}
          />
        </div>
      )}

      <div className="customer-portal__demands-pane" hidden={effectiveTab !== 'demands'}>
      {isMobileTouch ? <MobilePortalSummary customer={displayCustomerName} badges={modeBadges} summary={summary} /> : <section className="customer-portal__kpi" aria-label="需求概览">
        <article className="customer-portal__kpi-card">
          <h2>需求总数</h2>
          <p className="customer-portal__kpi-value ui-num"><strong>{summary.total}</strong><span>项</span></p>
          <small className="ui-num">{summary.boothCount} 个摊位 · {summary.hallCount} 个展厅</small>
        </article>
        <article className="customer-portal__kpi-card">
          <h2>现场进度 <span className="ui-num">{progressPercent}%</span></h2>
          <p className="customer-portal__kpi-value ui-num"><strong>{summary.recorded}</strong><span>/ {summary.total} 项已记录</span></p>
          <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
          <div className="customer-portal__kpi-chips ui-num">
            <span data-tone="ok">已买到 {summary.purchased}</span>
            {summary.pendingAllocation > 0 && <span data-tone="info">待分配 {summary.pendingAllocation}</span>}
            {summary.partial > 0 && <span data-tone="warn">少货 {summary.partial}</span>}
            {summary.unavailable > 0 && <span data-tone="danger">无货 {summary.unavailable}</span>}
            <span>待执行 {summary.pending}</span>
          </div>
        </article>
        <article className="customer-portal__kpi-card">
          <h2>金额</h2>
          <dl className="customer-portal__kpi-money">
            <div><dt>计划预算</dt><dd className="ui-mono">{money(summary.plannedMinor)}</dd></div>
            <div><dt>实付小计</dt><dd className="ui-mono">{money(summary.actualMinor)}</dd></div>
          </dl>
          <small className="ui-num">
            {summary.plannedUnknown > 0 ? `${summary.plannedUnknown} 项未填参考价` : '按参考单价 × 数量估算'}
            {summary.actualUnknown > 0 ? ` · ${summary.actualUnknown} 项实付待定` : ''}
          </small>
        </article>
      </section>}

      <section className="customer-portal__toolbar" aria-label="筛选需求">
        <label className="customer-portal__search">
          <Search size={15} aria-hidden="true" />
          <span className="customer-portal__sr">搜索需求</span>
          <input type="search" value={query} placeholder="商品名、摊位号或社团名" onChange={event => setQuery(event.currentTarget.value)} />
          {query && <button type="button" className="customer-portal__search-clear" aria-label="清除搜索" onClick={() => setQuery('')}>
            <X size={13} aria-hidden="true" />
          </button>}
        </label>
        {isMobileTouch ? <MobilePortalFilters scene={portalScene} count={secondaryFilterCount} fields={filterFields}
          reset={() => { setDay(''); setHall(''); }} /> : compact ? <Popover>
          <PopoverTrigger className="customer-portal__filter-trigger" aria-label={`筛选${activeFilterCount ? `（已选 ${activeFilterCount} 项）` : ''}`}>
            <SlidersHorizontal size={14} aria-hidden="true" />筛选{activeFilterCount > 0 && <span className="ui-num">（{activeFilterCount}）</span>}
          </PopoverTrigger>
          <PopoverContent scene={portalScene} side="bottom" align="end" className="customer-portal-filter-popover w-[280px]">
            <PopoverTitle>筛选需求</PopoverTitle>
            <div className="customer-portal-filter-popover__fields">
              <label className="customer-portal__filter">
                <span>购买状态</span>
                <select value={status} onChange={event => setStatus(event.currentTarget.value as StatusFilter)}>
                  {statusFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {filterFields}
              {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>重置筛选</Button>}
            </div>
          </PopoverContent>
        </Popover> : <>
          <div className="customer-portal__status-scroll">
            <SegmentedControl<StatusFilter> aria-label="购买状态" size="sm" scene={portalScene} value={status} onValueChange={setStatus}>
              {statusFilters.map(([value, label]) => <SegmentedControlItem key={value} value={value}>{label}</SegmentedControlItem>)}
            </SegmentedControl>
          </div>
          <div className="customer-portal__filters">{filterFields}</div>
          {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>重置筛选</Button>}
        </>}
        {isMobileTouch && <div className="portal-mobile-status" role="group" aria-label="购买状态">
          {statusFilters.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value}
            onClick={() => setStatus(value)}>{label}</button>)}
        </div>}
        {!isMobileTouch && canAdd && <Button variant="primary" size="md" scene={portalScene} className="customer-portal__add" onClick={() => requestAdd()}>
          <Plus size={15} aria-hidden="true" />新增需求
        </Button>}
      </section>

      <div className="customer-portal__layout">
        <section className="customer-portal__list" aria-label="我的需求清单">
          <div className="customer-portal__list-meta ui-num" aria-live="polite">
            <strong>{filtered.length} 项需求</strong>
            {hasFilters && <span>共 {managed.length} 项</span>}
          </div>
          <div className="customer-portal__table-wrap">
            {filtered.length && isMobileTouch ? <MobilePortalStream tasks={filtered} halls={groupCatalog?.halls} frozenDays={portal.frozenDays}
              dayLabel={value => dayLabel(value, days)} priorityMode={priorityMode} activeTaskId={activeTaskId} onOpenBooth={requestOpenBooth}
              onQuickAdd={canAdd ? requestQuickAdd : undefined} renderProduct={task => renderRow(task)} /> : filtered.length ? <table className="task-management-table customer-portal__table" aria-label="我的需求清单">
              <thead><tr>
                <th scope="col">商品</th>
                <th scope="col">状态</th>
                <th scope="col">预算/实买</th>
                <th scope="col"><span className="customer-portal__sr">操作</span></th>
              </tr></thead>
              <TaskManagementGroups tasks={filtered} catalog={groupCatalog} colSpan={4} dayLabel={value => dayLabel(value, days)}
                selectedDay={day} hideCustomerRows showEmptyHalls={false} lockedDays={portal.frozenDays}
                priorityMode={priorityMode}
                activeTaskId={activeTaskId} activeBoothId={activeBoothId}
                onSelectBooth={requestOpenBooth} onQuickAddBooth={canAdd ? requestQuickAdd : undefined}
                renderTask={renderRow} />
            </table> : <div className="customer-portal__empty">
              <ClipboardList size={22} aria-hidden="true" />
              <p>{managed.length ? '没有符合筛选条件的需求。' : '目前还没有需求。'}</p>
              {managed.length > 0 ? <Button variant="tonal" size="sm" scene={portalScene} onClick={clearFilters}>清除筛选</Button>
                : canAdd && <Button variant="primary" size="sm" scene={portalScene} onClick={() => requestAdd()}>
                  <Plus size={14} aria-hidden="true" />新增需求
                </Button>}
            </div>}
          </div>
        </section>

        {!compact && <aside className="customer-portal__detail" aria-label="需求详情" aria-live="polite"
          onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
            if (event.key === 'Escape' && !event.defaultPrevented && panel.kind !== 'none') {
              event.preventDefault();
              requestClose();
            }
          }}>
          {guard}
          {detail ?? <div className="customer-portal__detail-placeholder">
            <ClipboardList size={24} aria-hidden="true" />
            <strong>选择一项需求查看详情</strong>
            <p>{detailPlaceholderText()}</p>
            {canAdd && <Button variant="primary" size="md" scene={portalScene} onClick={() => requestAdd()}>
              <Plus size={14} aria-hidden="true" />新增需求
            </Button>}
          </div>}
        </aside>}
      </div>
      </div>
    </div>

    {isMobileTouch && !mobileSheetOpen && <MobilePortalThumbBar scene={portalScene} tabs={viewTabs}
      count={summary.total} recorded={summary.recorded}
      onAdd={effectiveTab === 'demands' && canAdd ? () => requestAdd() : undefined}
      onAiAdd={effectiveTab === 'demands' && canUseAi ? () => requestAdd({ aiExpanded: true }) : undefined} />}
    {!isMobileTouch && compact && effectiveTab === 'demands' && canAdd && panel.kind === 'none' && <Button variant="primary" size="lg" scene={portalScene} className="customer-portal__fab"
      aria-label="新增需求" onClick={() => requestAdd()}>
      <Plus size={18} aria-hidden="true" />新增需求
    </Button>}

    {compact && <MobileBottomSheet open={mobileSheetOpen} title={detailTitle} scene={portalScene}
      beforeClose={() => {
        if (panel.kind === 'add' && (addingSessionKey === panel.key || addSessions.current.get(panel.key)?.submitting)) return false;
        if (!dirty) return true;
        requestClose();
        return false;
      }}
      onClose={requestClose}>
      {guard}
      {detail}
    </MobileBottomSheet>}

    <WithdrawDialog scene={portalScene} task={rowWithdrawTask}
      open={Boolean(canRemove && rowWithdrawTask && !rowWithdrawTask.locked)}
      onOpenChange={open => { if (!open) setRowWithdrawId(undefined); }} onConfirm={withdraw} />

    {activeNotice && <PortalNoticeDialog token={token ?? null} scene={portalScene} client={client} notice={activeNotice} expiresAt={portal.expiresAt} open={noticeOpen} mustRead={mustReadNotice}
      updated={noticeUpdated} onConfirm={confirmNotice} onClose={() => setNoticeManualOpen(false)} />}
    {hasIdentityOrPinControls && token && (
      <PortalIdentityPinDialog
        open={identityDialog.open}
        onOpenChange={open => setIdentityDialog(prev => ({ ...prev, open }))}
        token={token}
        portalUrl={portalUrl}
        identity={portal.identity ?? null}
        recoveryPin={portal.recoveryPin ?? null}
        initialSection={identityDialog.section}
        onUpdated={() => void load()}
      />
    )}
    <PortalImageLightbox open={lightbox !== null} title={lightbox?.title ?? '图片预览'} items={lightbox?.items ?? []}
      index={lightbox?.index ?? 0} signedUrls={signedUrls} failedPaths={failedImagePaths} onImageError={handleSignedImageError}
      onRetry={handleRetrySignedImage} onIndexChange={next => setLightbox(prev => prev ? { ...prev, index: next } : null)}
      onOpenChange={open => { if (!open) setLightbox(null); }} />
  </main>;
}
