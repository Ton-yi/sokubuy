import type { DemandPriority, EventPriorityMode } from '../../domain/priority.ts';
import { type MutableRefObject, useEffect, useState } from 'react';
import {
  type CustomerPortalBoothPriorityInput, type CustomerPortalDemandImageUploadResult,
  type CustomerPortalDemandImageUploadScope, getCustomerPortalAnonClient, parseCustomerPortalHash,
  type CustomerPortalAddDraft, type CustomerPortalAddResult, type CustomerPortalEditPatch,
  type CustomerPortalEditResult, type CustomerPortalFieldPolicy, type CustomerPortalTask,
  type EffectivePortalAiPolicy, type CustomerPortalActiveNotice, sameCustomerPortalDemandImages,
  type CustomerPortalCatalog, type CustomerPortalFieldMode, type CustomerPortalScopeHallInfo, discardCustomerPortalDemandImages,
} from '../../lib/customer-portal.ts';
import type { portalCatalogIndex } from '../../lib/customer-portal/portal-booth-dictionary-cache.ts';
import { validateItemName, validateNote } from '../../lib/customer-portal/codec.ts';
import type {
  detectPublicAutofillUrlFromInput, PortalCroppedImageDraft, PortalProductRow,
  PortalSubmissionPreparedResult,
} from '../../lib/tweet-ai-entry-adapters.ts';
import type {
  DemandImageDraft, PortalImagePreviewItem, SignedDemandImageEntry,
} from '../PortalDemandImages.tsx';
import type { ProductQuickPreset } from '../../lib/team-product-quick-presets.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { managedTaskStatus, type ManagedTask } from '../../lib/task-management.ts';
import { getLocale, type SupportedLocale } from '../../i18n/index.ts';
import {
  getPortalTranslator, portalDayLabel, portalFieldLabels, portalFormatTime, portalPriorityLabel,
} from '../../i18n/portal.ts';

export type Phase = 'loading' | 'ready' | 'invalid' | 'unavailable';
export type StatusFilter = 'all' | 'pending' | 'pending_allocation' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
export type TaskStatus = Exclude<StatusFilter, 'all'>;
export type AddTarget = { day?: string | null; hallId?: string; boothId?: string; boothCode?: string; joinedBoothCode?: string; aiExpanded?: boolean };
export type Panel =
  | { kind: 'none' }
  | { kind: 'task'; taskId: string }
  | { kind: 'booth'; taskId: string }
  | ({ kind: 'add'; key: number } & AddTarget);
export type PendingSwitch = { label: string; run: () => void };
export type Notice = { tone: 'ok' | 'warn' | 'danger'; text: string };
export type EditFields = {
  itemName: string; quantity: string; reference: string; max: string; priority: DemandPriority; note: string;
  demandImages: string[];
};
export type FieldKey = keyof EditFields;
export type Choice = 'mine' | 'theirs';
export type ProductDraft = PortalProductRow;
export type LocalCatalogDraft = PortalCroppedImageDraft;
export type EditSession = {
  base: CustomerPortalTask;
  fields: EditFields;
  conflict: boolean;
  showDiff: boolean;
  choices: Partial<Record<FieldKey, Choice>>;
  error: string;
  attempt?: { payload: string; id: string };
};
export type PortalAddAttempt = {
  draftKey: string;
  aiFiles?: readonly File[];
  payload: string;
  id: string;
  prepared?: PortalSubmissionPreparedResult;
};
export type AddSession = {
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
  /** `warn` shows the feedback in the soft amber style, e.g. when AI found something outside the open scope. */
  feedbackTone?: 'info' | 'warn';
  attempt?: PortalAddAttempt;
};

type BoothPriorityUpdateResult = { eventBoothId: string; eventDay: string | null; priority: DemandPriority;
  updatedTaskVersions: Record<string, string>; revision: string };
export type PortalActions = {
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
  ensureDayLoaded?: (day: string | null) => Promise<CustomerPortalCatalog | null> | void;
};

export type AddDemandFormProps = {
  aiBoothNoteEnabled?: boolean;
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
  allowedEventDays?: readonly string[] | null;
  allowedHalls?: readonly CustomerPortalScopeHallInfo[] | null;
  target: AddTarget;
  actions: PortalActions;
  onClose: () => void;
  onAdded: (taskIds: readonly string[], message: string, options?: { keepOpen: boolean }) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  detectSourceUrl: typeof detectPublicAutofillUrlFromInput;
};

