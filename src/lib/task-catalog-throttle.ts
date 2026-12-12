/**
 * Pure helpers & scoped cache logic for throttling redundant `loadTaskEntryCatalog` RPCs
 * in `TaskManagementPage` and `FieldTemporaryOrder`.
 *
 * Imported directly by Node (`node --experimental-strip-types --test`):
 * keep free of React, CSS and browser-only APIs, use explicit `.ts` extensions,
 * `import type` for type-only imports, and only erasable TypeScript syntax.
 */
import { productPresetChanged, type BoothManagementDraft } from './booth-management.ts';
import type { TaskEntryCatalog, TaskEntryDraft } from './task-entry.ts';
import type { ManagedTask } from './task-management.ts';
import type { FieldBoothExistingMeta } from './tweet-ai-entry-adapters.ts';

export type CatalogSaveImpact = {
  catalogAffected: boolean;
  markCatalogStale: boolean;
};

/**
 * Only eagerly fetch the full event entry catalog when the user is actually on the
 * `tasks` sub-page; opening `reconciliation` or `log` directly does not need it.
 */
export function shouldEagerlyLoadTaskCatalog(input: {
  authorized: boolean;
  page: 'tasks' | 'reconciliation' | 'log';
}): boolean {
  return input.authorized && input.page === 'tasks';
}

