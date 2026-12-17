import { customerNameKey, normalizeCustomerName, sortCustomerCandidates } from './customer-selection-memory.ts';

export type TaskEntryContinueMode = 'same_customer' | 'same_booth';
export type TaskEntrySource = 'general' | 'booth';
export type TaskEntryFocusTarget = 'hall' | 'booth' | 'customer' | 'product';

export type TaskEntryKeyAction =
  | 'submit_close'
  | 'submit_continue'
  | 'close'
  | 'prevent_enter_submit'
  | 'none';

export type TaskEntryProductSummaryInput = {
  name: string;
  price: string;
  quantity: string;
};

export type TaskEntryProductSummary = {
  itemCount: number;
  namedCount: number;
  knownTotalMinor: number | null;
  totalOverflow: boolean;
  unknownPriceCount: number;
};

export type FilteredCustomerIdentity = {
  customerName?: string;
  customerId?: string;
};

const FIELD_TEMP_CUSTOMER_STORAGE_PREFIX = 'sokubuy.field-temp.last-customer.v1';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function resolveBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readFieldTempLastCustomerName(
  scope: { userId: string; teamId: string; eventId: string },
  storage?: StorageLike | null,
): string {
  const target = resolveBrowserStorage(storage);
  if (!target) return '';
  try {
    return normalizeCustomerName(
      target.getItem(`${FIELD_TEMP_CUSTOMER_STORAGE_PREFIX}:${scope.userId}:${scope.teamId}:${scope.eventId}`),
    );
  } catch {
    return '';
  }
}

export function writeFieldTempLastCustomerName(
  scope: { userId: string; teamId: string; eventId: string },
  customerName: string,
  storage?: StorageLike | null,
): void {
  const target = resolveBrowserStorage(storage);
  if (!target) return;
  const key = `${FIELD_TEMP_CUSTOMER_STORAGE_PREFIX}:${scope.userId}:${scope.teamId}:${scope.eventId}`;
  const clean = normalizeCustomerName(customerName);
  try {
    if (!clean) target.removeItem(key);
    else target.setItem(key, clean);
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

/**
 * Resolve the filtered customer's canonical identity from loaded tasks.
 * Preserves `customerId` whenever the filtered display label maps to a single customer ID
 * (essential for collision-suffixed public-intake labels like `Alice #AB12`).
 */
export function resolveFilteredCustomerIdentity(
  rows: readonly { customerName: string; orderNoteCustomerId?: string }[],
  filterCustomer: string | readonly string[] | null | undefined,
): FilteredCustomerIdentity {
  let rawCustomer: string | null | undefined;
  if (typeof filterCustomer === 'string' || filterCustomer == null) {
    rawCustomer = filterCustomer;
  } else {
    const nonEmpty = filterCustomer.filter(item => normalizeCustomerName(item) !== '');
    const uniqueNames = new Set(nonEmpty.map(item => normalizeCustomerName(item)));
    rawCustomer = uniqueNames.size === 1 ? nonEmpty[0] : undefined;
  }
  const clean = normalizeCustomerName(rawCustomer);
  if (!clean) return {};
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.customerName === rawCustomer && row.orderNoteCustomerId) {
      ids.add(row.orderNoteCustomerId);
    }
  }
  return {
    customerName: clean,
    ...(ids.size === 1 ? { customerId: [...ids][0] } : {}),
  };
}

export function defaultTaskEntryContinueMode(source: TaskEntrySource): TaskEntryContinueMode {
  return source === 'booth' ? 'same_booth' : 'same_customer';
}

export function resolveInitialEntryCustomer(input: {
  filterCustomer?: string | null;
  lastSelectedCustomer?: string | null;
  rankedCustomers?: readonly string[];
}): string {
  const candidates = input.rankedCustomers ?? [];
  const canonicalFor = (raw: string) => {
    const key = customerNameKey(raw);
    if (!key) return '';
    const match = candidates.find(name => customerNameKey(name) === key);
    return match ?? normalizeCustomerName(raw);
  };
  const fromFilter = canonicalFor(input.filterCustomer ?? '');
  if (fromFilter) return fromFilter;
  const fromMemory = canonicalFor(input.lastSelectedCustomer ?? '');
  if (fromMemory) return fromMemory;
  return '';
}