export const EMPTY_QUICK_PRESETS: readonly ProductQuickPreset[] = [];
export const MAX_PRODUCTS = 50;

export const INVALID_MESSAGE = '此分享链接无效、已过期或已被主办团队撤销。';
export const noDay = 'undated';
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const expiryPartsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });

export const statusLabels: Record<TaskStatus, string> = {
  pending: '待执行', pending_allocation: '待分配', purchased: '已买到', partial: '少货', unavailable: '无货', cancelled: '已取消',
};
export const baseStatusFilters: readonly [StatusFilter, string][] = [
  ['all', '全部'], ['pending', statusLabels.pending], ['purchased', statusLabels.purchased],
  ['partial', statusLabels.partial], ['unavailable', statusLabels.unavailable], ['cancelled', statusLabels.cancelled],
];
export const statusFiltersWithAllocation: readonly [StatusFilter, string][] = [
  ['all', '全部'], ['pending', statusLabels.pending], ['pending_allocation', statusLabels.pending_allocation],
  ['purchased', statusLabels.purchased], ['partial', statusLabels.partial],
  ['unavailable', statusLabels.unavailable], ['cancelled', statusLabels.cancelled],
];
export const executionLabels: Record<CustomerPortalTask['executionStatus'], string> = {
  assigned: '等待前往', en_route: '前往中', queuing: '排队中', buying: '购买中', done: '已完成',
};
export function money(value: number | bigint | null | undefined): string {
  return value == null ? '—' : yen.format(value);
}

export function dayLabel(day: string | null | undefined, days: readonly string[], locale: SupportedLocale = getLocale()): string {
  return portalDayLabel(day, days, locale);
}

export function formatTime(value: string | null | undefined, locale: SupportedLocale = getLocale()): string {
  return portalFormatTime(value, locale);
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

export function normalizeDigits(value: string): string {
  return value.normalize('NFKC').replace(/[,\s，]/gu, '').replace(/^[¥]/u, '');
}

export function parseAmount(
  value: string,
  label: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
  locale: SupportedLocale = getLocale(),
): number | null {
  const text = normalizeDigits(value);
  if (!text) return null;
  const t = getPortalTranslator(locale);
  if (!/^\d+$/u.test(text)) throw new Error(t('errIntegerRequired', { label }));
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(t('errAmountRange', { label, min: min.toLocaleString('ja-JP'), max: max.toLocaleString('ja-JP') }));
  }
  return parsed;
}

/** Validate both the editable form and the confirmed AI rows before starting image uploads. */
export function validatePortalOrder(
  props: Pick<AddDemandFormProps, 'fieldPolicy' | 'allowedPriorities'>,
  fields: { showPriority: boolean; showNote: boolean; priority: DemandPriority | '' },
  note: string,
  products: readonly { name: string; quantity: string; price: string; cap: string; croppedFiles: File[] }[],
) {
  const locale = getLocale();
  const t = getPortalTranslator(locale);
  const fieldLabels = portalFieldLabels(locale);
  const { fieldPolicy, allowedPriorities } = props;
  const { showPriority, priority, showNote } = fields;
  if (showPriority && fieldPolicy.priority === 'required' && (!priority || !allowedPriorities.includes(priority))) {
    throw new Error(t('errRequiredSelectField', { field: fieldLabels.priority }));
  }
  if (showNote && fieldPolicy.note === 'required' && !note.trim()) {
    throw new Error(t('errRequiredField', { field: fieldLabels.note }));
  }
  if (showNote && note) validateNote(note);
  if (!products.length || products.length > MAX_PRODUCTS) throw new Error(t('errCheckInput'));
  return products.map((product, index) => {
    const multi = products.length > 1;
    const itemIndex = index + 1;
    const fieldLabel = (field: string) => multi ? t('indexedFieldLabel', { index: itemIndex, field }) : field;
    const name = product.name.trim();
    if (!name) throw new Error(multi ? t('errIndexedItemNameRequired', { index: itemIndex }) : t('errItemNameRequired'));
    validateItemName(name);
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
      croppedFiles: product.croppedFiles,
    };
    if (fieldPolicy.referenceUnitPriceMinor !== 'hidden') {
      const ref = parseAmount(product.price, fieldLabel(fieldLabels.reference), 0, Number.MAX_SAFE_INTEGER, locale);
      if (fieldPolicy.referenceUnitPriceMinor === 'required' && ref == null) {
        throw new Error(multi ? t('errIndexedItemRefRequired', { index: itemIndex }) : t('errItemRefRequired'));
      }
      item.referenceUnitPriceMinor = ref;
    }
    if (fieldPolicy.maxUnitPriceMinor !== 'hidden') {
      const cap = parseAmount(product.cap, fieldLabel(fieldLabels.max), 0, Number.MAX_SAFE_INTEGER, locale);
      if (fieldPolicy.maxUnitPriceMinor === 'required' && cap == null) {
        throw new Error(multi ? t('errIndexedItemCapRequired', { index: itemIndex }) : t('errItemCapRequired'));
      }
      item.maxUnitPriceMinor = cap;
    }
    return item;
  });
}

