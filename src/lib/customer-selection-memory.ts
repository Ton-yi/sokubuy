export type CustomerSelectionScope = {
  userId: string;
  teamId: string;
  eventId: string;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const STORAGE_PREFIX = 'sokubuy.task-entry.last-customer.v1';

/**
 * Normalize a customer display name for matching and deduplication.
 * Mirrors PostgreSQL `private.task_entry_customer_name` (trimming Unicode whitespace).
 */
export function normalizeCustomerName(name: string | null | undefined): string {
  return (name ?? '').trim();
}

export function customerNameKey(name: string | null | undefined): string {
  return normalizeCustomerName(name).toLocaleLowerCase();
}

function storageKey(scope: CustomerSelectionScope): string {
  return `${STORAGE_PREFIX}:${scope.userId}:${scope.teamId}:${scope.eventId}`;
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readLastSelectedCustomerName(
  scope: CustomerSelectionScope,
  storage?: StorageLike | null,
): string {
  const target = resolveStorage(storage);
  if (!target) return '';
  try {
    return normalizeCustomerName(target.getItem(storageKey(scope)));
  } catch {
    return '';
  }
}

export function writeLastSelectedCustomerName(
  scope: CustomerSelectionScope,
  customerName: string,
  storage?: StorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  const normalized = normalizeCustomerName(customerName);
  try {
    if (!normalized) {
      target.removeItem(storageKey(scope));
    } else {
      target.setItem(storageKey(scope), normalized);
    }
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

/**
 * Sync the persisted last-selected customer name when a customer is renamed or merged.
 */
export function syncRenamedCustomerSelectionMemory(
  scope: CustomerSelectionScope,
  fromName: string,
  toName: string,
  storage?: StorageLike | null,
): boolean {
  const current = readLastSelectedCustomerName(scope, storage);
  if (!current) return false;
  const fromKey = customerNameKey(fromName);
  const next = normalizeCustomerName(toName);
  if (!fromKey || !next || customerNameKey(current) !== fromKey) return false;
  writeLastSelectedCustomerName(scope, next, storage);
  return true;
}

/**
 * Smart customer candidate sorting:
 * 1. Pin `lastSelected` first (when non-empty).
 * 2. Sort remaining candidates by descending event task frequency.
 * 3. For equal frequency, preserve team global preset order (`teamPresetOrder`) ahead of unordered names,
 *    then fall back to natural name order.
 * 4. Strictly deduplicate by normalized customer name key (never repeat the pinned top entry).
 */
export function sortCustomerCandidates(
  candidates: readonly string[],
  taskCountsByCustomer: ReadonlyMap<string, number>,
  lastSelected?: string | null,
  teamPresetOrder?: readonly string[],
): string[] {
  const counts = new Map<string, number>();
  for (const [rawName, count] of taskCountsByCustomer) {
    const key = customerNameKey(rawName);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + count);
  }

  const teamRank = new Map<string, number>();
  if (teamPresetOrder) {
    for (let i = 0; i < teamPresetOrder.length; i++) {
      const key = customerNameKey(teamPresetOrder[i]);
      if (key && !teamRank.has(key)) teamRank.set(key, i);
    }
  }

  const uniqueByKey = new Map<string, string>();
  for (const raw of candidates) {
    const clean = normalizeCustomerName(raw);
    const key = customerNameKey(clean);
    if (!key || uniqueByKey.has(key)) continue;
    uniqueByKey.set(key, clean);
  }

  const pinnedRaw = normalizeCustomerName(lastSelected);
  const pinnedKey = customerNameKey(pinnedRaw);
  const pinnedDisplay = pinnedKey ? (uniqueByKey.get(pinnedKey) ?? pinnedRaw) : '';

  const rest = [...uniqueByKey.entries()]
    .filter(([key]) => key !== pinnedKey)
    .sort(([keyA, nameA], [keyB, nameB]) => {
      const diff = (counts.get(keyB) ?? 0) - (counts.get(keyA) ?? 0);
      if (diff !== 0) return diff;
      const rankA = teamRank.get(keyA);
      const rankB = teamRank.get(keyB);
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;
      return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
    })
    .map(([, name]) => name);

  return pinnedDisplay ? [pinnedDisplay, ...rest] : rest;
}
