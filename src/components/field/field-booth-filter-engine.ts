/**
 * Shared 4-row booth filter engine (DOM-free, pure TS).
 * Single source of truth for both FieldMapNavMenu and FieldPurchaseFilterMenu:
 *   1. Purchase status (4-state: all / partial / unavailable / purchased, tri-state include/exclude)
 *   2. Deferral list filter
 *   3. Assigned-to (self or chosen teammate + switch toggle)
 *   4. Multi-select customers
 *
 * Pre-indexed inverted lists + bitmask status checks deliver sub-millisecond to
 * single-digit-millisecond matching on 33,000+ booth datasets.
 */

export const FIELD_BOOTH_FILTER_STATUS_OPTIONS = ['all', 'partial', 'unavailable', 'purchased'] as const;
export type FieldBoothFilterStatusOption = typeof FIELD_BOOTH_FILTER_STATUS_OPTIONS[number];
export type FieldBoothPurchaseStatusKey = 'partial' | 'unavailable' | 'purchased';
export type FieldBoothStatusMode = 'include' | 'exclude';
export type FieldBoothStatusFilter = Partial<Record<FieldBoothPurchaseStatusKey, FieldBoothStatusMode>>;

export interface FieldBoothSharedFilter {
  statuses: FieldBoothStatusFilter;
  deferralListId: string | null;
  assigneeEnabled: boolean;
  /** `null` means "Me" (`currentUserId`). */
  assigneeUserId: string | null;
  customerNames: string[];
}

export interface FieldBoothFilterEntry {
  boothId: string;
  purchaseStatus: FieldBoothPurchaseStatusKey | 'not_recorded' | 'cancelled';
  activeDeferralKind?: string | null;
  assigneeIds?: readonly string[];
  customerNames?: readonly string[];
}

export interface FieldBoothFilterIndex {
  readonly totalCount: number;
  /** Returns `null` when no filter is active (O(1) match-all); otherwise the matching `boothId` set. */
  match(filter: FieldBoothSharedFilter, currentUserId: string): Set<string> | null;
}

export const FIELD_BOOTH_FILTER_STORAGE_PREFIX = 'stallrun.field-booth-filter.v1:';
export const FIELD_BOOTH_NO_CUSTOMER_TOKEN = '__none__';

const VALID_STATUS_KEYS: readonly FieldBoothPurchaseStatusKey[] = ['partial', 'unavailable', 'purchased'];

const STATUS_CODE_NOT_RECORDED = 0;
const STATUS_CODE_PARTIAL = 1;
const STATUS_CODE_UNAVAILABLE = 2;
const STATUS_CODE_PURCHASED = 3;
const STATUS_CODE_CANCELLED = 4;

const BIT_PARTIAL = 1;
const BIT_UNAVAILABLE = 2;
const BIT_PURCHASED = 4;

function statusToCode(status: FieldBoothFilterEntry['purchaseStatus']): number {
  switch (status) {
    case 'partial': return STATUS_CODE_PARTIAL;
    case 'unavailable': return STATUS_CODE_UNAVAILABLE;
    case 'purchased': return STATUS_CODE_PURCHASED;
    case 'cancelled': return STATUS_CODE_CANCELLED;
    default: return STATUS_CODE_NOT_RECORDED;
  }
}

function statusCodeToBit(code: number): number {
  switch (code) {
    case STATUS_CODE_PARTIAL: return BIT_PARTIAL;
    case STATUS_CODE_UNAVAILABLE: return BIT_UNAVAILABLE;
    case STATUS_CODE_PURCHASED: return BIT_PURCHASED;
    default: return 0;
  }
}

export function defaultFieldBoothSharedFilter(): FieldBoothSharedFilter {
  return {
    statuses: {},
    deferralListId: null,
    assigneeEnabled: false,
    assigneeUserId: null,
    customerNames: [],
  };
}

export function normalizeFilterCustomerKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return FIELD_BOOTH_NO_CUSTOMER_TOKEN;
  if (trimmed === FIELD_BOOTH_NO_CUSTOMER_TOKEN) return FIELD_BOOTH_NO_CUSTOMER_TOKEN;
  return trimmed.normalize('NFKC').toLowerCase();
}

/** Smoothly strips legacy `pending`, `cancelled`, `all`, or malformed keys. */
export function sanitizeFieldBoothStatusFilter(raw: unknown): FieldBoothStatusFilter {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const result: FieldBoothStatusFilter = {};
  for (const key of VALID_STATUS_KEYS) {
    const mode = record[key];
    if (mode === 'include' || mode === 'exclude') {
      result[key] = mode;
    }
  }
  return result;
}

