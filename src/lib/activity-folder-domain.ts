import {
  ACTIVITY_FOLDER_MAX_DEPTH,
  ACTIVITY_FOLDER_MAX_PER_EVENT,
  normalizeFolderName,
  type ActivityFolderIcon,
  type ActivityFolderScope,
  type ActivityFolderTone,
} from './activity-folder-meta.ts';

export const MAX_FOLDERS_PER_EVENT = ACTIVITY_FOLDER_MAX_PER_EVENT;

export type ActivityFolderAssignMode = 'set' | 'add' | 'remove';

export interface ActivityFolderAssignedItem {
  eventId: string;
  folderIds: string[];
}

export class ActivityFolderLimitError extends Error {
  readonly code = '23514' as const;
  readonly eventId: string;
  readonly maxFoldersPerEvent: number;

  constructor(eventId: string, maxFoldersPerEvent = MAX_FOLDERS_PER_EVENT) {
    super(`单场活动最多归属 ${maxFoldersPerEvent} 个文件夹。`);
    this.name = 'ActivityFolderLimitError';
    this.eventId = eventId;
    this.maxFoldersPerEvent = maxFoldersPerEvent;
  }
}

export interface ActivityFolderBase {
  id: string;
  scope: ActivityFolderScope;
  parentId: string | null;
  name: string;
  colorTone: ActivityFolderTone;
  icon: ActivityFolderIcon;
  sortOrder: number;
  revision: number;
  eventIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TeamActivityFolder extends ActivityFolderBase {
  scope: 'team';
  teamId: string;
  parentId: null;
}

export interface PersonalActivityFolder extends ActivityFolderBase {
  scope: 'personal';
  teamId?: undefined;
}

export type ActivityFolder = TeamActivityFolder | PersonalActivityFolder;

export interface TeamActivityFoldersSnapshot {
  teamId: string;
  canManage: boolean;
  folders: TeamActivityFolder[];
  maxFoldersPerEvent: number;
  eventFolderIds: Record<string, string[]>;
}

export interface PersonalActivityFoldersSnapshot {
  folders: PersonalActivityFolder[];
  maxFoldersPerEvent: number;
  eventFolderIds: Record<string, string[]>;
}

export type ActivityFolderSelection = string | null | '__unfiled__';

export interface ActivityFolderTreeNode<T extends ActivityFolder = ActivityFolder> {
  folder: T;
  depth: number;
  /** Visible in-scope events assigned directly to this folder. */
  directCount: number;
  /** Unique visible in-scope events assigned to this folder or any descendant. */
  count: number;
}

export type PersonalFolderReparentValidation =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'self_parent' | 'parent_not_found' | 'cycle' | 'max_depth' };

export function sortActivityFolders<T extends Pick<ActivityFolder, 'id' | 'sortOrder' | 'createdAt'>>(
  folders: readonly T[],
): T[] {
  return [...folders].sort(
    (a, b) => a.sortOrder - b.sortOrder
      || a.createdAt.localeCompare(b.createdAt)
      || a.id.localeCompare(b.id),
  );
}

/** Cycle-safe collection of a folder and all of its descendants. */
export function collectActivityFolderSubtreeIds(
  folders: readonly Pick<ActivityFolder, 'id' | 'parentId'>[],
  folderId: string,
): Set<string> {
  const result = new Set<string>([folderId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const folder of folders) {
      if (folder.parentId && result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        expanded = true;
      }
    }
  }
  return result;
}

export function collectFiledActivityIds(
  folders: readonly Pick<ActivityFolder, 'eventIds'>[],
): Set<string> {
  const filed = new Set<string>();
  for (const folder of folders) {
    for (const eventId of folder.eventIds) filed.add(eventId);
  }
  return filed;
}