function normalizedNameSet(names: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

/**
 * Determine whether saving a booth edit actually affects `task_entry_catalog`.
 * Editing only quantities, priorities, order notes, order images or product photos
 * leaves the catalog (map structure, booth metadata, customers, product presets) unchanged.
 */
export function classifyBoothSaveCatalogImpact(
  draft: BoothManagementDraft,
  catalog?: Pick<TaskEntryCatalog, 'customers'>,
): CatalogSaveImpact {
  if (
    draft.boothName !== undefined
    || draft.boothInfoUrl !== undefined
    || draft.boothNote !== undefined
    || draft.catalogImages !== undefined
  ) {
    return { catalogAffected: true, markCatalogStale: false };
  }

  const items = draft.items ?? [];
  const knownCustomers = catalog ? normalizedNameSet(catalog.customers) : null;
  let customerRenamedToExisting = false;
  let presetTouched = false;

  for (const item of items) {
    if (item.customerName !== undefined) {
      const nextName = item.customerName.trim();
      if (!knownCustomers || (nextName && !knownCustomers.has(nextName))) {
        return { catalogAffected: true, markCatalogStale: false };
      }
      customerRenamedToExisting = true;
    }
    if (productPresetChanged(item)) {
      presetTouched = true;
    }
  }

  if (customerRenamedToExisting || presetTouched) {
    return { catalogAffected: false, markCatalogStale: true };
  }

  return { catalogAffected: false, markCatalogStale: false };
}

function samePreset(
  existing: { name: string; referenceUnitPriceMinor?: number | null; priceConflict?: boolean },
  candidate: { name: string; referenceUnitPriceMinor: number | null; maxUnitPriceMinor: number | null },
): boolean {
  const candidatePrice = candidate.referenceUnitPriceMinor ?? candidate.maxUnitPriceMinor ?? null;
  return !existing.priceConflict
    && existing.name.trim() === candidate.name.trim()
    && (existing.referenceUnitPriceMinor ?? null) === candidatePrice;
}

/**
 * Determine whether adding tasks via `TaskEntryPanel` requires an immediate catalog reload
 * vs. lazy stale marking vs. no catalog reload at all.
 */
export function classifyTaskEntryCatalogImpact(
  draft: TaskEntryDraft,
  catalog?: TaskEntryCatalog,
): CatalogSaveImpact {
  if (!catalog) return { catalogAffected: true, markCatalogStale: false };

  if (
    draft.boothName !== undefined
    || draft.boothInfoUrl !== undefined
    || draft.boothNote !== undefined
    || (draft.catalogImages?.length ?? 0) > 0
  ) {
    return { catalogAffected: true, markCatalogStale: false };
  }

  const knownCustomers = normalizedNameSet(catalog.customers);
  const customerName = draft.customerName.trim();
  if (customerName && !knownCustomers.has(customerName)) {
    return { catalogAffected: true, markCatalogStale: false };
  }

  let matchedBooth = null;
  for (const hall of catalog.halls) {
    for (const booth of hall.booths) {
      if (booth.id === draft.boothId) {
        matchedBooth = booth;
        break;
      }
    }
    if (matchedBooth) break;
  }

  if (!matchedBooth) {
    return { catalogAffected: true, markCatalogStale: false };
  }

  if (draft.joinedBoothId) {
    if (!matchedBooth.joinedBooth?.hasTasks) {
      return { catalogAffected: true, markCatalogStale: false };
    }
    const existingProducts = matchedBooth.joinedBooth.existingProducts ?? [];
    const hasNewPreset = draft.items.some(item => !existingProducts.some(existing => samePreset(existing, item)));
    return { catalogAffected: false, markCatalogStale: hasNewPreset };
  }

  if (!matchedBooth.hasIndependentTasks) {
    return { catalogAffected: true, markCatalogStale: false };
  }

  const existingProducts = matchedBooth.existingProducts ?? [];
  const hasNewPreset = draft.items.some(item => !existingProducts.some(existing => samePreset(existing, item)));
  return { catalogAffected: false, markCatalogStale: hasNewPreset };
}

function taskPresetSignature(task: ManagedTask): string {
  const { row } = task;
  return JSON.stringify([
    row.eventBoothId,
    row.itemName.trim(),
    row.referenceUnitPriceMinor ?? null,
    row.maxUnitPriceMinor ?? null,
  ]);
}

/**
 * Determine whether deleting tasks affects `task_entry_catalog`:
 * - If any booth loses all its tasks, `hasIndependentTasks` / `joinedBooth.hasTasks` flips -> `catalogAffected: true`.
 * - If any customer loses all tasks or any booth loses a unique product preset -> `markCatalogStale: true`.
 * - Otherwise (booths, customers, and presets all remain present) -> skip catalog refetch completely.
 */
export function classifyTaskDeletionCatalogImpact(
  removedTasks: readonly ManagedTask[],
  allTasks: readonly ManagedTask[],
): CatalogSaveImpact {
  if (!removedTasks.length) {
    return { catalogAffected: false, markCatalogStale: false };
  }

  const removedIds = new Set(removedTasks.map(task => task.row.taskId));
  const remainingBooths = new Set<string>();
  const remainingCustomers = new Set<string>();
  const remainingPresets = new Set<string>();

  for (const task of allTasks) {
    if (removedIds.has(task.row.taskId)) continue;
    if (task.row.eventBoothId) remainingBooths.add(task.row.eventBoothId);
    const customer = task.row.customerName.trim();
    if (customer) remainingCustomers.add(customer);
    remainingPresets.add(taskPresetSignature(task));
  }

  for (const task of removedTasks) {
    if (task.row.eventBoothId && !remainingBooths.has(task.row.eventBoothId)) {
      return { catalogAffected: true, markCatalogStale: false };
    }
  }

  for (const task of removedTasks) {
    const customer = task.row.customerName.trim();
    if (customer && !remainingCustomers.has(customer)) {
      return { catalogAffected: false, markCatalogStale: true };
    }
    if (!remainingPresets.has(taskPresetSignature(task))) {
      return { catalogAffected: false, markCatalogStale: true };
    }
  }

  return { catalogAffected: false, markCatalogStale: false };
}

/* --------------------------------------------------------------------------
   FieldTemporaryOrder booth metadata catalog throttling & scoped cache
   -------------------------------------------------------------------------- */

export type FieldBoothCatalogScopeKey = {
  userId: string;
  teamId: string;
  eventId: string;
  mapId: string;
  eventDay: string | null;
};

export type CachedFieldBoothCatalog = {
  key: string;
  revision: string;
  fetchedAt: number;
  catalog: TaskEntryCatalog;
};

export const FIELD_BOOTH_CATALOG_CACHE_TTL_MS = 60_000;

export function buildFieldBoothCatalogScopeKey(scope: FieldBoothCatalogScopeKey): string {
  return JSON.stringify([scope.userId, scope.teamId, scope.eventId, scope.mapId, scope.eventDay ?? null]);
}

function parseStrictRevision(revision: string | undefined): bigint | null {
  return revision && /^\d+$/.test(revision) ? BigInt(revision) : null;
}

/**
 * Per-event revisions increment monotonically by +1 per accepted operation (`assign_event_revision`).
 * When `knownRevision + savedInThisRun === latestRevision` (with `savedInThisRun > 0`),
 * no intervening write occurred between `knownRevision` and `latestRevision`.
 */
export function isRevisionContiguousAfterOwnWrites(
  knownRevision: string | undefined,
  latestRevision: string | undefined,
  savedInThisRun: number,
): boolean {
  if (!Number.isInteger(savedInThisRun) || savedInThisRun <= 0) return false;
  const known = parseStrictRevision(knownRevision);
  const latest = parseStrictRevision(latestRevision);
  if (known === null || latest === null) return false;
  return known + BigInt(savedInThisRun) === latest;
}

export type FieldBoothMetaReadStrategy = 'skip' | 'use-local' | 'use-cache' | 'fetch';

export function resolveFieldBoothMetaReadStrategy(input: {
  hasPendingMeta: boolean;
  localDraftNeeded: boolean;
  hasAuthoritativeLocalMeta: boolean;
  knownSnapshotRevision?: string;
  latestRevision?: string;
  savedInThisRun: number;
  cachedCatalog?: CachedFieldBoothCatalog | null;
  expectedCacheKey: string;
  now: number;
  ttlMs?: number;
}): FieldBoothMetaReadStrategy {
  if (!input.hasPendingMeta || !input.localDraftNeeded) {
    return 'skip';
  }

  if (
    input.hasAuthoritativeLocalMeta
    && input.latestRevision
    && isRevisionContiguousAfterOwnWrites(input.knownSnapshotRevision, input.latestRevision, input.savedInThisRun)
  ) {
    return 'use-local';
  }

  const ttlMs = input.ttlMs ?? FIELD_BOOTH_CATALOG_CACHE_TTL_MS;
  const cached = input.cachedCatalog;
  if (
    cached
    && cached.key === input.expectedCacheKey
    && input.latestRevision
    && input.now - cached.fetchedAt >= 0
    && input.now - cached.fetchedAt < ttlMs
    && isRevisionContiguousAfterOwnWrites(cached.revision, input.latestRevision, input.savedInThisRun)
  ) {
    return 'use-cache';
  }

  return 'fetch';
}

export function extractBoothMetaFromCatalog(
  catalog: Pick<TaskEntryCatalog, 'halls'>,
  targetBoothId: string,
  physicalBoothId: string,
  fallbackMeta: FieldBoothExistingMeta,
  resolveUrl: (target: { boothInfoUrl?: string | null; boothURL?: string | null }) => string | null,
): FieldBoothExistingMeta {
  let liveName: string | null = fallbackMeta.boothName;
  let liveUrl: string | null = fallbackMeta.boothInfoUrl;
  let liveHasCatalog = fallbackMeta.hasCatalogImages;

  for (const hall of catalog.halls) {
    for (const booth of hall.booths) {
      if (booth.joinedBooth && booth.joinedBooth.id === targetBoothId) {
        liveName = liveName || booth.joinedBooth.boothName?.trim() || null;
        liveUrl = liveUrl || resolveUrl(booth.joinedBooth) || null;
        liveHasCatalog = liveHasCatalog
          || (booth.joinedBooth.catalogImages?.length ?? 0) > 0
          || (booth.joinedBooth.note?.images?.length ?? 0) > 0;
      } else if (booth.id === targetBoothId || booth.id === physicalBoothId) {
        liveName = liveName || booth.boothName?.trim() || null;
        liveUrl = liveUrl || resolveUrl(booth) || null;
        liveHasCatalog = liveHasCatalog
          || (booth.catalogImages?.length ?? 0) > 0
          || (booth.note?.images?.length ?? 0) > 0;
      }
    }
  }

  return {
    boothName: liveName,
    boothInfoUrl: liveUrl,
    hasCatalogImages: liveHasCatalog,
  };
}