export function sanitizeFieldBoothSharedFilter(raw: unknown): FieldBoothSharedFilter {
  const defaults = defaultFieldBoothSharedFilter();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const record = raw as Record<string, unknown>;
  const statuses = sanitizeFieldBoothStatusFilter(record.statuses ?? record.status);
  const rawDeferral = typeof record.deferralListId === 'string'
    ? record.deferralListId.trim()
    : typeof record.deferralListKey === 'string'
      ? record.deferralListKey.trim()
      : '';
  const deferralListId = rawDeferral.length > 0 ? rawDeferral : null;
  const assigneeEnabled = typeof record.assigneeEnabled === 'boolean' ? record.assigneeEnabled : false;
  const rawAssignee = typeof record.assigneeUserId === 'string' ? record.assigneeUserId.trim() : '';
  const assigneeUserId = rawAssignee.length > 0 ? rawAssignee : null;

  const customerNames: string[] = [];
  if (Array.isArray(record.customerNames)) {
    const seen = new Set<string>();
    for (const item of record.customerNames) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      const key = normalizeFilterCustomerKey(trimmed);
      if (seen.has(key)) continue;
      seen.add(key);
      customerNames.push(trimmed || FIELD_BOOTH_NO_CUSTOMER_TOKEN);
    }
  }

  return {
    statuses,
    deferralListId,
    assigneeEnabled,
    assigneeUserId,
    customerNames,
  };
}

export function cycleFieldBoothStatusFilter(
  current: FieldBoothStatusFilter,
  status: FieldBoothPurchaseStatusKey,
): FieldBoothStatusFilter {
  const next: FieldBoothStatusFilter = sanitizeFieldBoothStatusFilter(current);
  const prevMode = next[status];
  if (prevMode === 'exclude') {
    delete next[status];
  } else if (prevMode === 'include') {
    next[status] = 'exclude';
  } else {
    next[status] = 'include';
  }
  return next;
}

export function matchesFieldBoothStatusFilter(
  status: FieldBoothPurchaseStatusKey | 'not_recorded' | 'cancelled',
  filter: FieldBoothStatusFilter,
): boolean {
  let includeMask = 0;
  let excludeMask = 0;
  if (filter.partial === 'include') includeMask |= BIT_PARTIAL;
  else if (filter.partial === 'exclude') excludeMask |= BIT_PARTIAL;
  if (filter.unavailable === 'include') includeMask |= BIT_UNAVAILABLE;
  else if (filter.unavailable === 'exclude') excludeMask |= BIT_UNAVAILABLE;
  if (filter.purchased === 'include') includeMask |= BIT_PURCHASED;
  else if (filter.purchased === 'exclude') excludeMask |= BIT_PURCHASED;

  if (includeMask === 0 && excludeMask === 0) return true;
  const bit = statusCodeToBit(statusToCode(status));
  if (includeMask !== 0 && (includeMask & bit) === 0) return false;
  if (excludeMask !== 0 && (excludeMask & bit) !== 0) return false;
  return true;
}

export function resolveEffectiveAssigneeFilterId(
  filter: Pick<FieldBoothSharedFilter, 'assigneeEnabled' | 'assigneeUserId'>,
  currentUserId: string,
): string | null {
  if (!filter.assigneeEnabled) return null;
  const target = filter.assigneeUserId?.trim();
  return target ? target : (currentUserId || null);
}

export function countActiveFieldBoothFilters(filter: FieldBoothSharedFilter): number {
  let count = 0;
  for (const key of VALID_STATUS_KEYS) {
    const mode = filter.statuses[key];
    if (mode === 'include' || mode === 'exclude') count++;
  }
  if (filter.deferralListId) count++;
  if (filter.assigneeEnabled) count++;
  if (filter.customerNames.length > 0) count++;
  return count;
}

/** Count active filter dimensions excluding deferral list (used for filter badges when deferral is shown separately). */
export function countNonDeferralBoothFilters(filter: FieldBoothSharedFilter): number {
  let count = 0;
  for (const key of VALID_STATUS_KEYS) {
    const mode = filter.statuses[key];
    if (mode === 'include' || mode === 'exclude') count++;
  }
  if (filter.assigneeEnabled) count++;
  if (filter.customerNames.length > 0) count++;
  return count;
}