function hasSortableFolderKeys<T extends Pick<ActivityFolder, 'eventIds'>>(
  folders: readonly T[],
): folders is readonly (T & Pick<ActivityFolder, 'id' | 'sortOrder' | 'createdAt'>)[] {
  return folders.every(folder => {
    const candidate = folder as Partial<ActivityFolder>;
    return typeof candidate.id === 'string'
      && typeof candidate.sortOrder === 'number'
      && typeof candidate.createdAt === 'string';
  });
}

/** Returns every folder an event belongs to, deterministically ordered by (sortOrder, createdAt, id) when available. */
export function findActivityFolders<T extends Pick<ActivityFolder, 'eventIds'>>(
  folders: readonly T[],
  eventId: string,
): T[] {
  const target = eventId.toLowerCase();
  const ordered = hasSortableFolderKeys(folders) ? sortActivityFolders(folders) : folders;
  return ordered.filter(folder => folder.eventIds.some(id => id.toLowerCase() === target));
}

export function findActivityFolder<T extends Pick<ActivityFolder, 'eventIds'>>(
  folders: readonly T[],
  eventId: string,
): T | null {
  return findActivityFolders(folders, eventId)[0] ?? null;
}

/** Builds a canonical `{ [eventId]: folderIds[] }` index ordered by folder `(sortOrder, createdAt, id)`. */
export function buildEventFolderIdsMap(
  folders: readonly Pick<ActivityFolder, 'id' | 'eventIds' | 'sortOrder' | 'createdAt'>[],
): Record<string, string[]> {
  const ordered = sortActivityFolders(folders);
  const map: Record<string, string[]> = {};
  for (const folder of ordered) {
    for (const eventId of folder.eventIds) {
      const list = map[eventId];
      if (!list) {
        map[eventId] = [folder.id];
      } else if (!list.includes(folder.id)) {
        list.push(folder.id);
      }
    }
  }
  return map;
}

export function countUnfiledActivities(
  eventIds: readonly string[],
  folders: readonly Pick<ActivityFolder, 'eventIds'>[],
): number {
  const filed = new Set<string>();
  for (const folder of folders) {
    for (const id of folder.eventIds) filed.add(id.toLowerCase());
  }
  const seen = new Set<string>();
  let count = 0;
  for (const id of eventIds) {
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!filed.has(key)) count += 1;
  }
  return count;
}

/**
 * Filters an activity list by folder selection (always deduplicated by event ID):
 * - `null`: all unique activities
 * - `'__unfiled__'`: activities not assigned to any folder in this namespace (derived state)
 * - `<folderId>`: unique activities in that folder or any descendant folder
 */
export function filterActivitiesByFolder<E extends { id: string }>(
  events: readonly E[],
  folders: readonly Pick<ActivityFolder, 'id' | 'parentId' | 'eventIds'>[],
  selection: ActivityFolderSelection,
): E[] {
  const dedupe = (list: readonly E[]): E[] => {
    const seen = new Set<string>();
    const out: E[] = [];
    for (const event of list) {
      const key = event.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(event);
    }
    return out;
  };
  if (selection === null) return dedupe(events);
  if (selection === '__unfiled__') {
    const filed = new Set<string>();
    for (const folder of folders) {
      for (const id of folder.eventIds) filed.add(id.toLowerCase());
    }
    return dedupe(events).filter(event => !filed.has(event.id.toLowerCase()));
  }
  const subtree = collectActivityFolderSubtreeIds(folders, selection);
  const allowed = new Set<string>();
  for (const folder of folders) {
    if (!subtree.has(folder.id)) continue;
    for (const eventId of folder.eventIds) allowed.add(eventId.toLowerCase());
  }
  return dedupe(events).filter(event => allowed.has(event.id.toLowerCase()));
}

