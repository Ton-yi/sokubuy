import { normalizeBoothText } from '../domain/booths.ts';
import { normalizeProductName } from '../domain/product-names.ts';
import type { CloudDemandTask } from './cloud-demand.ts';

type BoothTodoIdentity = Pick<CloudDemandTask, 'taskId' | 'eventDay' | 'day' | 'eventBoothId' | 'eventMapId'
  | 'venueName' | 'hallName' | 'boothCode'>;
type BoothTodoDemand = Pick<CloudDemandTask, 'itemName' | 'quantityRequested' | 'unitLabel'
  | 'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'customerDemandId'> & { taskId?: string };

export type FieldBoothTodoProduct = {
  name: string;
  normalizedName: string;
  unitPriceMinor: number | null;
  referencePrices: readonly number[];
  unpricedRowCount: number;
  quantity: number;
};
export type FieldBoothTodoSummary = {
  products: readonly FieldBoothTodoProduct[];
  quantity: number | null;
  totalMinor: number | null;
  pricedSubtotalMinor: number | null;
  unpricedCount: number;
};
export type FieldBoothTodo = {
  id: string;
  task: CloudDemandTask;
  rows: readonly CloudDemandTask[];
  summary: FieldBoothTodoSummary;
};

export function fieldBoothTodoKey(row: BoothTodoIdentity): string {
  const day = row.eventDay ?? row.day ?? null;
  // The server projects the merged booth ID or a date/hall/code identity for
  // an unmapped booth in this field, as well as normal mapped booth IDs.
  if (row.eventBoothId?.trim()) return JSON.stringify([day, 'booth', row.eventBoothId]);

  const code = normalizeBoothText(row.boothCode ?? '').trim().replace(/[\u2010-\u2015\u2212]/gu, '-');
  if (code && row.eventMapId?.trim()) return JSON.stringify([day, 'map', row.eventMapId, code]);
  if (code && row.venueName?.trim() && row.hallName?.trim()) {
    return JSON.stringify([day, 'hall', row.venueName.trim(), row.hallName.trim(), code]);
  }
  return JSON.stringify([day, 'task', row.taskId]);
}

export function suggestedPurchasePrice(task: Pick<BoothTodoDemand,
  'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'customerDemandId'>) {
  if (task.referenceUnitPriceMinor !== undefined) return task.referenceUnitPriceMinor;
  return task.customerDemandId ? null : task.maxUnitPriceMinor;
}

function productPrice(row: BoothTodoDemand) {
  const price = suggestedPurchasePrice(row);
  return price != null && Number.isSafeInteger(price) && price >= 0 ? price : null;
}

export type FieldBoothProductGroup = FieldBoothTodoProduct & {
  key: string;
  unitLabel: string;
  rows: CloudDemandTask[];
};

type Variant = { value: string; count: number; minId: string };

