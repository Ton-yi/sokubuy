import {
  ACTIVITY_FOLDER_MAX_DEPTH,
  normalizeFolderName,
  type ActivityFolderIcon,
  type ActivityFolderScope,
  type ActivityFolderTone,
} from './activity-folder-meta.ts';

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
}

export interface PersonalActivityFoldersSnapshot {
  folders: PersonalActivityFolder[];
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

export function findActivityFolder<T extends Pick<ActivityFolder, 'eventIds'>>(
  folders: readonly T[],
  eventId: string,
): T | null {
  return folders.find(folder => folder.eventIds.includes(eventId)) ?? null;
}

export function countUnfiledActivities(
  eventIds: readonly string[],
  folders: readonly Pick<ActivityFolder, 'eventIds'>[],
): number {
  const filed = collectFiledActivityIds(folders);
  let count = 0;
  for (const id of eventIds) {
    if (!filed.has(id)) count += 1;
  }
  return count;
}

/**
 * Filters an activity list by folder selection:
 * - `null`: all activities
 * - `'__unfiled__'`: activities not assigned to any folder in this namespace (derived state)
 * - `<folderId>`: activities in that folder or any descendant folder
 */
export function filterActivitiesByFolder<E extends { id: string }>(
  events: readonly E[],
  folders: readonly Pick<ActivityFolder, 'id' | 'parentId' | 'eventIds'>[],
  selection: ActivityFolderSelection,
): E[] {
  if (selection === null) return [...events];
  if (selection === '__unfiled__') {
    const filed = collectFiledActivityIds(folders);
    return events.filter(event => !filed.has(event.id));
  }
  const subtree = collectActivityFolderSubtreeIds(folders, selection);
  const allowed = new Set<string>();
  for (const folder of folders) {
    if (!subtree.has(folder.id)) continue;
    for (const eventId of folder.eventIds) allowed.add(eventId);
  }
  return events.filter(event => allowed.has(event.id));
}

/** Depth-first flattened folder tree; orphaned or cyclic parents are lifted safely to root. */
export function buildActivityFolderTree<T extends ActivityFolder>(
  folders: readonly T[],
  visibleEventIds: ReadonlySet<string> | readonly string[],
): ActivityFolderTreeNode<T>[] {
  const ordered = sortActivityFolders(folders);
  const inScope = visibleEventIds instanceof Set ? visibleEventIds : new Set(visibleEventIds);
  const known = new Set(ordered.map(folder => folder.id));
  const visited = new Set<string>();
  const out: ActivityFolderTreeNode<T>[] = [];

  const pushNode = (folder: T, depth: number) => {
    visited.add(folder.id);
    let directCount = 0;
    for (const id of folder.eventIds) {
      if (inScope.has(id)) directCount += 1;
    }
    const subtree = collectActivityFolderSubtreeIds(ordered, folder.id);
    const unique = new Set<string>();
    for (const candidate of ordered) {
      if (!subtree.has(candidate.id)) continue;
      for (const id of candidate.eventIds) {
        if (inScope.has(id)) unique.add(id);
      }
    }
    out.push({ folder, depth, directCount, count: unique.size });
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
 * Pure state helper: inserts or replaces a folder, preserves single-folder exclusivity for its eventIds,
 * and optionally applies authoritative server revisions to any affected source folders.
 */
export function upsertActivityFolder<T extends ActivityFolder>(
  folders: readonly T[],
  folder: T,
  updatedFolderRevisions?: Readonly<Record<string, number>>,
): T[] {
  const moving = new Set(folder.eventIds.map(id => id.toLowerCase()));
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