/** Depth-first flattened folder tree; orphaned or cyclic parents are lifted safely to root. */
export function buildActivityFolderTree<T extends ActivityFolder>(
  folders: readonly T[],
  visibleEventIds: ReadonlySet<string> | readonly string[],
): ActivityFolderTreeNode<T>[] {
  const ordered = sortActivityFolders(folders);
  const inScope = new Set<string>();
  for (const id of visibleEventIds) inScope.add(id.toLowerCase());
  const known = new Set(ordered.map(folder => folder.id));
  const visited = new Set<string>();
  const out: ActivityFolderTreeNode<T>[] = [];

  const pushNode = (folder: T, depth: number) => {
    visited.add(folder.id);
    const directUnique = new Set<string>();
    for (const id of folder.eventIds) {
      const key = id.toLowerCase();
      if (inScope.has(key)) directUnique.add(key);
    }
    const subtree = collectActivityFolderSubtreeIds(ordered, folder.id);
    const unique = new Set<string>();
    for (const candidate of ordered) {
      if (!subtree.has(candidate.id)) continue;
      for (const id of candidate.eventIds) {
        const key = id.toLowerCase();
        if (inScope.has(key)) unique.add(key);
      }
    }
    out.push({ folder, depth, directCount: directUnique.size, count: unique.size });
    if (depth < ACTIVITY_FOLDER_MAX_DEPTH) {
      walk(folder.id, depth + 1);
    }
  };

  const walk = (parentId: string | null, depth: number) => {
    for (const folder of ordered) {
      if (visited.has(folder.id)) continue;
      const effectiveParent =
        folder.parentId && folder.parentId !== folder.id && known.has(folder.parentId)
          ? folder.parentId
          : null;
      if (effectiveParent !== parentId) continue;
      pushNode(folder, depth);
    }
  };

  walk(null, 0);
  // Lift any disconnected cyclic remnants so no folder is silently dropped.
  for (const folder of ordered) {
    if (!visited.has(folder.id)) pushNode(folder, 0);
  }
  return out;
}

export function activityFolderBreadcrumb<T extends Pick<ActivityFolder, 'id' | 'parentId'>>(
  folders: readonly T[],
  folderId: string | null,
): T[] {
  if (!folderId) return [];
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const seen = new Set<string>();
  const path: T[] = [];
  let cursor = byId.get(folderId);
  while (cursor && !seen.has(cursor.id) && path.length <= ACTIVITY_FOLDER_MAX_DEPTH + 1) {
    seen.add(cursor.id);
    path.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return path;
}

/**
 * Mirrors Postgres `private.guard_personal_activity_folder_hierarchy()` on the client:
 * rejects self-parenting, cycles, missing parents, and nesting exceeding depth 6 (accounting for subtree height).
 */
export function canReparentPersonalFolder(
  folders: readonly Pick<PersonalActivityFolder, 'id' | 'parentId'>[],
  folderId: string,
  nextParentId: string | null,
): PersonalFolderReparentValidation {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  if (!byId.has(folderId)) return { ok: false, reason: 'not_found' };
  if (nextParentId === null) return { ok: true };
  if (nextParentId === folderId) return { ok: false, reason: 'self_parent' };
  if (!byId.has(nextParentId)) return { ok: false, reason: 'parent_not_found' };

  // Walk ancestors from nextParentId to compute target depth and detect cycles.
  let ancestorDepth = 0;
  let cursor: string | null = nextParentId;
  const seen = new Set<string>();
  while (cursor !== null) {
    if (cursor === folderId) return { ok: false, reason: 'cycle' };
    if (seen.has(cursor)) return { ok: false, reason: 'cycle' };
    seen.add(cursor);
    ancestorDepth += 1;
    if (ancestorDepth > ACTIVITY_FOLDER_MAX_DEPTH) return { ok: false, reason: 'max_depth' };
    cursor = byId.get(cursor)?.parentId ?? null;
  }

  // Compute current subtree height rooted at folderId.
  const childrenByParent = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const list = childrenByParent.get(folder.parentId);
    if (list) list.push(folder.id);
    else childrenByParent.set(folder.parentId, [folder.id]);
  }
  let maxSubtreeHeight = 0;
  const stack: Array<{ id: string; depth: number }> = [{ id: folderId, depth: 0 }];
  const visited = new Set<string>([folderId]);
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > maxSubtreeHeight) maxSubtreeHeight = current.depth;
    for (const childId of childrenByParent.get(current.id) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      stack.push({ id: childId, depth: current.depth + 1 });
    }
  }

  if (ancestorDepth + maxSubtreeHeight > ACTIVITY_FOLDER_MAX_DEPTH) {
    return { ok: false, reason: 'max_depth' };
  }
  return { ok: true };
}

