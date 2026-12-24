import { comparisonCustomerKey } from './comparison-filters.ts';
import { stableClientTone, type ClientAvatarTone } from './reconciliation-workbench-v2.ts';

export type MobileBagLineResultStatus = 'purchased' | 'partial' | 'unavailable' | 'cancelled' | null;

export type MobileBagLineInput = {
  readonly key: string;
  readonly taskId?: string;
  readonly unallocatedItemId?: string;
  readonly boothCode: string;
  readonly boothName?: string | null;
  readonly boothInfoUrl?: string | null;
  readonly hallName: string;
  readonly itemName: string;
  readonly unitLabel?: string | null;
  readonly customerName: string | null;
  readonly quantityRequested: number | null;
  readonly quantityActual: number | null;
  readonly resultStatus: MobileBagLineResultStatus;
  readonly actualMinor: number | null;
  readonly pendingAllocation: boolean;
  readonly thumbnailUrl?: string | null;
  readonly thumbnailPath?: string | null;
};

export type MobileBagItemLine = MobileBagLineInput & {
  readonly soldOut: boolean;
  readonly shortage: boolean;
  readonly billableMinor: bigint;
};

export type MobileClientBagCard = {
  readonly customerKey: string;
  readonly customerName: string | null;
  readonly displayName: string;
  readonly initial: string;
  readonly tone: ClientAvatarTone;
  readonly requestedQty: number;
  readonly boughtQty: number;
  readonly soldOutCount: number;
  readonly shortageCount: number;
  readonly pendingAllocationCount: number;
  readonly pendingRecordCount: number;
  readonly subtotalMinor: bigint;
  readonly items: readonly MobileBagItemLine[];
  readonly signature: string;
};

export type MobileBagCheckRecord = {
  readonly signature: string;
  readonly checkedAt: string;
};

export type MobileBagCheckMap = Record<string, MobileBagCheckRecord>;
export type MobileBagCheckState = 'unchecked' | 'checked' | 'stale';

export const MOBILE_BAG_CHECK_STORAGE_PREFIX = 'stallrun.field-bag-checks.v1:';

export function mobileBagCheckStorageKey(scope: {
  userId: string;
  teamId: string;
  eventId: string;
  eventDay: string | null;
}): string {
  return `${MOBILE_BAG_CHECK_STORAGE_PREFIX}${scope.userId}:${scope.teamId}:${scope.eventId}:${scope.eventDay ?? 'undated'}`;
}

function isSoldOutStatus(status: MobileBagLineResultStatus): boolean {
  return status === 'unavailable' || status === 'cancelled';
}

function buildCardSignature(items: readonly MobileBagItemLine[]): string {
  return [...items]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(item => [
      item.key,
      item.quantityActual ?? 'null',
      item.resultStatus ?? 'null',
      item.soldOut ? '0' : item.actualMinor === null ? 'null' : String(item.billableMinor),
      item.pendingAllocation ? 'P' : 'R',
    ].join(':'))
    .join('|');
}

/**
 * Aggregates mobile comparison items into per-client bag sorting cards.
 * Sold-out / cancelled rows are explicitly zero-billed (`billableMinor = 0n`).
 */
