import { normalizeProductName } from '../domain/product-names.ts';
import { suggestedPurchasePrice } from './field-booth-todos.ts';

export { normalizeProductName } from '../domain/product-names.ts';

export type BoothExistingProductSource = {
  name: string;
  referenceUnitPriceMinor: number | null;
  priceConflict?: boolean;
};

export type BoothExistingProduct = {
  key: string;
  name: string;
  referenceUnitPriceMinor: number | null;
  priceConflict?: boolean;
  referencePrices?: readonly number[];
};

export type BoothProductRowLike = {
  taskId?: string;
  itemName: string;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
  customerDemandId?: string | null;
};

type CatalogBoothLike = {
  id: string;
  existingProducts?: readonly BoothExistingProductSource[];
  joinedBooth?: {
    id: string;
    boothIds: readonly [string, string];
    existingProducts?: readonly BoothExistingProductSource[];
  };
};

type CatalogHallLike = {
  booths: readonly CatalogBoothLike[];
};

const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });
const yenNumber = new Intl.NumberFormat('ja-JP');

export function formatBoothProductReferencePrice(unitPriceMinor: number | null | undefined): string {
  if (unitPriceMinor == null || !Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0) return '';
  return `¥${yenNumber.format(unitPriceMinor)}`;
}

export function formatReferencePriceRange(prices: readonly number[]): string {
  if (prices.length <= 2) return prices.map(formatBoothProductReferencePrice).join(' / ');
  return formatBoothProductReferencePrice(prices[0]) + '–' + formatBoothProductReferencePrice(prices[prices.length - 1]);
}