export function hasDuplicateFolderName(
  folders: readonly Pick<ActivityFolder, 'id' | 'name'>[],
  candidateName: string,
  excludeFolderId?: string,
): boolean {
  const normalized = normalizeFolderName(candidateName).toLowerCase();
  if (!normalized) return false;
  return folders.some(
    folder => folder.id !== excludeFolderId && normalizeFolderName(folder.name).toLowerCase() === normalized,
  );
}

/**
 * Pure state helper: inserts or replaces a folder, optionally preserving single-folder exclusivity for `folder.eventIds`
 * (`exclusive: true` by default to match legacy create/exclusive move; pass `{ exclusive: false }` on metadata edits
 * so multi-folder memberships in sibling folders remain intact), and applies authoritative server revisions.
 */
export function upsertActivityFolder<T extends ActivityFolder>(
  folders: readonly T[],
  folder: T,
  updatedFolderRevisions?: Readonly<Record<string, number>>,
  options?: { exclusive?: boolean },
): T[] {
  const exclusive = options?.exclusive !== false;
  const moving = exclusive ? new Set(folder.eventIds.map(id => id.toLowerCase())) : new Set<string>();
  const exists = folders.some(item => item.id === folder.id);
  const updated = folders.map(item => {
    if (item.id === folder.id) return { ...folder, eventIds: [...folder.eventIds] };
    const nextRevision = updatedFolderRevisions?.[item.id] ?? item.revision;
    if (moving.size === 0) {
      return nextRevision === item.revision ? item : { ...item, revision: nextRevision };
    }
    const filtered = item.eventIds.filter(id => !moving.has(id.toLowerCase()));
    return filtered.length === item.eventIds.length && nextRevision === item.revision
      ? item
      : { ...item, eventIds: filtered, revision: nextRevision };
  });
  return sortActivityFolders(exists ? updated : [...updated, { ...folder, eventIds: [...folder.eventIds] }]);
}

/** Pure state helper: removes a folder and lifts any direct children to the deleted folder's parent (bumping lifted revisions). */
export function removeActivityFolder<T extends ActivityFolder>(
  folders: readonly T[],
  folderId: string,
): T[] {
  const target = folders.find(item => item.id === folderId);
  if (!target) return [...folders];
  const fallbackParent = target.parentId;
  return folders
    .filter(item => item.id !== folderId)
    .map(item => (item.parentId === folderId
      ? { ...item, parentId: fallbackParent, revision: item.revision + 1 }
      : item));
}

export interface ActivityFolderMultiAssignmentInput {
  eventIds: readonly string[];
  folderIds: readonly string[];
  mode: ActivityFolderAssignMode;
  maxFoldersPerEvent?: number;
  updatedFolderRevisions?: Readonly<Record<string, number>>;
}

/**
 * Pure state helper for D1-Plus multi-folder assignment (`'set' | 'add' | 'remove'`).
 * Validates the max-folders-per-event invariant atomically across all target events before producing new state.
 */
