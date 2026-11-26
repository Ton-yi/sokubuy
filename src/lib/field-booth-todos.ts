import { normalizeBoothText } from '../domain/booths.ts';
import type { CloudDemandTask } from './cloud-demand.ts';

type BoothTodoIdentity = Pick<CloudDemandTask, 'taskId' | 'eventDay' | 'day' | 'eventBoothId' | 'eventMapId'
  | 'venueName' | 'hallName' | 'boothCode'>;
type BoothTodoDemand = Pick<CloudDemandTask, 'itemName' | 'quantityRequested' | 'unitLabel'
  | 'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'customerDemandId'>;

export type FieldBoothTodoProduct = { name: string; unitPriceMinor: number | null; quantity: number };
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

function productKey(row: BoothTodoDemand, unitPriceMinor: number | null) {
  return JSON.stringify([row.itemName, unitPriceMinor, row.unitLabel]);
}

export type FieldBoothProductGroup = FieldBoothTodoProduct & {
  key: string;
  unitLabel: string;
  rows: CloudDemandTask[];
};

export function fieldBoothProductGroups(rows: readonly CloudDemandTask[]): FieldBoothProductGroup[] {
  const byProduct = new Map<string, FieldBoothProductGroup>();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.quantityRequested) || row.quantityRequested < 1) continue;
    const price = productPrice(row);
    const key = productKey(row, price);
    const group = byProduct.get(key);
    if (group) {
      group.rows.push(row);
      group.quantity += row.quantityRequested;
    } else {
      byProduct.set(key, { key, name: row.itemName, unitPriceMinor: price, unitLabel: row.unitLabel,
        quantity: row.quantityRequested, rows: [row] });
    }
  }
  return [...byProduct.values()];
}

function safeInteger(value: bigint): number | null {
  return value <= Number.MAX_SAFE_INTEGER ? Number(value) : null;
}

export function summarizeFieldBoothTodos(rows: readonly BoothTodoDemand[]): FieldBoothTodoSummary {
  const products: FieldBoothTodoProduct[] = [];
  const byProduct = new Map<string, FieldBoothTodoProduct>();
  let quantity = 0n;
  let invalidQuantity = false;
  let pricedSubtotal = 0n;
  let pricedCount = 0;
  let unpricedCount = 0;

  for (const row of rows) {
    if (!Number.isSafeInteger(row.quantityRequested) || row.quantityRequested < 1) {
      invalidQuantity = true;
      unpricedCount++;
      continue;
    }

    const unitPriceMinor = productPrice(row);
    const amount = BigInt(row.quantityRequested);
    quantity += amount;
    if (unitPriceMinor === null) unpricedCount++;
    else {
      pricedCount++;
      pricedSubtotal += BigInt(unitPriceMinor) * amount;
    }

    const key = productKey(row, unitPriceMinor);
    const product = byProduct.get(key);
    if (product) {
      const combined = safeInteger(BigInt(product.quantity) + amount);
      if (combined !== null) {
        product.quantity = combined;
        continue;
      }
    }
    const line = { name: row.itemName, unitPriceMinor, quantity: row.quantityRequested };
    products.push(line);
    byProduct.set(key, line);
  }

  const pricedSubtotalMinor = pricedCount ? safeInteger(pricedSubtotal) : null;
  return {
    products,
    quantity: invalidQuantity ? null : safeInteger(quantity),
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