export function buildMobileClientBagCards(
  lines: readonly MobileBagLineInput[],
  options: { unspecifiedLabel?: string } = {},
): MobileClientBagCard[] {
  const unspecifiedLabel = options.unspecifiedLabel ?? '未指定客户';
  const buckets = new Map<string, { customerName: string | null; items: MobileBagItemLine[] }>();

  for (const line of lines) {
    const customerKey = comparisonCustomerKey(line.customerName);
    const soldOut = isSoldOutStatus(line.resultStatus);
    const requested = line.quantityRequested ?? 0;
    const actual = line.quantityActual ?? 0;
    const shortage = !soldOut && (
      line.resultStatus === 'partial'
      || (line.quantityActual !== null && line.quantityRequested !== null && actual < requested)
    );
    const billableMinor = soldOut || line.pendingAllocation || line.actualMinor === null || !Number.isSafeInteger(line.actualMinor)
      ? 0n
      : BigInt(Math.max(0, line.actualMinor));

    const enriched: MobileBagItemLine = {
      ...line,
      soldOut,
      shortage,
      billableMinor,
    };

    const existing = buckets.get(customerKey);
    if (existing) {
      existing.items.push(enriched);
    } else {
      buckets.set(customerKey, { customerName: line.customerName?.trim() || null, items: [enriched] });
    }
  }

  const cards: MobileClientBagCard[] = [];
  for (const [customerKey, bucket] of buckets) {
    let requestedQty = 0;
    let boughtQty = 0;
    let soldOutCount = 0;
    let shortageCount = 0;
    let pendingAllocationCount = 0;
    let pendingRecordCount = 0;
    let subtotalMinor = 0n;

    for (const item of bucket.items) {
      if (item.quantityRequested !== null && Number.isFinite(item.quantityRequested)) {
        requestedQty += Math.max(0, item.quantityRequested);
      }
      if (!item.soldOut && item.quantityActual !== null && Number.isFinite(item.quantityActual)) {
        boughtQty += Math.max(0, item.quantityActual);
      }
      if (item.soldOut) soldOutCount += 1;
      if (item.shortage) shortageCount += 1;
      if (item.pendingAllocation) pendingAllocationCount += 1;
      else if (item.resultStatus === null && item.quantityActual === null) pendingRecordCount += 1;
      subtotalMinor += item.billableMinor;
    }

    const displayName = bucket.customerName ?? unspecifiedLabel;
    const initial = [...displayName][0] ?? '?';

    cards.push({
      customerKey,
      customerName: bucket.customerName,
      displayName,
      initial,
      tone: stableClientTone(customerKey),
      requestedQty,
      boughtQty,
      soldOutCount,
      shortageCount,
      pendingAllocationCount,
      pendingRecordCount,
      subtotalMinor,
      items: bucket.items,
      signature: buildCardSignature(bucket.items),
    });
  }

  cards.sort((a, b) => {
    if (a.customerName === null && b.customerName !== null) return 1;
    if (a.customerName !== null && b.customerName === null) return -1;
    return a.displayName.localeCompare(b.displayName, 'zh-Hans-CN');
  });

  return cards;
}

/** Evaluates whether a client bag is unchecked, freshly checked, or stale after underlying purchase mutations. */
export function evaluateBagCheckState(
  card: Pick<MobileClientBagCard, 'signature'>,
  record: MobileBagCheckRecord | undefined,
): MobileBagCheckState {
  if (!record || !record.signature) return 'unchecked';
  return record.signature === card.signature ? 'checked' : 'stale';
}

/**
 * Toggles a client bag stamp:
 * - `'unchecked'` or `'stale'` -> stamps `'checked'` with the card's current signature.
 * - `'checked'` -> removes the stamp back to `'unchecked'`.
 */
export function toggleClientBagCheck(
  store: MobileBagCheckMap,
  card: Pick<MobileClientBagCard, 'customerKey' | 'signature'>,
  nowIso: string = new Date().toISOString(),
): MobileBagCheckMap {
  const next: MobileBagCheckMap = { ...store };
  const state = evaluateBagCheckState(card, store[card.customerKey]);
  if (state === 'checked') {
    delete next[card.customerKey];
  } else {
    next[card.customerKey] = { signature: card.signature, checkedAt: nowIso };
  }
  return next;
}

export function readMobileBagChecks(storageKey: string): MobileBagCheckMap {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: MobileBagCheckMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        if (typeof rec.signature === 'string' && typeof rec.checkedAt === 'string') {
          out[key] = { signature: rec.signature, checkedAt: rec.checkedAt };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeMobileBagChecks(storageKey: string, map: MobileBagCheckMap): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // Ignore quota or storage restriction errors on locked-down mobile browsers.
  }
}