export function applyActivityFolderMultiAssignment<T extends ActivityFolder>(
  folders: readonly T[],
  input: ActivityFolderMultiAssignmentInput,
): T[] {
  const maxFoldersPerEvent = input.maxFoldersPerEvent ?? MAX_FOLDERS_PER_EVENT;
  const uniqueEventIds = [...new Set(input.eventIds.map(id => id.toLowerCase()))];
  if (uniqueEventIds.length === 0) return [...folders];

  const uniqueFolderIds = [...new Set(input.folderIds.map(id => id.toLowerCase()))];
  const folderIdSet = new Set(folders.map(folder => folder.id.toLowerCase()));
  for (const fid of uniqueFolderIds) {
    if (!folderIdSet.has(fid)) {
      throw new Error('目标文件夹不存在，请刷新后重试。');
    }
  }

  const targetFolderSet = new Set(uniqueFolderIds);
  const eventSet = new Set(uniqueEventIds);

  const revMap = new Map<string, number>();
  if (input.updatedFolderRevisions) {
    for (const [k, v] of Object.entries(input.updatedFolderRevisions)) revMap.set(k.toLowerCase(), v);
  }

  if (input.mode === 'set') {
    if (uniqueFolderIds.length > maxFoldersPerEvent) {
      throw new ActivityFolderLimitError(uniqueEventIds[0], maxFoldersPerEvent);
    }
    return folders.map(folder => {
      const folderKey = folder.id.toLowerCase();
      const remaining = folder.eventIds.filter(id => !eventSet.has(id.toLowerCase()));
      const nextEventIds = targetFolderSet.has(folderKey) ? [...remaining, ...uniqueEventIds] : remaining;
      const nextRevision = revMap.get(folderKey) ?? folder.revision;
      const unchanged = nextEventIds.length === folder.eventIds.length
        && nextEventIds.every((id, idx) => id === folder.eventIds[idx])
        && nextRevision === folder.revision;
      return unchanged ? folder : { ...folder, eventIds: nextEventIds, revision: nextRevision };
    });
  }

  if (input.mode === 'add') {
    if (uniqueFolderIds.length === 0) return [...folders];
    if (uniqueFolderIds.length > maxFoldersPerEvent) {
      throw new ActivityFolderLimitError(uniqueEventIds[0], maxFoldersPerEvent);
    }
    // Check resulting cap for every target event before changing any folder.
    for (const eid of uniqueEventIds) {
      let existingOutside = 0;
      for (const folder of folders) {
        const fid = folder.id.toLowerCase();
        if (targetFolderSet.has(fid)) continue;
        if (folder.eventIds.some(id => id.toLowerCase() === eid)) existingOutside += 1;
      }
      if (existingOutside + uniqueFolderIds.length > maxFoldersPerEvent) {
        throw new ActivityFolderLimitError(eid, maxFoldersPerEvent);
      }
    }
    return folders.map(folder => {
      const folderKey = folder.id.toLowerCase();
      const nextRevision = revMap.get(folderKey) ?? folder.revision;
      if (!targetFolderSet.has(folderKey)) {
        return nextRevision === folder.revision ? folder : { ...folder, revision: nextRevision };
      }
      const existing = new Set(folder.eventIds.map(id => id.toLowerCase()));
      const toAdd = uniqueEventIds.filter(eid => !existing.has(eid));
      if (toAdd.length === 0 && nextRevision === folder.revision) return folder;
      return { ...folder, eventIds: [...folder.eventIds, ...toAdd], revision: nextRevision };
    });
  }

  // mode === 'remove'
  if (uniqueFolderIds.length === 0) return [...folders];
  return folders.map(folder => {
    const folderKey = folder.id.toLowerCase();
    const nextRevision = revMap.get(folderKey) ?? folder.revision;
    if (!targetFolderSet.has(folderKey)) {
      return nextRevision === folder.revision ? folder : { ...folder, revision: nextRevision };
    }
    const remaining = folder.eventIds.filter(id => !eventSet.has(id.toLowerCase()));
    if (remaining.length === folder.eventIds.length && nextRevision === folder.revision) return folder;
    return { ...folder, eventIds: remaining, revision: nextRevision };
  });
}

/**
 * Pure state helper: applies authoritative server `items: { eventId, folderIds }[]` and `updatedFolderRevisions`
 * returned by `assign_team_activity_folder_items` / `assign_personal_activity_folder_items`.
 */
