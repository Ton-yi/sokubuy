import { allowedPrioritiesForEventMode, highestPriority, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import type { TaskEntryCustomerDraft, TaskEntryItemDraft } from './task-entry.ts';
import { taskEntryAmount } from './task-management-stage-8l.ts';
import type { TweetAiAdapterConfirmedProduct } from './tweet-ai-entry-adapters.ts';

export const MAX_MULTI_CUSTOMERS = 50;
export const MAX_SHARED_PRODUCTS = 50;
export const MAX_TOTAL_MULTI_CUSTOMER_ITEMS = 100;
const MAX_QUANTITY = 1_000_000;

export type EntryDraftImage = { id: number; file: File };
export type SharedBoothProduct = { id: number; name: string; price: string; productImages: EntryDraftImage[]; productImagesHd?: boolean };
export type CustomerProductSelection = { checked: boolean; quantity: string; cap: string };
export type EntryCustomerSlot = {
  id: number; customerName: string; customerId?: string; priority: DemandPriority;
  orderNote: string; orderPictures: EntryDraftImage[]; orderNoteImagesHd: boolean;
  selections: Readonly<Record<number, CustomerProductSelection>>;
};
export type MultiCustomerEntryState = { products: SharedBoothProduct[]; customers: EntryCustomerSlot[]; focusedCustomerId: number };
export type CustomerSlotSummary = {
  customerId: number; displayName: string; isPlaceholderName: boolean; selectedItemCount: number;
  totalPieces: number; knownTotalMinor: number | null; unknownPriceCount: number;
  hasPendingPrice: boolean; totalOverflow: boolean; isProductless: boolean;
};
export type BoothSummaryProductRow = {
  productId: number; name: string; isUnnamed: boolean; referenceUnitPriceMinor: number | null;
  totalQuantity: number; subtotalMinor: number | null; subtotalOverflow: boolean;
  allocations: { customerSlotId: number; displayName: string; quantity: number }[];
};
export type MultiCustomerBoothSummary = {
  customerCount: number; productRows: BoothSummaryProductRow[];
  productlessCustomers: { customerSlotId: number; displayName: string }[];
  totalProductCount: number; totalPieces: number; knownTotalMinor: number | null;
  totalOverflow: boolean; unknownPriceProductCount: number; hasPendingPrice: boolean;
  highestPriority: DemandPriority | null;
};

const blankProduct = (id: number): SharedBoothProduct => ({ id, name: '', price: '', productImages: [] });
const makeSelection = (checked: boolean, quantity = '1'): CustomerProductSelection => ({ checked, quantity, cap: '' });
const effectivePriority = (priority: DemandPriority, mode: EventPriorityMode): DemandPriority =>
  allowedPrioritiesForEventMode(mode).includes(priority) ? priority : 'normal';
const isSharedProductBlank = (p: SharedBoothProduct) => !p.name.trim() && !p.price.trim() && p.productImages.length === 0;
const mapCustomer = (s: MultiCustomerEntryState, id: number, fn: (c: EntryCustomerSlot) => EntryCustomerSlot): MultiCustomerEntryState =>
  ({ ...s, customers: s.customers.map(c => (c.id === id ? fn(c) : c)) });

function parseOptionalNonNegativeInt(raw: string): number | null {
  const text = raw.normalize('NFKC').trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parsePositiveQuantity(raw: string): number {
  const value = parseOptionalNonNegativeInt(raw);
  return value !== null && value >= 1 && value <= MAX_QUANTITY ? value : 1;
}

function isProductBlankForAll(p: SharedBoothProduct, customers: readonly EntryCustomerSlot[]): boolean {
  if (!isSharedProductBlank(p)) return false;
  return customers.every(c => {
    const sel = c.selections[p.id], qty = sel?.quantity.normalize('NFKC').trim() ?? '';
    return !sel || (!sel.cap.trim() && (qty === '' || qty === '1'));
  });
}

export const isMultiCustomerMode = (state: MultiCustomerEntryState) => state.customers.length > 1;
export const getFocusedCustomer = (state: MultiCustomerEntryState) =>
  state.customers.find(c => c.id === state.focusedCustomerId) ?? state.customers[0]!;
export const getProductSelectedCustomerCount = (state: MultiCustomerEntryState, productId: number) =>
  state.customers.reduce((n, c) => n + (c.selections[productId]?.checked ? 1 : 0), 0);
export const requiresSharedProductDeleteConfirm = (state: MultiCustomerEntryState, productId: number) =>
  isMultiCustomerMode(state) && getProductSelectedCustomerCount(state, productId) >= 2;

export function createInitialEntryState(input: {
  customerName: string; customerId?: string; priority?: DemandPriority; allocateId: () => number;
}): MultiCustomerEntryState {
  const productId = input.allocateId(), customerId = input.allocateId();
  return {
    products: [blankProduct(productId)],
    customers: [{
      id: customerId, customerName: input.customerName, ...(input.customerId ? { customerId: input.customerId } : {}),
      priority: input.priority ?? 'normal', orderNote: '', orderPictures: [], orderNoteImagesHd: false,
      selections: { [productId]: makeSelection(true) },
    }],
    focusedCustomerId: customerId,
  };
}

export function setFocusedCustomer(state: MultiCustomerEntryState, customerId: number): MultiCustomerEntryState {
  return state.focusedCustomerId === customerId || !state.customers.some(c => c.id === customerId)
    ? state : { ...state, focusedCustomerId: customerId };
}

export function addCustomerSlot(state: MultiCustomerEntryState, allocateId: () => number, maxCustomers = MAX_MULTI_CUSTOMERS): MultiCustomerEntryState {
  if (state.customers.length >= maxCustomers) return state;
  const source = getFocusedCustomer(state), newId = allocateId();
  const selections = Object.fromEntries(state.products.map(p => [p.id, makeSelection(true, source.selections[p.id]?.quantity ?? '1')]));
  return {
    ...state, focusedCustomerId: newId,
    customers: [...state.customers, {
      id: newId, customerName: '', priority: source.priority, orderNote: '', orderPictures: [], orderNoteImagesHd: false, selections,
    }],
  };
}

export function removeCustomerSlot(
  state: MultiCustomerEntryState, targetCustomerId: number, allocateId: () => number, options?: { requireTaskProducts?: boolean },
): MultiCustomerEntryState {
  if (state.customers.length <= 1) return state;
  const targetIdx = state.customers.findIndex(c => c.id === targetCustomerId);
  if (targetIdx < 0) return state;
  const remaining = state.customers.filter(c => c.id !== targetCustomerId);
  const nextFocusedId = state.focusedCustomerId === targetCustomerId ? remaining[Math.max(0, targetIdx - 1)]!.id : state.focusedCustomerId;
  if (remaining.length > 1) return { ...state, customers: remaining, focusedCustomerId: nextFocusedId };

  const sole = remaining[0]!, requireProducts = options?.requireTaskProducts ?? true;
  const checked = state.products.filter(p => sole.selections[p.id]?.checked);
  const nonEmpty = checked.length > 0 || !requireProducts ? [] : state.products.filter(p => !isSharedProductBlank(p));
  const nextProducts = checked.length > 0 ? checked : !requireProducts ? [] : nonEmpty.length > 0 ? nonEmpty : [blankProduct(allocateId())];
  const nextSelections = Object.fromEntries(nextProducts.map(p => {
    const prev = sole.selections[p.id];
    return [p.id, { checked: true, quantity: prev?.quantity ?? '1', cap: prev?.cap ?? '' }];
  }));
  return { products: nextProducts, customers: [{ ...sole, selections: nextSelections }], focusedCustomerId: sole.id };
}

export function updateCustomerSlot(state: MultiCustomerEntryState, customerId: number, patch: Partial<Omit<EntryCustomerSlot, 'id' | 'selections'>>) {
  return mapCustomer(state, customerId, c => ({ ...c, ...patch }));
}

export function addSharedProduct(state: MultiCustomerEntryState, allocateId: () => number, maxProducts = MAX_SHARED_PRODUCTS): MultiCustomerEntryState {
  if (state.products.length >= maxProducts) return state;
  const next = blankProduct(allocateId());
  return {
    ...state, products: [...state.products, next],
    customers: state.customers.map(c => ({ ...c, selections: { ...c.selections, [next.id]: makeSelection(c.id === state.focusedCustomerId) } })),
  };
}

export function updateSharedProduct(state: MultiCustomerEntryState, productId: number, patch: Partial<Omit<SharedBoothProduct, 'id'>>) {
  return { ...state, products: state.products.map(p => (p.id === productId ? { ...p, ...patch } : p)) };
}

export function removeSharedProduct(state: MultiCustomerEntryState, productId: number, options?: { requireTaskProducts?: boolean }): MultiCustomerEntryState {
  if ((options?.requireTaskProducts ?? true) && state.products.length <= 1) return state;
  return {
    ...state, products: state.products.filter(p => p.id !== productId),
    customers: state.customers.map(c => {
      if (!Object.hasOwn(c.selections, productId)) return c;
      const { [productId]: _removed, ...rest } = c.selections;
      return { ...c, selections: rest };
    }),
  };
}

export function updateCustomerSelection(
  state: MultiCustomerEntryState, customerId: number, productId: number, patch: Partial<CustomerProductSelection>,
): MultiCustomerEntryState {
  return mapCustomer(state, customerId, c => ({
    ...c, selections: { ...c.selections, [productId]: { ...(c.selections[productId] ?? makeSelection(false)), ...patch } },
  }));
}

export function toggleCustomerProductSelection(
  state: MultiCustomerEntryState, customerId: number, productId: number, checked?: boolean,
): MultiCustomerEntryState {
  const target = state.customers.find(c => c.id === customerId);
  return updateCustomerSelection(state, customerId, productId, { checked: checked ?? !(target?.selections[productId]?.checked ?? false) });
}

export function applyAiProductsToMultiCustomerState(
  state: MultiCustomerEntryState, aiProducts: readonly TweetAiAdapterConfirmedProduct[],
  allocateId: () => number, maxProducts = MAX_SHARED_PRODUCTS,
): { state: MultiCustomerEntryState; addedProductIds: number[]; truncatedCount: number } {
  const valid = aiProducts.filter(item => item.name.trim().length > 0);
  if (!valid.length) return { state, addedProductIds: [], truncatedCount: 0 };
  const replaceBlank = state.products.length > 0 && state.products.every(p => isProductBlankForAll(p, state.customers));
  const base = replaceBlank ? [] : state.products;
  const toAdd = valid.slice(0, Math.max(0, maxProducts - base.length));
  const added = toAdd.map(item => ({
    product: {
      id: allocateId(), name: item.name.trim(),
      price: item.referenceUnitPriceMinor != null ? String(item.referenceUnitPriceMinor) : '',
      productImages: item.croppedImageFile ? [{ id: allocateId(), file: item.croppedImageFile }] : [],
    },
    quantity: String(Number.isFinite(item.quantity) ? Math.max(1, Math.min(MAX_QUANTITY, Math.trunc(item.quantity))) : 1),
  }));
  const nextCustomers = state.customers.map(c => {
    const focused = c.id === state.focusedCustomerId;
    const selections: Record<number, CustomerProductSelection> = replaceBlank ? {} : { ...c.selections };
    for (const { product, quantity } of added) selections[product.id] = focused ? makeSelection(true, quantity) : makeSelection(false);
    return { ...c, selections };
  });
  return {
    state: { ...state, products: [...base, ...added.map(e => e.product)], customers: nextCustomers },
    addedProductIds: added.map(e => e.product.id),
    truncatedCount: Math.max(0, valid.length - toAdd.length),
  };
}

function summarizeQtyPrice(items: { price: string; qty: number }[]) {
  let totalPieces = 0, priced = 0, unknown = 0, totalExact = 0n;
  for (const { price, qty } of items) {
    totalPieces += qty;
    const unit = parseOptionalNonNegativeInt(price);
    if (unit === null) unknown += 1;
    else { priced += 1; totalExact += BigInt(unit) * BigInt(qty); }
  }
  const totalOverflow = totalExact > BigInt(Number.MAX_SAFE_INTEGER);
  return { totalPieces, unknown, totalOverflow, knownTotalMinor: totalOverflow || priced === 0 ? null : Number(totalExact) };
}

export function isSelectionProductActive(p: SharedBoothProduct, sel: CustomerProductSelection | undefined, requireTaskProducts: boolean): boolean {
  if (!sel?.checked) return false;
  if (requireTaskProducts) return true;
  const qty = sel.quantity.trim();
  return Boolean(p.name.trim() || p.price.trim() || p.productImages.length || sel.cap.trim() || (qty && qty !== '1'));
}

export function summarizeCustomerSlot(state: MultiCustomerEntryState, customer: EntryCustomerSlot, index: number, requireTaskProducts = true): CustomerSlotSummary {
  const trimmedName = customer.customerName.trim();
  const checked = state.products.flatMap(p => {
    const sel = customer.selections[p.id];
    return isSelectionProductActive(p, sel, requireTaskProducts) ? [{ price: p.price, qty: parsePositiveQuantity(sel!.quantity) }] : [];
  });
  const agg = summarizeQtyPrice(checked);
  return {
    customerId: customer.id, displayName: trimmedName || `客户 ${index + 1}`, isPlaceholderName: !trimmedName,
    selectedItemCount: checked.length, totalPieces: agg.totalPieces, knownTotalMinor: agg.knownTotalMinor,
    unknownPriceCount: agg.unknown, hasPendingPrice: agg.unknown > 0, totalOverflow: agg.totalOverflow, isProductless: checked.length === 0,
  };
}

export function summarizeMultiCustomerBooth(state: MultiCustomerEntryState, priorityMode: EventPriorityMode, requireTaskProducts = true): MultiCustomerBoothSummary {
  const names = state.customers.map((c, idx) => c.customerName.trim() || `客户 ${idx + 1}`);
  const productRows: BoothSummaryProductRow[] = [];
  const aggInputs: { price: string; qty: number }[] = [];
  for (const product of state.products) {
    const allocations = state.customers.flatMap((c, idx) => {
      const sel = c.selections[product.id];
      return isSelectionProductActive(product, sel, requireTaskProducts) ? [{ customerSlotId: c.id, displayName: names[idx]!, quantity: parsePositiveQuantity(sel!.quantity) }] : [];
    });
    if (!allocations.length) continue;
    const totalQuantity = allocations.reduce((sum, a) => sum + a.quantity, 0);
    const unit = parseOptionalNonNegativeInt(product.price);
    const exact = unit === null ? null : BigInt(unit) * BigInt(totalQuantity);
    const subtotalOverflow = exact !== null && exact > BigInt(Number.MAX_SAFE_INTEGER);
    aggInputs.push({ price: product.price, qty: totalQuantity });
    productRows.push({
      productId: product.id, name: product.name.trim() || '未命名商品', isUnnamed: !product.name.trim(), referenceUnitPriceMinor: unit,
      totalQuantity, subtotalMinor: exact === null || subtotalOverflow ? null : Number(exact), subtotalOverflow, allocations,
    });
  }
  const agg = summarizeQtyPrice(aggInputs);
  const productlessCustomers = state.customers.flatMap((c, idx) => (state.products.some(p => isSelectionProductActive(p, c.selections[p.id], requireTaskProducts))
    ? [] : [{ customerSlotId: c.id, displayName: names[idx]! }]));
  return {
    customerCount: state.customers.length, productRows, productlessCustomers, totalProductCount: productRows.length,
    totalPieces: agg.totalPieces, knownTotalMinor: agg.knownTotalMinor, totalOverflow: agg.totalOverflow,
    unknownPriceProductCount: agg.unknown, hasPendingPrice: agg.unknown > 0,
    highestPriority: priorityMode === 'off' ? null : highestPriority(state.customers.map(c => effectivePriority(c.priority, priorityMode))) ?? null,
  };
}

export function buildMultiCustomerDraftCustomers(
  state: MultiCustomerEntryState,
  options: { requireTaskProducts: boolean; priorityMode: EventPriorityMode; maxTotalItems?: number },
): { customers: TaskEntryCustomerDraft[]; totalTaskCount: number; summaryItems: TaskEntryItemDraft[]; highestPriority: DemandPriority } {
  const maxTotal = options.maxTotalItems ?? MAX_TOTAL_MULTI_CUSTOMER_ITEMS;
  const customers: TaskEntryCustomerDraft[] = [];
  const summaryMap = new Map<number, TaskEntryItemDraft>();
  let totalTaskCount = 0;

  state.customers.forEach((slot, customerIdx) => {
    const customerName = slot.customerName.trim();
    if (!customerName) throw new Error(`请填写第 ${customerIdx + 1} 位客户的姓名。`);
    const active = state.products.filter(p => isSelectionProductActive(p, slot.selections[p.id], options.requireTaskProducts));
    if (options.requireTaskProducts && active.length === 0) throw new Error(`请至少为客户「${customerName}」勾选 1 项商品。`);
    const items: TaskEntryItemDraft[] = active.map((p, itemIdx) => {
      const name = p.name.trim();
      if (!name) throw new Error(`请填写客户「${customerName}」第 ${itemIdx + 1} 项已勾选商品的名称。`);
      const sel = slot.selections[p.id]!;
      const item: TaskEntryItemDraft = {
        name, referenceUnitPriceMinor: taskEntryAmount(p.price, `商品「${name}」的参考单价`, 0),
        quantity: taskEntryAmount(sel.quantity, `客户「${customerName}」商品「${name}」的需求数量`, 1, MAX_QUANTITY)!,
        maxUnitPriceMinor: taskEntryAmount(sel.cap, `客户「${customerName}」商品「${name}」的单价上限`, 0),
        productImages: p.productImages.map(image => image.file), productImagesHd: p.productImagesHd,
      };
      if (!summaryMap.has(p.id)) summaryMap.set(p.id, item);
      return item;
    });
    totalTaskCount += Math.max(1, items.length);
    const text = slot.orderNote.trim();
    const orderNote = text || slot.orderPictures.length > 0
      ? { text, images: slot.orderPictures.map(image => image.file), hd: slot.orderNoteImagesHd } : undefined;
    customers.push({
      customerName, ...(slot.customerId ? { customerId: slot.customerId } : {}),
      priority: effectivePriority(slot.priority, options.priorityMode), ...(orderNote ? { orderNote } : {}), items,
    });
  });

  if (totalTaskCount > maxTotal) {
    throw new Error(`单次多客户批量录入最多支持 ${maxTotal} 条商品任务，当前已勾选 ${totalTaskCount} 条，请分批提交。`);
  }
  return {
    customers, totalTaskCount, summaryItems: [...summaryMap.values()],
    highestPriority: highestPriority(customers.map(c => c.priority)) ?? 'normal',
  };
}

export function pickCatalogImpactCustomerName(customers: readonly Pick<TaskEntryCustomerDraft, 'customerName'>[], knownCatalogCustomers: readonly string[]): string {
  const known = new Set(knownCatalogCustomers.map(name => name.trim()).filter(Boolean));
  return customers.find(c => { const t = c.customerName.trim(); return Boolean(t) && !known.has(t); })?.customerName.trim() ?? customers[0]?.customerName.trim() ?? '';
}
const normalizedCustomerMatchKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
export function filterAvailableCustomerCandidates(candidates: readonly string[], customers: readonly Pick<EntryCustomerSlot, 'id' | 'customerName'>[], focusedCustomerId: number): string[] {
  if (customers.length <= 1) return [...candidates];
  const taken = new Set(customers.filter(s => s.id !== focusedCustomerId).map(s => normalizedCustomerMatchKey(s.customerName)).filter(Boolean));
  return taken.size === 0 ? [...candidates] : candidates.filter(name => !taken.has(normalizedCustomerMatchKey(name)));
}