function countVariant(variants: Map<string, Variant>, value: string, taskId: string) {
  const variant = variants.get(value);
  if (!variant) variants.set(value, { value, count: 1, minId: taskId });
  else {
    variant.count++;
    if (taskId < variant.minId) variant.minId = taskId;
  }
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalVariant(variants: Map<string, Variant>, fallbackUnit?: string) {
  return [...variants.values()].sort((a, b) => b.count - a.count
    || Number(a.value === fallbackUnit) - Number(b.value === fallbackUnit)
    || compareText(a.minId, b.minId) || compareText(a.value, b.value))[0].value;
}

function groupProducts<T extends BoothTodoDemand>(rows: readonly T[]) {
  const buckets = new Map<string, {
    rows: T[]; names: Map<string, Variant>; units: Map<string, Variant>; prices: Set<number>;
    unpricedRowCount: number; quantity: bigint;
  }>();
  let invalidRowCount = 0;
  for (const [index, row] of rows.entries()) {
    if (!Number.isSafeInteger(row.quantityRequested) || row.quantityRequested < 1) {
      invalidRowCount++;
      continue;
    }
    const normalizedName = normalizeProductName(row.itemName);
    let bucket = buckets.get(normalizedName);
    if (!bucket) {
      bucket = { rows: [], names: new Map(), units: new Map(), prices: new Set(), unpricedRowCount: 0, quantity: 0n };
      buckets.set(normalizedName, bucket);
    }
    bucket.rows.push(row);
    bucket.quantity += BigInt(row.quantityRequested);
    const id = row.taskId ?? 'row:' + String(index).padStart(8, '0');
    countVariant(bucket.names, row.itemName.trim() || row.itemName, id);
    countVariant(bucket.units, row.unitLabel || '件', id);
    const price = productPrice(row);
    if (price === null) bucket.unpricedRowCount++;
    else bucket.prices.add(price);
  }
  const groups = Array.from(buckets, ([normalizedName, bucket]) => {
    const firstName = bucket.rows[0].itemName;
    const name = bucket.rows.every(row => row.itemName === firstName) ? firstName : canonicalVariant(bucket.names);
    const unitLabel = canonicalVariant(bucket.units, '件');
    const referencePrices = [...bucket.prices].sort((a, b) => a - b);
    const unitPriceMinor = referencePrices.length === 1 ? referencePrices[0] : null;
    return { product: { name, normalizedName, unitPriceMinor, referencePrices, unpricedRowCount: bucket.unpricedRowCount },
      unitLabel, quantity: bucket.quantity, rows: bucket.rows };
  });
  return { groups, invalidRowCount };
}

export function fieldBoothProductGroups(rows: readonly CloudDemandTask[]): FieldBoothProductGroup[] {
  return groupProducts(rows).groups.map(({ product, unitLabel, quantity, rows }) => ({
    ...product, unitLabel, key: JSON.stringify([product.name, product.unitPriceMinor, unitLabel]), quantity: Number(quantity), rows,
  }));
}

function safeInteger(value: bigint): number | null {
  return value <= Number.MAX_SAFE_INTEGER ? Number(value) : null;
}

export function hasNamedBoothProducts(products: readonly FieldBoothProductGroup[]) {
  return products.some(product => product.name.trim());
}

export function boothProductLabel(product: FieldBoothProductGroup) {
  return product.name.trim() || '纯摊位任务';
}

export function isProductlessTask(row: Pick<CloudDemandTask, 'itemName'>) {
  return !row.itemName.trim();
}

export function summarizeFieldBoothTodos(rows: readonly BoothTodoDemand[]): FieldBoothTodoSummary {
  const products: FieldBoothTodoProduct[] = [];
  const { groups, invalidRowCount } = groupProducts(rows.filter(row => !isProductlessTask(row)));
  let quantity = 0n;
  let pricedSubtotal = 0n;
  let pricedCount = 0;
  let unpricedCount = invalidRowCount;

  for (const group of groups) {
    const { product } = group;
    quantity += group.quantity;
    if (product.unitPriceMinor === null) unpricedCount++;
    else {
      pricedCount++;
      pricedSubtotal += BigInt(product.unitPriceMinor) * group.quantity;
    }
    const safeQuantity = safeInteger(group.quantity);
    if (safeQuantity !== null) products.push({ ...product, quantity: safeQuantity });
    else {
      // Split only at row boundaries so every displayed quantity remains exact.
      let chunk = 0n;
      for (const row of group.rows) {
        const amount = BigInt(row.quantityRequested);
        if (chunk + amount > Number.MAX_SAFE_INTEGER) {
          products.push({ ...product, quantity: Number(chunk) });
          chunk = 0n;
        }
        chunk += amount;
      }
      products.push({ ...product, quantity: Number(chunk) });
    }
  }

  const pricedSubtotalMinor = pricedCount ? safeInteger(pricedSubtotal) : null;
  return {
    products,
    quantity: invalidRowCount ? null : safeInteger(quantity),
    totalMinor: unpricedCount ? null : pricedSubtotalMinor,
    pricedSubtotalMinor,
    unpricedCount,
  };
}

export function groupFieldBoothTodos(rows: readonly CloudDemandTask[]): FieldBoothTodo[] {
  const groups = new Map<string, CloudDemandTask[]>();
  for (const row of rows) {
    const id = fieldBoothTodoKey(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return Array.from(groups, ([id, group]) => {
    const first = group[0];
    const boothName = group.find(row => row.boothName?.trim())?.boothName;
    const task = first.boothName === boothName ? first : { ...first, boothName };
    return { id, task, rows: group, summary: summarizeFieldBoothTodos(group) };
  });
}