export function applyActivityFolderAssignmentItems<T extends ActivityFolder>(
  folders: readonly T[],
  items: readonly { eventId: string; folderIds: readonly string[] }[],
  updatedFolderRevisions?: Readonly<Record<string, number>>,
): T[] {
  if (items.length === 0 && (!updatedFolderRevisions || Object.keys(updatedFolderRevisions).length === 0)) {
    return [...folders];
  }
  const membershipByEvent = new Map<string, Set<string>>();
  const touchedEventOrder: string[] = [];
  for (const item of items) {
    const eid = item.eventId.toLowerCase();
    if (!membershipByEvent.has(eid)) touchedEventOrder.push(eid);
    membershipByEvent.set(eid, new Set(item.folderIds.map(id => id.toLowerCase())));
  }
  const revMap = new Map<string, number>();
  if (updatedFolderRevisions) {
    for (const [k, v] of Object.entries(updatedFolderRevisions)) revMap.set(k.toLowerCase(), v);
  }
  return folders.map(folder => {
    const folderKey = folder.id.toLowerCase();
    const nextRevision = revMap.get(folderKey) ?? folder.revision;
    const retained = folder.eventIds.filter(id => !membershipByEvent.has(id.toLowerCase()));
    const addedForFolder: string[] = [];
    for (const eid of touchedEventOrder) {
      if (membershipByEvent.get(eid)?.has(folderKey)) {
        addedForFolder.push(eid);
      }
    }
    const nextEventIds = addedForFolder.length > 0 ? [...retained, ...addedForFolder] : retained;
    const unchanged = nextEventIds.length === folder.eventIds.length
      && nextEventIds.every((id, idx) => id === folder.eventIds[idx])
      && nextRevision === folder.revision;
    return unchanged ? folder : { ...folder, eventIds: nextEventIds, revision: nextRevision };
  });
}

/**
 * Collects optimistic-concurrency `p_expected_folder_revisions` for every folder touched by a multi-folder mutation.
 */
export function buildExpectedFolderRevisions(
  folders: readonly Pick<ActivityFolder, 'id' | 'revision' | 'eventIds'>[],
  eventIds: readonly string[],
  targetFolderIds: readonly string[],
  mode: ActivityFolderAssignMode,
): Record<string, number> {
  const targetSet = new Set(targetFolderIds.map(id => id.toLowerCase()));
  const eventSet = new Set(eventIds.map(id => id.toLowerCase()));
  const includeCurrentHolders = mode === 'set' || mode === 'add';
  const expected: Record<string, number> = {};
  for (const folder of folders) {
    const key = folder.id.toLowerCase();
    const touched = targetSet.has(key)
      || (includeCurrentHolders && folder.eventIds.some(eid => eventSet.has(eid.toLowerCase())));
    if (touched) expected[key] = folder.revision;
  }
  return expected;
}

export interface ActivityFolderBadgeSummary<
  T extends Pick<ActivityFolder, 'id' | 'name' | 'colorTone' | 'icon'> = ActivityFolder,
> {
  primary: T;
  extraCount: number;
  folders: T[];
  tooltip: string;
}

/** Summarizes an event's 0..5 folder memberships for card badges (`primary` + `+N` overflow + full tooltip). */
export function summarizeActivityFolderBadge<
  T extends Pick<ActivityFolder, 'id' | 'name' | 'colorTone' | 'icon' | 'eventIds'>,
>(
  folders: readonly T[],
  eventId: string,
): ActivityFolderBadgeSummary<T> | null {
  const assigned = findActivityFolders(folders, eventId);
  if (assigned.length === 0) return null;
  return {
    primary: assigned[0],
    extraCount: assigned.length - 1,
    folders: assigned,
    tooltip: assigned.map(folder => folder.name).join('、'),
  };
}

export type FolderCheckState = 'checked' | 'unchecked' | 'indeterminate';

export interface FolderAssignOptionState {
  folderId: string;
  checkState: FolderCheckState;
  assignedCount: number;
  totalCount: number;
  /** True when adding this folder would exceed `maxFoldersPerEvent` for at least one selected event. */
  blockedByCap: boolean;
}

