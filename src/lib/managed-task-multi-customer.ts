import { selectablePrioritiesForEventMode, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import type { ManagementPicture, ManagedProductValues } from '../components/ManagedProductFields.tsx';
import type { TaskEntryCustomerDraft, TaskEntryDraft, TaskEntryItemDraft } from './task-entry.ts';
import {
  addCustomerSlot,
  isSelectionProductActive,
  MAX_MULTI_CUSTOMERS,
  MAX_TOTAL_MULTI_CUSTOMER_ITEMS,
  type CustomerProductSelection,
  type EntryCustomerSlot,
  type MultiCustomerEntryState,
  type SharedBoothProduct,
} from './task-entry-multi-customer.ts';
import { inlineAddSubmitButtonLabel, taskEntryAmount } from './task-management-stage-8l.ts';

export const PRIMARY_CUSTOMER_SLOT_ID = 0;
export const PRIMARY_PRODUCT_ID = 0;
const MAX_QUANTITY = 1_000_000;

export type ManagedAppendedProduct = ManagedProductValues & {
  id: number;
  checkedForPrimary: boolean;
};

export type ManagedMultiCustomerProjectionInput = {
  primaryCustomerName: string;
  primaryPriority: DemandPriority;
  primaryOrderNote: string;
  primaryProduct: ManagedProductValues;
  appended: readonly ManagedAppendedProduct[];
  extraCustomers: readonly EntryCustomerSlot[];
  focusedCustomerId: number;
};

function toDraftImages(pictures: readonly ManagementPicture[], baseId: number) {
  return pictures
    .filter((image): image is File => typeof image !== 'string')
    .map((file, idx) => ({ id: baseId * 100 + idx + 1, file }));
}

function toSharedProduct(id: number, values: ManagedProductValues): SharedBoothProduct {
  return {
    id,
    name: values.itemName,
    price: values.referencePrice,
    productImages: toDraftImages(values.productImages, id + 1),
    productImagesHd: values.productImagesHd,
  };
}

/** Project ManagedTaskEditor state into the shared MultiCustomerEntryState model. */
export function buildManagedTaskMultiCustomerState(input: ManagedMultiCustomerProjectionInput): MultiCustomerEntryState {
  const products: SharedBoothProduct[] = [
    toSharedProduct(PRIMARY_PRODUCT_ID, input.primaryProduct),
    ...input.appended.map(item => toSharedProduct(item.id, item)),
  ];
  const primarySelections: Record<number, CustomerProductSelection> = {
    [PRIMARY_PRODUCT_ID]: {
      checked: true,
      quantity: input.primaryProduct.quantity,
      cap: input.primaryProduct.maxPrice,
    },
  };
  for (const item of input.appended) {
    primarySelections[item.id] = {
      checked: item.checkedForPrimary,
      quantity: item.quantity,
      cap: item.maxPrice,
    };
  }
  const primarySlot: EntryCustomerSlot = {
    id: PRIMARY_CUSTOMER_SLOT_ID,
    customerName: input.primaryCustomerName,
    priority: input.primaryPriority,
    orderNote: input.primaryOrderNote,
    orderPictures: [],
    orderNoteImagesHd: false,
    selections: primarySelections,
  };
  const validFocused = input.focusedCustomerId === PRIMARY_CUSTOMER_SLOT_ID
    || input.extraCustomers.some(c => c.id === input.focusedCustomerId);
  return {
    products,
    customers: [primarySlot, ...input.extraCustomers],
    focusedCustomerId: validFocused ? input.focusedCustomerId : PRIMARY_CUSTOMER_SLOT_ID,
  };
}

/** Add a new customer slot copying pool products, quantities & priority from the currently focused customer. */
export function appendManagedExtraCustomer(
  state: MultiCustomerEntryState,
  allocateId: () => number,
  maxCustomers = MAX_MULTI_CUSTOMERS,
): { extraCustomers: EntryCustomerSlot[]; focusedCustomerId: number } {
  const next = addCustomerSlot(state, allocateId, maxCustomers);
  return {
    extraCustomers: next.customers.filter(c => c.id !== PRIMARY_CUSTOMER_SLOT_ID),
    focusedCustomerId: next.focusedCustomerId,
  };
}

/** Remove an extra customer slot; exiting multi-customer mode cleans up extra-only unchecked appended items. */
export function removeManagedExtraCustomer(
  extraCustomers: readonly EntryCustomerSlot[],
  appended: readonly ManagedAppendedProduct[],
  focusedCustomerId: number,
  targetCustomerId: number,
): { extraCustomers: EntryCustomerSlot[]; appended: ManagedAppendedProduct[]; focusedCustomerId: number } {
  if (targetCustomerId === PRIMARY_CUSTOMER_SLOT_ID) {
    return { extraCustomers: [...extraCustomers], appended: [...appended], focusedCustomerId };
  }
  const idx = extraCustomers.findIndex(c => c.id === targetCustomerId);
  if (idx < 0) return { extraCustomers: [...extraCustomers], appended: [...appended], focusedCustomerId };
  const remaining = extraCustomers.filter(c => c.id !== targetCustomerId);
  const nextFocused = focusedCustomerId === targetCustomerId
    ? (remaining[Math.max(0, idx - 1)]?.id ?? PRIMARY_CUSTOMER_SLOT_ID)
    : focusedCustomerId;
  if (remaining.length === 0) {
    return {
      extraCustomers: [],
      appended: appended.filter(item => item.checkedForPrimary),
      focusedCustomerId: PRIMARY_CUSTOMER_SLOT_ID,
    };
  }
  return { extraCustomers: remaining, appended: [...appended], focusedCustomerId: nextFocused };
}

/** Add a new shared product checked ONLY for the currently focused customer (post-add decoupling). */
export function appendManagedSharedProduct(
  appended: readonly ManagedAppendedProduct[],
  extraCustomers: readonly EntryCustomerSlot[],
  focusedCustomerId: number,
  newProductId: number,
): { appended: ManagedAppendedProduct[]; extraCustomers: EntryCustomerSlot[] } {
  const created: ManagedAppendedProduct = {
    id: newProductId,
    itemName: '',
    referencePrice: '',
    maxPrice: '',
    quantity: '1',
    productImages: [],
    checkedForPrimary: focusedCustomerId === PRIMARY_CUSTOMER_SLOT_ID,
  };
  const nextExtras = extraCustomers.map(slot => ({
    ...slot,
    selections: {
      ...slot.selections,
      [newProductId]: { checked: slot.id === focusedCustomerId, quantity: '1', cap: '' },
    },
  }));
  return { appended: [...appended, created], extraCustomers: nextExtras };
}

export function removeManagedSharedProduct(
  appended: readonly ManagedAppendedProduct[],
  extraCustomers: readonly EntryCustomerSlot[],
  productId: number,
): { appended: ManagedAppendedProduct[]; extraCustomers: EntryCustomerSlot[] } {
  if (productId === PRIMARY_PRODUCT_ID) {
    return { appended: [...appended], extraCustomers: [...extraCustomers] };
  }
  const nextExtras = extraCustomers.map(slot => {
    if (!Object.hasOwn(slot.selections, productId)) return slot;
    const selections = { ...slot.selections };
    delete selections[productId];
    return { ...slot, selections };
  });
  return { appended: appended.filter(item => item.id !== productId), extraCustomers: nextExtras };
}

function effectivePriority(priority: DemandPriority, mode: EventPriorityMode): DemandPriority {
  return selectablePrioritiesForEventMode(mode).includes(priority) ? priority : 'normal';
}

export type BuildManagedEntryDraftInput = {
  boothId: string;
  joinedBoothId?: string;
  primaryCustomerName: string;
  primaryPriority: DemandPriority;
  anchorTaskId?: string;
  anchorCustomerId?: string;
  primaryProduct: ManagedProductValues;
  appended: readonly ManagedAppendedProduct[];
  extraCustomers: readonly EntryCustomerSlot[];
  requireTaskProducts: boolean;
  priorityMode: EventPriorityMode;
};

/**
 * Build the `task_entry_add` draft for appended primary items and/or newly added extra customers.
 * Returns null when nothing needs to be created via `task_entry_add`.
 * Only passes newly selected `File` instances (never existing server path strings from `Product 0`).
 */
export function buildManagedTaskEntryDraft(input: BuildManagedEntryDraftInput): TaskEntryDraft | null {
  const primaryAppended = input.appended.filter(item => item.checkedForPrimary);
  const customerDrafts: TaskEntryCustomerDraft[] = [];
  let totalTaskCount = 0;

  if (primaryAppended.length > 0) {
    const items: TaskEntryItemDraft[] = primaryAppended.map((item, index) => {
      const name = item.itemName.trim();
      if (!name && (input.requireTaskProducts || primaryAppended.length > 1)) {
        throw new Error(`请输入追加商品 ${index + 1} 的名称。`);
      }
      return {
        name,
        quantity: taskEntryAmount(item.quantity, '需求数量', 1, MAX_QUANTITY)!,
        referenceUnitPriceMinor: taskEntryAmount(item.referencePrice, '参考单价', 0),
        maxUnitPriceMinor: taskEntryAmount(item.maxPrice, '单价上限', 0),
        productImagesHd: item.productImagesHd,
        productImages: item.productImages.filter((image): image is File => typeof image !== 'string'),
      };
    });
    totalTaskCount += items.length;
    customerDrafts.push({
      customerName: input.primaryCustomerName.trim(),
      ...(input.anchorTaskId && input.anchorCustomerId
        ? { anchorTaskId: input.anchorTaskId, customerId: input.anchorCustomerId }
        : {}),
      priority: effectivePriority(input.primaryPriority, input.priorityMode),
      items,
    });
  }

  const sharedPool: { id: number; shared: SharedBoothProduct }[] = [
    { id: PRIMARY_PRODUCT_ID, shared: toSharedProduct(PRIMARY_PRODUCT_ID, input.primaryProduct) },
    ...input.appended.map(item => ({ id: item.id, shared: toSharedProduct(item.id, item) })),
  ];

  input.extraCustomers.forEach((slot, idx) => {
    const customerName = slot.customerName.trim();
    if (!customerName) throw new Error(`请填写新增客户 ${idx + 2} 的姓名。`);
    const active = sharedPool.filter(({ id, shared }) =>
      isSelectionProductActive(shared, slot.selections[id], input.requireTaskProducts));
    if (input.requireTaskProducts && active.length === 0) {
      throw new Error(`请至少为客户「${customerName}」勾选 1 项商品。`);
    }
    const items: TaskEntryItemDraft[] = active.map(({ id, shared }, itemIdx) => {
      const name = shared.name.trim();
      if (!name) throw new Error(`请填写客户「${customerName}」第 ${itemIdx + 1} 项已勾选商品的名称。`);
      const sel = slot.selections[id]!;
      return {
        name,
        referenceUnitPriceMinor: taskEntryAmount(shared.price, `商品「${name}」的参考单价`, 0),
        quantity: taskEntryAmount(sel.quantity, `客户「${customerName}」商品「${name}」的需求数量`, 1, MAX_QUANTITY)!,
        maxUnitPriceMinor: taskEntryAmount(sel.cap, `客户「${customerName}」商品「${name}」的单价上限`, 0),
        productImages: shared.productImages.map(image => image.file),
        productImagesHd: shared.productImagesHd,
      };
    });
    totalTaskCount += Math.max(1, items.length);
    const noteText = slot.orderNote.trim();
    const orderNote = noteText || slot.orderPictures.length > 0
      ? { text: noteText, images: slot.orderPictures.map(image => image.file), hd: slot.orderNoteImagesHd }
      : undefined;
    customerDrafts.push({
      customerName,
      ...(slot.customerId ? { customerId: slot.customerId } : {}),
      priority: effectivePriority(slot.priority, input.priorityMode),
      ...(orderNote ? { orderNote } : {}),
      items,
    });
  });

  if (customerDrafts.length === 0) return null;
  if (totalTaskCount > MAX_TOTAL_MULTI_CUSTOMER_ITEMS) {
    throw new Error(`单次批量新增最多支持 ${MAX_TOTAL_MULTI_CUSTOMER_ITEMS} 条商品任务，当前已勾选 ${totalTaskCount} 条，请分批提交。`);
  }

  if (customerDrafts.length === 1) {
    const only = customerDrafts[0]!;
    const singleItems: TaskEntryItemDraft[] = only.items.length > 0
      ? only.items
      : [{ name: '', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: [] }];
    return {
      boothId: input.boothId,
      ...(input.joinedBoothId ? { joinedBoothId: input.joinedBoothId } : {}),
      ...(only.anchorTaskId ? { anchorTaskId: only.anchorTaskId } : {}),
      ...(only.customerId ? { customerId: only.customerId } : {}),
      customerName: only.customerName,
      priority: only.priority,
      ...(only.orderNote ? { orderNote: only.orderNote } : {}),
      items: singleItems,
    };
  }

  return {
    boothId: input.boothId,
    ...(input.joinedBoothId ? { joinedBoothId: input.joinedBoothId } : {}),
    customerName: customerDrafts[0]!.customerName,
    priority: customerDrafts[0]!.priority,
    items: customerDrafts[0]!.items,
    customers: customerDrafts,
  };
}

export function managedTaskSubmitLabel(hasEdits: boolean, primaryAppendedCount: number, extraCustomerCount: number): string {
  if (extraCustomerCount <= 0) return inlineAddSubmitButtonLabel(hasEdits, primaryAppendedCount);
  if (hasEdits || primaryAppendedCount > 0) return `保存并添加 ${extraCustomerCount} 位客户`;
  return `添加 ${extraCustomerCount} 位客户`;
}
