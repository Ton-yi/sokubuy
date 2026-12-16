import { isValidFolderTone, validateFolderIcon } from './ux-lab-folder-meta.ts';
import type {
  D1DateFilter, D1FilterState, D1TimelineProjection, D1YearMonthGroup, FolderMutationResult,
  UxLabEvent, UxLabEventStatus, UxLabFolder, UxLabFolderIcon, UxLabFolderScope, UxLabFolderTone,
  UxLabTeam, UxLabTeamGalleryItem, UxLabTeamRole,
} from './ux-lab-types.ts';

export type * from './ux-lab-types.ts';

export const PERSONAL_HOME_RECENT_LIMIT = 10;
export const TEAM_GALLERY_MAX_ITEMS = 9;
export const TEAM_ROLE_ORDER: readonly UxLabTeamRole[] = ['owner', 'manager', 'member', 'guest'];
export const UX_LAB_STATUS_ORDER: readonly UxLabEventStatus[] = [
  'active',
  'prepared',
  'settling',
  'closed',
  'archived',
  'draft',
];

export function extractEventYearMonth(event: Pick<UxLabEvent, 'startDate'>): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(event.startDate);
  if (!match) return { year: 2026, month: 1 };
  return { year: Number.parseInt(match[1], 10), month: Number.parseInt(match[2], 10) };
}

export function collectAvailableYears(events: readonly UxLabEvent[]): number[] {
  const set = new Set<number>();
  for (const event of events) set.add(extractEventYearMonth(event).year);
  return [...set].sort((a, b) => b - a);
}

export function collectAvailableMonthsForYear(events: readonly UxLabEvent[], year: number | null): number[] {
  if (year === null) return [];
  const set = new Set<number>();
  for (const event of events) {
    const ym = extractEventYearMonth(event);
    if (ym.year === year) set.add(ym.month);
  }
  return [...set].sort((a, b) => a - b);
}

export function reconcileDateFilter(events: readonly UxLabEvent[], next: D1DateFilter): D1DateFilter {
  if (next.year === null) return { year: null, month: null };
  if (next.month === null) return { year: next.year, month: null };
  const validMonths = collectAvailableMonthsForYear(events, next.year);
  return validMonths.includes(next.month) ? { year: next.year, month: next.month } : { year: next.year, month: null };
}