function validPrice(value: number | null | undefined): number | null {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function rowReferencePrice(row: BoothProductRowLike, allowMaxPriceFallback: boolean): number | null {
  if (!allowMaxPriceFallback) return validPrice(row.referenceUnitPriceMinor);
  const price = suggestedPurchasePrice({
    referenceUnitPriceMinor: row.referenceUnitPriceMinor,
    maxUnitPriceMinor: row.maxUnitPriceMinor ?? null,
    customerDemandId: row.customerDemandId,
  });
  return validPrice(price);
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Derive deduplicated existing products for a booth from catalog metadata and/or live task rows.
 * Never includes customer identity, quantities, notes, or images.
 */
export function mergeBoothExistingProducts({
  catalogProducts = [],
  rows = [],
  hideReferencePrice = false,
  allowMaxPriceFallback = true,
}: {
  catalogProducts?: readonly BoothExistingProductSource[];
  rows?: readonly BoothProductRowLike[];
  hideReferencePrice?: boolean;
  allowMaxPriceFallback?: boolean;
}): BoothExistingProduct[] {
  type Bucket = {
    key: string;
    catalogName?: string;
    catalogOrder: number;
    rowCount: number;
    rowNames: Map<string, { count: number; minId: string }>;
    prices: Set<number>;
    priceConflict: boolean;
  };

  const buckets = new Map<string, Bucket>();

  function getBucket(key: string): Bucket {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { key, catalogOrder: Number.MAX_SAFE_INTEGER, rowCount: 0, rowNames: new Map(), prices: new Set(), priceConflict: false };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  catalogProducts.forEach((item, index) => {
    const trimmed = item.name.trim();
    if (!trimmed) return;
    const key = normalizeProductName(trimmed);
    const bucket = getBucket(key);
    if (bucket.catalogName === undefined) {
      bucket.catalogName = trimmed;
      bucket.catalogOrder = index;
    }
    if (!hideReferencePrice) {
      if (item.priceConflict) bucket.priceConflict = true;
      const price = validPrice(item.referenceUnitPriceMinor);
      if (price !== null) bucket.prices.add(price);
    }
  });

  rows.forEach((row, index) => {
    const trimmed = row.itemName.trim();
    if (!trimmed) return;
    const key = normalizeProductName(trimmed);
    const bucket = getBucket(key);
    bucket.rowCount += 1;
    const id = row.taskId ?? `row:${String(index).padStart(8, '0')}`;
    const variant = bucket.rowNames.get(trimmed);
    if (variant) {
      variant.count += 1;
      if (asciiCompare(id, variant.minId) < 0) variant.minId = id;
    } else {
      bucket.rowNames.set(trimmed, { count: 1, minId: id });
    }
    if (!hideReferencePrice) {
      const price = rowReferencePrice(row, allowMaxPriceFallback);
      if (price !== null) bucket.prices.add(price);
    }
  });

  const resolved: (BoothExistingProduct & { rowCount: number; catalogOrder: number })[] = [];
  for (const bucket of buckets.values()) {
    let name = bucket.catalogName ?? '';
    if (bucket.rowNames.size > 0) {
      const best = [...bucket.rowNames.entries()].sort((a, b) =>
        b[1].count - a[1].count || asciiCompare(a[1].minId, b[1].minId) || asciiCompare(a[0], b[0]),
      )[0];
      name = best[0];
    }
    if (!name) continue;
    const sortedPrices = [...bucket.prices].sort((a, b) => a - b);
    const hasConflict = !hideReferencePrice && (bucket.priceConflict || sortedPrices.length > 1);
    const referenceUnitPriceMinor = hideReferencePrice || hasConflict || sortedPrices.length !== 1
      ? null
      : sortedPrices[0];
    resolved.push({
      key: bucket.key,
      name,
      referenceUnitPriceMinor,
      ...(hasConflict ? { priceConflict: true } : {}),
      ...(!hideReferencePrice && sortedPrices.length > 1 ? { referencePrices: sortedPrices } : {}),
      rowCount: bucket.rowCount,
      catalogOrder: bucket.catalogOrder,
    });
  }

  resolved.sort((a, b) =>
    b.rowCount - a.rowCount
    || a.catalogOrder - b.catalogOrder
    || nameOrder.compare(a.name, b.name),
  );

  return resolved.map(({ rowCount: _rc, catalogOrder: _co, ...product }) => product);
}

/** Instant normalized filter: exact match -> prefix match -> substring match. */
export function filterBoothExistingProducts(
  products: readonly BoothExistingProduct[],
  query: string,
): BoothExistingProduct[] {
  const needle = normalizeProductName(query);
  if (!needle.trim()) return [...products];
  const exact: BoothExistingProduct[] = [];
  const prefix: BoothExistingProduct[] = [];
  const contains: BoothExistingProduct[] = [];
  for (const product of products) {
    if (product.key === needle) exact.push(product);
    else if (product.key.startsWith(needle)) prefix.push(product);
    else if (product.key.includes(needle)) contains.push(product);
  }
  return [...exact, ...prefix, ...contains];
}

export function resolveBoothCatalogProducts(
  catalog: { halls: readonly CatalogHallLike[] } | null | undefined,
  target: { boothId?: string; joinedBoothId?: string; eventBoothId?: string },
): readonly BoothExistingProductSource[] {
  if (!catalog) return [];
  const { boothId, joinedBoothId, eventBoothId } = target;
  for (const hall of catalog.halls) {
    for (const booth of hall.booths) {
      if (joinedBoothId) {
        if (booth.joinedBooth && (
          booth.joinedBooth.id === joinedBoothId
          || (boothId && booth.joinedBooth.boothIds.includes(boothId) && booth.joinedBooth.boothIds.includes(joinedBoothId))
        )) {
          return booth.joinedBooth.existingProducts ?? [];
        }
      } else if (boothId) {
        if (booth.id === boothId) return booth.existingProducts ?? [];
      } else if (eventBoothId) {
        if (booth.joinedBooth?.id === eventBoothId) return booth.joinedBooth.existingProducts ?? [];
        if (booth.id === eventBoothId) return booth.existingProducts ?? [];
      }
    }
  }
  return [];
}