export function isFieldBoothSharedFilterActive(filter: FieldBoothSharedFilter): boolean {
  return countActiveFieldBoothFilters(filter) > 0;
}

export function resetFieldBoothSharedFilter(): FieldBoothSharedFilter {
  return defaultFieldBoothSharedFilter();
}

export function readFieldBoothSharedFilter(
  scope: string,
  storage?: Pick<Storage, 'getItem'>,
): FieldBoothSharedFilter {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return defaultFieldBoothSharedFilter();
    const raw = store.getItem(`${FIELD_BOOTH_FILTER_STORAGE_PREFIX}${scope}`);
    if (!raw) return defaultFieldBoothSharedFilter();
    return sanitizeFieldBoothSharedFilter(JSON.parse(raw));
  } catch {
    return defaultFieldBoothSharedFilter();
  }
}

export function writeFieldBoothSharedFilter(
  scope: string,
  filter: FieldBoothSharedFilter,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(`${FIELD_BOOTH_FILTER_STORAGE_PREFIX}${scope}`, JSON.stringify(sanitizeFieldBoothSharedFilter(filter)));
  } catch {
    /* Ignore storage quota or private-mode failures. */
  }
}

export function buildFieldBoothFilterIndex(entries: readonly FieldBoothFilterEntry[]): FieldBoothFilterIndex {
  const n = entries.length;
  const boothIds = new Array<string>(n);
  const statusBits = new Uint8Array(n);
  const deferralIds = new Array<string | null>(n);
  const assigneeLists = new Array<readonly string[] | undefined>(n);
  const customerKeyLists = new Array<readonly string[] | undefined>(n);

  const byStatusBit = new Map<number, number[]>();
  const byDeferral = new Map<string, number[]>();
  const byAssignee = new Map<string, number[]>();
  const byCustomer = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const entry = entries[i]!;
    boothIds[i] = entry.boothId;

    const bit = statusCodeToBit(statusToCode(entry.purchaseStatus));
    statusBits[i] = bit;
    if (bit !== 0) {
      let bucket = byStatusBit.get(bit);
      if (!bucket) { bucket = []; byStatusBit.set(bit, bucket); }
      bucket.push(i);
    }

    const defId = entry.activeDeferralKind?.trim() || null;
    deferralIds[i] = defId;
    if (defId) {
      let bucket = byDeferral.get(defId);
      if (!bucket) { bucket = []; byDeferral.set(defId, bucket); }
      bucket.push(i);
    }

    const assignees = entry.assigneeIds;
    assigneeLists[i] = assignees;
    if (assignees && assignees.length > 0) {
      for (let j = 0; j < assignees.length; j++) {
        const uid = assignees[j]!;
        if (!uid) continue;
        let bucket = byAssignee.get(uid);
        if (!bucket) { bucket = []; byAssignee.set(uid, bucket); }
        if (bucket[bucket.length - 1] !== i) bucket.push(i);
      }
    }

    const customers = entry.customerNames;
    if (customers && customers.length > 0) {
      const normalized = new Array<string>(customers.length);
      for (let j = 0; j < customers.length; j++) {
        const key = normalizeFilterCustomerKey(customers[j]!);
        normalized[j] = key;
        let bucket = byCustomer.get(key);
        if (!bucket) { bucket = []; byCustomer.set(key, bucket); }
        if (bucket[bucket.length - 1] !== i) bucket.push(i);
      }
      customerKeyLists[i] = normalized;
    } else {
      customerKeyLists[i] = undefined;
    }
  }

  return {
    totalCount: n,
    match(filter: FieldBoothSharedFilter, currentUserId: string): Set<string> | null {
      let includeMask = 0;
      let excludeMask = 0;
      if (filter.statuses.partial === 'include') includeMask |= BIT_PARTIAL;
      else if (filter.statuses.partial === 'exclude') excludeMask |= BIT_PARTIAL;
      if (filter.statuses.unavailable === 'include') includeMask |= BIT_UNAVAILABLE;
      else if (filter.statuses.unavailable === 'exclude') excludeMask |= BIT_UNAVAILABLE;
      if (filter.statuses.purchased === 'include') includeMask |= BIT_PURCHASED;
      else if (filter.statuses.purchased === 'exclude') excludeMask |= BIT_PURCHASED;

      const deferralTarget = filter.deferralListId?.trim() || null;
      const assigneeTarget = resolveEffectiveAssigneeFilterId(filter, currentUserId);
      const hasCustomers = filter.customerNames.length > 0;

      if (includeMask === 0 && excludeMask === 0 && !deferralTarget && !assigneeTarget && !hasCustomers) {
        return null;
      }

      const customerKeySet = hasCustomers
        ? new Set(filter.customerNames.map(normalizeFilterCustomerKey))
        : null;

      // Pick the smallest positive inverted-index candidate pool to avoid scanning all 33k booths.
      let candidates: number[] | null = null;
      let candidateLen = n;

      if (deferralTarget) {
        const bucket = byDeferral.get(deferralTarget);
        if (!bucket || bucket.length === 0) return new Set();
        candidates = bucket;
        candidateLen = bucket.length;
      }

      if (assigneeTarget) {
        const bucket = byAssignee.get(assigneeTarget);
        if (!bucket || bucket.length === 0) return new Set();
        if (bucket.length < candidateLen) {
          candidates = bucket;
          candidateLen = bucket.length;
        }
      }

      if (customerKeySet) {
        let totalEst = 0;
        let singleBucket: number[] | null = null;
        let nonEmptyCount = 0;
        for (const key of customerKeySet) {
          const bucket = byCustomer.get(key);
          if (bucket && bucket.length > 0) {
            totalEst += bucket.length;
            singleBucket = bucket;
            nonEmptyCount++;
          }
        }
        if (totalEst === 0) return new Set();
        if (nonEmptyCount === 1 && singleBucket && singleBucket.length < candidateLen) {
          candidates = singleBucket;
          candidateLen = singleBucket.length;
        } else if (totalEst < candidateLen) {
          const merged = new Array<number>(totalEst);
          let pos = 0;
          for (const key of customerKeySet) {
            const bucket = byCustomer.get(key);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) merged[pos++] = bucket[k]!;
          }
          candidates = merged;
          candidateLen = merged.length;
        }
      }

      if (includeMask !== 0) {
        let totalEst = 0;
        let singleBucket: number[] | null = null;
        let nonEmptyCount = 0;
        for (const bit of [BIT_PARTIAL, BIT_UNAVAILABLE, BIT_PURCHASED]) {
          if ((includeMask & bit) === 0 || (excludeMask & bit) !== 0) continue;
          const bucket = byStatusBit.get(bit);
          if (bucket && bucket.length > 0) {
            totalEst += bucket.length;
            singleBucket = bucket;
            nonEmptyCount++;
          }
        }
        if (totalEst === 0) return new Set();
        if (nonEmptyCount === 1 && singleBucket && singleBucket.length < candidateLen) {
          candidates = singleBucket;
          candidateLen = singleBucket.length;
        } else if (totalEst < candidateLen) {
          const merged = new Array<number>(totalEst);
          let pos = 0;
          for (const bit of [BIT_PARTIAL, BIT_UNAVAILABLE, BIT_PURCHASED]) {
            if ((includeMask & bit) === 0 || (excludeMask & bit) !== 0) continue;
            const bucket = byStatusBit.get(bit);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) merged[pos++] = bucket[k]!;
          }
          candidates = merged;
          candidateLen = merged.length;
        }
      }

      const matched = new Set<string>();
      const checkIndex = (idx: number) => {
        const bit = statusBits[idx]!;
        if (includeMask !== 0 && (includeMask & bit) === 0) return;
        if (excludeMask !== 0 && (excludeMask & bit) !== 0) return;
        if (deferralTarget && deferralIds[idx] !== deferralTarget) return;
        if (assigneeTarget) {
          const list = assigneeLists[idx];
          if (!list || !list.includes(assigneeTarget)) return;
        }
        if (customerKeySet) {
          const keys = customerKeyLists[idx];
          if (!keys) return;
          let found = false;
          for (let k = 0; k < keys.length; k++) {
            if (customerKeySet.has(keys[k]!)) { found = true; break; }
          }
          if (!found) return;
        }
        matched.add(boothIds[idx]!);
      };

      if (candidates !== null) {
        for (let i = 0; i < candidates.length; i++) {
          checkIndex(candidates[i]!);
        }
      } else {
        for (let i = 0; i < n; i++) {
          checkIndex(i);
        }
      }
      return matched;
    },
  };
}

export function filterFieldBoothEntries<T extends FieldBoothFilterEntry>(
  entries: readonly T[],
  filter: FieldBoothSharedFilter,
  currentUserId: string,
): T[] {
  const index = buildFieldBoothFilterIndex(entries);
  const matched = index.match(filter, currentUserId);
  if (matched === null) return entries.slice();
  return entries.filter(entry => matched.has(entry.boothId));
}