export function collectFolderSubtreeIds(folders: readonly UxLabFolder[], folderId: string): Set<string> {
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

export function collectFiledEventIds(folders: readonly UxLabFolder[]): Set<string> {
  const filed = new Set<string>();
  for (const folder of folders) {
    for (const id of folder.eventIds) filed.add(id);
  }
  return filed;
}

export function countUnfiledEvents(events: readonly UxLabEvent[], folders: readonly UxLabFolder[]): number {
  const filed = collectFiledEventIds(folders);
  let count = 0;
  for (const ev of events) {
    if (!filed.has(ev.id)) count += 1;
  }
  return count;
}

export function filterD1Events(
  events: readonly UxLabEvent[],
  folders: readonly UxLabFolder[],
  filter: D1FilterState,
): UxLabEvent[] {
  const needle = filter.query.trim().toLowerCase();
  const statusSet = filter.statuses.length > 0 ? new Set(filter.statuses) : null;
  let allowedEventIds: Set<string> | null = null;
  let excludeFiled: Set<string> | null = null;

  if (filter.folderId === '__unfiled__') {
    excludeFiled = collectFiledEventIds(folders);
  } else if (filter.folderId !== null) {
    const subtree = collectFolderSubtreeIds(folders, filter.folderId);
    allowedEventIds = new Set<string>();
    for (const folder of folders) {
      if (subtree.has(folder.id)) {
        for (const id of folder.eventIds) allowedEventIds.add(id);
      }
    }
  }

  return events.filter(ev => {
    if (allowedEventIds && !allowedEventIds.has(ev.id)) return false;
    if (excludeFiled && excludeFiled.has(ev.id)) return false;
    const ym = extractEventYearMonth(ev);
    if (filter.year !== null && ym.year !== filter.year) return false;
    if (filter.year !== null && filter.month !== null && ym.month !== filter.month) return false;
    if (statusSet && !statusSet.has(ev.status)) return false;
    if (needle) {
      const hay = `${ev.name} ${ev.venue} ${ev.summaryZh} ${ev.summaryJa}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function groupEventsByYearMonth(events: readonly UxLabEvent[]): D1YearMonthGroup[] {
  const map = new Map<string, D1YearMonthGroup>();
  const sorted = [...events].sort((a, b) => b.startDate.localeCompare(a.startDate));
  for (const ev of sorted) {
    const { year, month } = extractEventYearMonth(ev);
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const existing = map.get(key);
    if (existing) existing.events.push(ev);
    else map.set(key, { key, year, month, events: [ev] });
  }
  return [...map.values()].sort((a, b) => (b.year * 100 + b.month) - (a.year * 100 + a.month));
}

export function buildD1TimelineProjection(
  events: readonly UxLabEvent[],
  timelineEnabled: boolean,
): D1TimelineProjection {
  if (!timelineEnabled) return { mode: 'flat', events: [...events], groups: [] };
  const groups = groupEventsByYearMonth(events);
  return { mode: 'timeline', events: groups.flatMap(g => g.events), groups };
}

function sameFolderNamespace(a: Pick<UxLabFolder, 'scope' | 'teamId'>, b: Pick<UxLabFolder, 'scope' | 'teamId'>): boolean {
  return a.scope === b.scope && (a.teamId ?? null) === (b.teamId ?? null);
}

export function createFolder(
  folders: readonly UxLabFolder[],
  input: {
    scope: UxLabFolderScope;
    teamId?: string;
    name: string;
    colorTone?: UxLabFolderTone;
    icon?: UxLabFolderIcon;
    parentId?: string | null;
  },
): FolderMutationResult {
  const trimmed = input.name.trim();
  if (!trimmed) return { ok: false, reason: 'empty_name', folders: [...folders] };
  if (trimmed.length > 40) return { ok: false, reason: 'too_long', folders: [...folders] };
  const duplicate = folders.some(
    f => sameFolderNamespace(f, input) && f.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (duplicate) return { ok: false, reason: 'duplicate_name', folders: [...folders] };
  const iconCheck = validateFolderIcon(input.icon);
  if (!iconCheck.ok) return { ok: false, reason: iconCheck.reason, folders: [...folders] };

  const tone: UxLabFolderTone = input.colorTone && isValidFolderTone(input.colorTone) ? input.colorTone : 'pine';
  const folder: UxLabFolder = {
    id: `fld-${input.scope}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    scope: input.scope,
    teamId: input.scope === 'team' ? input.teamId : undefined,
    name: trimmed,
    colorTone: tone,
    icon: iconCheck.icon,
    parentId: input.parentId ?? null,
    eventIds: [],
    createdAt: new Date().toISOString(),
  };
  return { ok: true, folders: [...folders, folder], folder };
}

export function updateFolder(
  folders: readonly UxLabFolder[],
  folderId: string,
  patch: { name?: string; colorTone?: UxLabFolderTone; icon?: UxLabFolderIcon },
): FolderMutationResult {
  const target = folders.find(f => f.id === folderId);
  if (!target) return { ok: false, reason: 'not_found', folders: [...folders] };
  const nextName = patch.name !== undefined ? patch.name.trim() : target.name;
  if (!nextName) return { ok: false, reason: 'empty_name', folders: [...folders] };
  if (nextName.length > 40) return { ok: false, reason: 'too_long', folders: [...folders] };
  const duplicate = folders.some(
    f => f.id !== folderId && sameFolderNamespace(f, target) && f.name.trim().toLowerCase() === nextName.toLowerCase(),
  );
  if (duplicate) return { ok: false, reason: 'duplicate_name', folders: [...folders] };
  const iconCheck = validateFolderIcon(patch.icon !== undefined ? patch.icon : target.icon);
  if (!iconCheck.ok) return { ok: false, reason: iconCheck.reason, folders: [...folders] };

  const colorTone: UxLabFolderTone =
    patch.colorTone && isValidFolderTone(patch.colorTone) ? patch.colorTone : target.colorTone;
  const updated: UxLabFolder = { ...target, name: nextName, colorTone, icon: iconCheck.icon };
  return { ok: true, folder: updated, folders: folders.map(f => (f.id === folderId ? updated : f)) };
}

export function renameFolder(
  folders: readonly UxLabFolder[],
  folderId: string,
  nextName: string,
): FolderMutationResult {
  return updateFolder(folders, folderId, { name: nextName });
}

export function deleteFolder(folders: readonly UxLabFolder[], folderId: string): UxLabFolder[] {
  const target = folders.find(f => f.id === folderId);
  if (!target) return [...folders];
  const fallbackParent = target.parentId ?? null;
  return folders
    .filter(f => f.id !== folderId)
    .map(f => (f.parentId === folderId ? { ...f, parentId: fallbackParent } : f));
}

export function assignEventsToFolder(
  folders: readonly UxLabFolder[],
  folderId: string,
  eventIds: readonly string[],
  options: { exclusiveInScope?: boolean } = { exclusiveInScope: true },
): UxLabFolder[] {
  const target = folders.find(f => f.id === folderId);
  if (!target || eventIds.length === 0) return [...folders];
  const moving = new Set(eventIds);
  const exclusive = options.exclusiveInScope !== false;
  return folders.map(folder => {
    if (folder.id === folderId) {
      return { ...folder, eventIds: [...new Set([...folder.eventIds, ...eventIds])] };
    }
    if (exclusive && sameFolderNamespace(folder, target)) {
      return { ...folder, eventIds: folder.eventIds.filter(id => !moving.has(id)) };
    }
    return folder;
  });
}

export function removeEventsFromFolder(
  folders: readonly UxLabFolder[],
  folderId: string,
  eventIds: readonly string[],
): UxLabFolder[] {
  if (eventIds.length === 0) return [...folders];
  const removing = new Set(eventIds);
  return folders.map(folder =>
    folder.id === folderId ? { ...folder, eventIds: folder.eventIds.filter(id => !removing.has(id)) } : folder,
  );
}

export function selectPersonalHomeRecentEvents(
  events: readonly UxLabEvent[],
  limit = PERSONAL_HOME_RECENT_LIMIT,
): { visible: UxLabEvent[]; totalCount: number; hasMore: boolean; hiddenCount: number } {
  const safeLimit = Math.max(1, Math.floor(limit));
  const sorted = [...events].sort((a, b) => b.joinedOrder - a.joinedOrder);
  const visible = sorted.slice(0, safeLimit);
  return {
    visible,
    totalCount: sorted.length,
    hasMore: sorted.length > safeLimit,
    hiddenCount: Math.max(0, sorted.length - safeLimit),
  };
}

export function groupTeamsByRole(
  teams: readonly UxLabTeam[],
): Record<UxLabTeamRole, UxLabTeam[]> & { all: UxLabTeam[] } {
  const grouped: Record<UxLabTeamRole, UxLabTeam[]> & { all: UxLabTeam[] } = {
    all: [...teams],
    owner: [],
    manager: [],
    member: [],
    guest: [],
  };
  for (const team of teams) grouped[team.role].push(team);
  return grouped;
}

export function validateTeamGallery(items: readonly UxLabTeamGalleryItem[]): {
  valid: boolean;
  count: number;
  remaining: number;
  error?: 'max_exceeded';
} {
  const count = items.length;
  if (count > TEAM_GALLERY_MAX_ITEMS) return { valid: false, count, remaining: 0, error: 'max_exceeded' };
  return { valid: true, count, remaining: TEAM_GALLERY_MAX_ITEMS - count };
}

export function addTeamGalleryItem(
  items: readonly UxLabTeamGalleryItem[],
  item: UxLabTeamGalleryItem,
): { ok: true; items: UxLabTeamGalleryItem[] } | { ok: false; reason: 'max_exceeded'; items: UxLabTeamGalleryItem[] } {
  if (items.length >= TEAM_GALLERY_MAX_ITEMS) return { ok: false, reason: 'max_exceeded', items: [...items] };
  return { ok: true, items: [...items, item] };
}

export function removeTeamGalleryItem(items: readonly UxLabTeamGalleryItem[], itemId: string): UxLabTeamGalleryItem[] {
  return items.filter(item => item.id !== itemId);
}

export function reorderTeamGalleryItem(
  items: readonly UxLabTeamGalleryItem[],
  fromIndex: number,
  toIndex: number,
): UxLabTeamGalleryItem[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}