export function selectQuickCustomerChips(input: {
  rankedCustomers: readonly string[];
  max?: number;
}): string[] {
  const limit = Math.max(0, input.max ?? 5);
  const seen = new Set<string>();
  const chips: string[] = [];
  for (const raw of input.rankedCustomers) {
    const clean = normalizeCustomerName(raw);
    const key = customerNameKey(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    chips.push(clean);
    if (chips.length >= limit) break;
  }
  return chips;
}

export function resolveTaskEntryInitialFocus(input: {
  hasHall: boolean;
  hallCount: number;
  hasBooth: boolean;
  hasCustomer: boolean;
}): TaskEntryFocusTarget {
  if (!input.hasHall && input.hallCount > 1) return 'hall';
  if (!input.hasBooth) return 'booth';
  if (!input.hasCustomer) return 'customer';
  return 'product';
}

export function resolvePostContinueFocus(mode: TaskEntryContinueMode): 'booth' | 'customer' {
  return mode === 'same_booth' ? 'customer' : 'booth';
}

function parseOptionalNonNegativeInt(raw: string): number | null {
  const text = raw.normalize('NFKC').trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parsePositiveQuantity(raw: string): number {
  const text = raw.normalize('NFKC').trim();
  if (!text || !/^\d+$/.test(text)) return 1;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000 ? value : 1;
}

export function summarizeTaskEntryProducts(
  products: readonly TaskEntryProductSummaryInput[],
): TaskEntryProductSummary {
  let namedCount = 0;
  let totalExact = 0n;
  let pricedCount = 0;
  let unknownPriceCount = 0;
  for (const product of products) {
    if (product.name.trim()) namedCount += 1;
    const price = parseOptionalNonNegativeInt(product.price);
    if (price === null) {
      unknownPriceCount += 1;
      continue;
    }
    const qty = parsePositiveQuantity(product.quantity);
    pricedCount++;
    totalExact += BigInt(price) * BigInt(qty);
  }
  const totalOverflow = totalExact > BigInt(Number.MAX_SAFE_INTEGER);
  return {
    itemCount: products.length,
    namedCount,
    knownTotalMinor: totalOverflow || pricedCount === 0 ? null : Number(totalExact),
    totalOverflow,
    unknownPriceCount,
  };
}

export function summarizeBoothNoteStrip(input: {
  text?: string | null;
  existingImageCount: number;
  pendingImageCount: number;
  maxPreviewChars?: number;
}): {
  hasContent: boolean;
  preview: string;
  totalImageCount: number;
} {
  const maxChars = Math.max(12, input.maxPreviewChars ?? 42);
  const collapsed = (input.text ?? '').replace(/\s+/gu, ' ').trim();
  const chars = [...collapsed];
  const preview = chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : collapsed;
  const totalImageCount = Math.max(0, input.existingImageCount) + Math.max(0, input.pendingImageCount);
  return {
    hasContent: Boolean(preview || totalImageCount > 0),
    preview,
    totalImageCount,
  };
}

export function classifyTaskEntryKeyDown(input: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  targetTag: string;
  targetType?: string;
  hasOpenPopup: boolean;
  inMobileSheet: boolean;
}): TaskEntryKeyAction {
  if (input.defaultPrevented || input.isComposing || input.keyCode === 229) return 'none';
  if (input.key === 'Enter' && (input.ctrlKey || input.metaKey) && !input.altKey) {
    return input.shiftKey ? 'submit_continue' : 'submit_close';
  }
  if (input.key === 'Escape' && !input.ctrlKey && !input.metaKey && !input.altKey && !input.shiftKey) {
    if (input.hasOpenPopup || input.inMobileSheet) return 'none';
    return 'close';
  }
  if (input.key === 'Enter' && !input.ctrlKey && !input.metaKey && !input.altKey && !input.shiftKey) {
    const tag = input.targetTag.toUpperCase();
    const type = (input.targetType ?? '').toLowerCase();
    if (
      tag === 'INPUT'
      && type !== 'submit'
      && type !== 'button'
      && type !== 'checkbox'
      && type !== 'radio'
      && !input.hasOpenPopup
    ) {
      return 'prevent_enter_submit';
    }
  }
  return 'none';
}

export function shouldTriggerAddTaskHotkey(input: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  isEditableTarget: boolean;
  hasOpenOverlay: boolean;
  canAdd: boolean;
  isAlreadyAdding: boolean;
  isMobile: boolean;
}): boolean {
  if (
    input.isMobile
    || !input.canAdd
    || input.isAlreadyAdding
    || input.isEditableTarget
    || input.hasOpenOverlay
    || input.isComposing
    || input.keyCode === 229
    || input.ctrlKey
    || input.metaKey
    || input.altKey
    || input.shiftKey
  ) {
    return false;
  }
  return input.key.toLowerCase() === 'n';
}

export function formatTaskEntryShortcut(isMac: boolean, action: 'submit' | 'continue'): string {
  if (action === 'continue') return isMac ? '⇧⌘↵' : '⇧Ctrl↵';
  return isMac ? '⌘↵' : 'Ctrl↵';
}

export function buildFieldTempCustomerChips(input: {
  existingCustomers: readonly string[];
  taskCounts: ReadonlyMap<string, number>;
  lastSelected?: string | null;
  defaultLabel?: string;
  max?: number;
}): string[] {
  const defaultLabel = normalizeCustomerName(input.defaultLabel ?? '现场追加');
  const limit = Math.max(1, input.max ?? 5);
  const ranked = sortCustomerCandidates(input.existingCustomers, input.taskCounts, input.lastSelected);
  const seen = new Set<string>();
  const chips: string[] = [];
  const push = (raw: string) => {
    const clean = normalizeCustomerName(raw);
    const key = customerNameKey(clean);
    if (!key || seen.has(key) || chips.length >= limit) return;
    seen.add(key);
    chips.push(clean);
  };
  if (defaultLabel) push(defaultLabel);
  for (const name of ranked) push(name);
  return chips;
}
