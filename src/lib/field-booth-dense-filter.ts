import { boothAmountInput, boothAmountSource, type BoothPurchaseInput } from './field-booth-purchase-draft.ts';
import type { FieldBoothProductGroup } from './field-booth-todos.ts';

/** Booths with at least this many products offer the "short or changed" filter. */
export const FIELD_BOOTH_DENSE_ITEMS_THRESHOLD = 6;

export type BoothProductFilterMode = 'all' | 'changed';

export interface DenseProductFilterSnapshot {
  readonly key: string;
  readonly isRecorded: boolean;
  readonly isChanged: boolean;
}

export function shouldShowDenseProductFilter(itemCount: number, compact: boolean): boolean {
  return !compact && itemCount >= FIELD_BOOTH_DENSE_ITEMS_THRESHOLD;
}

/** Returns the keys captured when the filter is switched on, or null when every product is shown. */
export function toggleDenseProductFilter(
  currentKept: readonly string[] | null,
  items: readonly DenseProductFilterSnapshot[],
  targetMode: BoothProductFilterMode,
): readonly string[] | null {
  void currentKept;
  if (targetMode === 'all') return null;
  return items.filter(item => item.isChanged).map(item => item.key);
}

/**
 * Captured rows stay visible even after they are edited back to the requested quantity,
 * so the list does not shift under the operator's finger. Newly changed rows still join.
 */
export function selectVisibleDenseProducts<T extends { key: string }>(
  items: readonly T[],
  snapshots: ReadonlyMap<string, DenseProductFilterSnapshot>,
  keptKeys: readonly string[] | null,
): T[] {
  if (keptKeys === null) return [...items];
  const kept = new Set(keptKeys);
  return items.filter(item => kept.has(item.key) || snapshots.get(item.key)?.isChanged === true);
}

/** The product total that would apply without a manual amount; '' when it cannot be calculated. */
export function boothAutoProductTotalInput(
  input: BoothPurchaseInput,
  products: readonly FieldBoothProductGroup[],
): string {
  return boothAmountInput({ ...input, amountSource: 'products' }, products);
}

export function canResetManualBoothAmount(
  input: Pick<BoothPurchaseInput, 'amount' | 'amountSource'>,
  autoProductTotal: string,
  productless: boolean,
): boolean {
  // boothAmountSource only reads the two picked fields.
  return !productless
    && boothAmountSource(input as BoothPurchaseInput) === 'manual'
    && autoProductTotal !== ''
    && input.amount.trim() !== autoProductTotal;
}
