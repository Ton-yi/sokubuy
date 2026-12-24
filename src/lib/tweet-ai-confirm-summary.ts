import type { TweetAiCropBox } from './tweet-ai-autofill.ts';

export type AiConfirmOverlayProduct = {
  readonly id: number;
  readonly selected: boolean;
  readonly name: string;
  readonly cropBox: TweetAiCropBox | null;
};

export type AiCropOverlayRect = {
  readonly productId: number;
  readonly displayIndex: number;
  readonly selected: boolean;
  readonly name: string;
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
};

export type AiConfirmSummaryRow = {
  readonly selected: boolean;
  readonly priceText: string;
  readonly quantityText: string;
};

export type AiConfirmSelectionSummary = {
  readonly selectedItemCount: number;
  readonly totalItemCount: number;
  readonly totalQuantity: number;
  readonly totalYen: number;
  readonly freeItemCount: number;
  readonly unpricedItemCount: number;
};

function clampThousand(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, value));
}

function roundPct(thousandths: number): number {
  return Math.round(thousandths * 10) / 100;
}

/**
 * Maps products whose crop boxes live on `activeImageIndex` (`TweetAiCropBox` 0..1000 coordinates)
 * to clamped percentage overlays while preserving each product's 1-based `#N` ordinal.
 */
export function mapProductCropOverlays(
  products: readonly AiConfirmOverlayProduct[],
  activeImageIndex: number,
): AiCropOverlayRect[] {
  const overlays: AiCropOverlayRect[] = [];
  for (let i = 0; i < products.length; i += 1) {
    const row = products[i];
    const box = row.cropBox;
    if (!box || box.imageIndex !== activeImageIndex) continue;
    const xmin = clampThousand(box.xmin);
    const ymin = clampThousand(box.ymin);
    const xmax = clampThousand(box.xmax);
    const ymax = clampThousand(box.ymax);
    const width = Math.max(0, xmax - xmin);
    const height = Math.max(0, ymax - ymin);
    if (width <= 0 || height <= 0) continue;
    overlays.push({
      productId: row.id,
      displayIndex: i + 1,
      selected: row.selected,
      name: row.name,
      leftPct: roundPct(xmin),
      topPct: roundPct(ymin),
      widthPct: roundPct(width),
      heightPct: roundPct(height),
    });
  }
  return overlays;
}

export function parseAiPriceMinor(raw: string): number | null {
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseQtyInt(raw: string): number {
  const parsed = parseAiPriceMinor(raw);
  return parsed !== null && parsed >= 1 ? parsed : 1;
}

/**
 * Computes live selected item count, total quantity, total yen, free item count (`¥0`),
 * and unpriced item count (blank price) for the AI confirmation sticky footer.
 */
export function summarizeAiConfirmSelection(
  products: readonly AiConfirmSummaryRow[],
): AiConfirmSelectionSummary {
  let selectedItemCount = 0;
  let totalQuantity = 0;
  let totalYen = 0;
  let freeItemCount = 0;
  let unpricedItemCount = 0;

  for (const row of products) {
    if (!row.selected) continue;
    selectedItemCount += 1;
    const qty = parseQtyInt(row.quantityText);
    totalQuantity += qty;

    const trimmedPrice = row.priceText.normalize('NFKC').trim();
    if (!trimmedPrice) {
      unpricedItemCount += 1;
      continue;
    }
    const unitPrice = parseAiPriceMinor(trimmedPrice);
    if (unitPrice === null) {
      unpricedItemCount += 1;
      continue;
    }
    if (unitPrice === 0) {
      freeItemCount += 1;
    } else {
      totalYen += unitPrice * qty;
    }
  }

  return {
    selectedItemCount,
    totalItemCount: products.length,
    totalQuantity,
    totalYen,
    freeItemCount,
    unpricedItemCount,
  };
}

/** Increments or decrements a product quantity string with a lower bound of 1. */
export function stepQuantityText(raw: string, delta: 1 | -1, max = 1_000_000): string {
  const current = parseQtyInt(raw);
  const next = Math.max(1, Math.min(max, current + delta));
  return String(next);
}