export function softAmount(value: string): number | null {
  try { return parseAmount(value, '', 0); } catch { return null; }
}

export function taskStatus(task: ManagedTask, info?: CustomerPortalTask): TaskStatus {
  const base = managedTaskStatus(task) as TaskStatus;
  if (base === 'pending' && info?.pendingAllocation) return 'pending_allocation';
  return base;
}
export function useMediaQuery(query: string): boolean {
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
export function noticeKeyOf(linkId: string, notice: CustomerPortalActiveNotice): string {
  return `${linkId}:${notice.version}:${notice.contentHash}`;
}

export const fieldLabels: Record<FieldKey, string> = {
  itemName: '商品名称', quantity: '需求数量', reference: '参考单价', max: '单价上限', priority: '优先级', note: '备注',
  demandImages: '需求附图',
};
export const fieldKeys: readonly FieldKey[] = ['itemName', 'quantity', 'reference', 'max', 'priority', 'note', 'demandImages'];
export function fieldsOf(task: CustomerPortalTask): EditFields {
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

export function sameField(key: FieldKey, a: EditFields, b: EditFields): boolean {
  if (key === 'demandImages') return sameCustomerPortalDemandImages(a.demandImages, b.demandImages);
  return comparable(key, a[key]) === comparable(key, b[key]);
}

export function displayField(key: FieldKey, fields: EditFields, locale: SupportedLocale = getLocale()): string {
  const t = getPortalTranslator(locale);
  if (key === 'demandImages') return fields.demandImages.length ? t('displayAttachedImages', { count: fields.demandImages.length }) : t('displayNoImages');
  if (key === 'priority') return portalPriorityLabel(fields.priority, locale);
  const value = fields[key];
  if (key === 'reference' || key === 'max') {
    const amount = softAmount(value);
    return amount == null ? t('displayUnfilled') : money(amount);
  }
  return value.trim() || (key === 'note' ? t('displayNoNote') : '—');
}
export function fieldModeOf(key: FieldKey, policy: CustomerPortalFieldPolicy): CustomerPortalFieldMode {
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

export const SIGN_BATCH_SIZE = 50;
const DISCARD_BATCH_SIZE = 20;

export function demandPreviewItems(paths: readonly string[], locale: SupportedLocale = getLocale()): PortalImagePreviewItem[] {
  const t = getPortalTranslator(locale);
  return paths.map((path, i) => ({ key: path, kind: 'demand', path, alt: t('demandImageAlt', { index: i + 1 }) }));
}

export function revokeLocalImages(images: readonly PortalCroppedImageDraft[] | undefined) {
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

export function clearAddSessionsWithRevoke(sessions: Map<number, AddSession>) {
  for (const session of sessions.values()) revokeAddSessionUrls(session);
  sessions.clear();
}

export function discardPathsFor(client: ReturnType<typeof getCustomerPortalAnonClient>, token: ReturnType<typeof parseCustomerPortalHash>,
  paths: readonly string[]) {
  if (!client || !token) return;
  for (let i = 0; i < paths.length; i += DISCARD_BATCH_SIZE) {
    void discardCustomerPortalDemandImages(client, token, paths.slice(i, i + DISCARD_BATCH_SIZE)).catch(() => undefined);
  }
}

export function imageExpiryMs(expiresAt: string) {
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) ? parsed : Date.now() + 5 * 60_000;
}