/** Computes checkbox tri-state (`checked` / `indeterminate` / `unchecked`) and max-5 cap flags for single or batch targets. */
export function computeFolderAssignStates(
  folders: readonly Pick<ActivityFolder, 'id' | 'eventIds'>[],
  selectedEventIds: readonly string[],
  maxFoldersPerEvent = MAX_FOLDERS_PER_EVENT,
): {
  statesByFolderId: Record<string, FolderAssignOptionState>;
  minAssignedFolders: number;
  maxAssignedFolders: number;
  hasAnyMembership: boolean;
} {
  const uniqueEvents = [...new Set(selectedEventIds.map(id => id.toLowerCase()))];
  const totalCount = uniqueEvents.length;
  const membershipsByEvent = new Map<string, Set<string>>();
  for (const eid of uniqueEvents) membershipsByEvent.set(eid, new Set());
  for (const folder of folders) {
    const fid = folder.id.toLowerCase();
    for (const eid of folder.eventIds) {
      const set = membershipsByEvent.get(eid.toLowerCase());
      if (set) set.add(fid);
    }
  }

  let minAssignedFolders = totalCount > 0 ? Number.POSITIVE_INFINITY : 0;
  let maxAssignedFolders = 0;
  for (const set of membershipsByEvent.values()) {
    if (set.size < minAssignedFolders) minAssignedFolders = set.size;
    if (set.size > maxAssignedFolders) maxAssignedFolders = set.size;
  }
  if (!Number.isFinite(minAssignedFolders)) minAssignedFolders = 0;

  const statesByFolderId: Record<string, FolderAssignOptionState> = {};
  for (const folder of folders) {
    const fid = folder.id.toLowerCase();
    let assignedCount = 0;
    let wouldExceedCap = false;
    for (const eid of uniqueEvents) {
      const currentSet = membershipsByEvent.get(eid)!;
      if (currentSet.has(fid)) {
        assignedCount += 1;
      } else if (currentSet.size >= maxFoldersPerEvent) {
        wouldExceedCap = true;
      }
    }
    const checkState: FolderCheckState = totalCount === 0 || assignedCount === 0
      ? 'unchecked'
      : assignedCount === totalCount ? 'checked' : 'indeterminate';
    statesByFolderId[folder.id] = {
      folderId: folder.id,
      checkState,
      assignedCount,
      totalCount,
      blockedByCap: checkState !== 'checked' && wouldExceedCap,
    };
  }

  return {
    statesByFolderId,
    minAssignedFolders,
    maxAssignedFolders,
    hasAnyMembership: maxAssignedFolders > 0,
  };
}

/**
 * Pure state helper: moves `eventIds` into `folderId` (exclusive within this namespace),
 * or unfiles them when `folderId === null`, optionally applying authoritative server revisions.
 */
export function applyActivityFolderAssignment<T extends ActivityFolder>(
  folders: readonly T[],
  eventIds: readonly string[],
  folderId: string | null,
  updatedFolderRevisions?: Readonly<Record<string, number>>,
): T[] {
  if (eventIds.length === 0) return [...folders];
  const uniqueIds = [...new Set(eventIds.map(id => id.toLowerCase()))];
  const moving = new Set(uniqueIds);
  const targetId = folderId === null ? null : folderId.toLowerCase();
  if (targetId !== null && !folders.some(item => item.id === targetId)) {
    return [...folders];
  }
  return folders.map(folder => {
    const remaining = folder.eventIds.filter(id => !moving.has(id.toLowerCase()));
    const nextRevision = updatedFolderRevisions?.[folder.id] ?? folder.revision;
    if (targetId !== null && folder.id === targetId) {
      return { ...folder, eventIds: [...remaining, ...uniqueIds], revision: nextRevision };
    }
    if (remaining.length !== folder.eventIds.length || nextRevision !== folder.revision) {
      return { ...folder, eventIds: remaining, revision: nextRevision };
    }
    return folder;
  });
}
