// Activity directory view preference (16:9 banner grid / 9:16 portrait list),
// remembered per browser and mirrored to `?view=` without touching the hash route.
// Legacy `cards` and `split` values map smoothly to `grid`.

export const DIRECTORY_VIEWS = ['grid', 'list'] as const;
export type DirectoryView = typeof DIRECTORY_VIEWS[number];

export const DIRECTORY_VIEW_STORAGE_KEY = 'sokubuy.directory-view.v1';
export const DIRECTORY_TIMELINE_STORAGE_KEY = 'sokubuy.directory-timeline.v1';
export const DIRECTORY_VIEW_QUERY_KEY = 'view';
export const DEFAULT_DIRECTORY_VIEW: DirectoryView = 'grid';
/** Legacy media query export retained for narrow-screen layout consumers. */
export const DIRECTORY_NARROW_MEDIA_QUERY = '(max-width: 639.98px)';

export const DIRECTORY_VIEW_LABELS: Record<DirectoryView, string> = {
  grid: '网格视图（16:9 横幅）',
  list: '列表视图（9:16 竖图）',
};

export const DIRECTORY_VIEW_SHORT_LABELS: Record<DirectoryView, string> = {
  grid: '16:9 网格',
  list: '9:16 列表',
};

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

export function isDirectoryView(value: unknown): value is DirectoryView {
  return value === 'grid' || value === 'list';
}

/**
 * Normalizes current and legacy view tokens:
 * - `'grid'`, legacy `'cards'`, legacy `'split'` -> `'grid'`
 * - `'list'` -> `'list'`
 * - anything else -> `null`
 */
export function normalizeDirectoryView(value: unknown): DirectoryView | null {
  if (typeof value !== 'string') return null;
  if (value === 'grid' || value === 'cards' || value === 'split') return 'grid';
  if (value === 'list') return 'list';
  return null;
}

export function readStoredDirectoryView(storage: ReadableStorage | null | undefined): DirectoryView | null {
  if (!storage) return null;
  try {
    return normalizeDirectoryView(storage.getItem(DIRECTORY_VIEW_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeStoredDirectoryView(storage: WritableStorage | null | undefined, view: DirectoryView): boolean {
  if (!storage || !isDirectoryView(view)) return false;
  try {
    storage.setItem(DIRECTORY_VIEW_STORAGE_KEY, view);
    return true;
  } catch {
    return false;
  }
}

export function readStoredDirectoryTimeline(storage: ReadableStorage | null | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(DIRECTORY_TIMELINE_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeStoredDirectoryTimeline(storage: WritableStorage | null | undefined, enabled: boolean): boolean {
  if (!storage) return false;
  try {
    storage.setItem(DIRECTORY_TIMELINE_STORAGE_KEY, enabled ? 'on' : 'off');
    return true;
  } catch {
    return false;
  }
}

export function readDirectoryViewFromSearch(search: string): DirectoryView | null {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get(DIRECTORY_VIEW_QUERY_KEY);
  return normalizeDirectoryView(value);
}

/**
 * Returns `pathname + search + hash` for `href` with `?view=` set to `view`.
 * Other query parameters and the hash route (e.g. `#team/<id>`) are preserved verbatim.
 */
export function directoryViewHref(href: string, view: DirectoryView): string {
  const url = new URL(href, 'https://sokubuy.invalid/');
  url.searchParams.set(DIRECTORY_VIEW_QUERY_KEY, view);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** URL wins over the remembered preference so shared links open the intended view. */
export function resolveInitialDirectoryView({ search, storage }: {
  search: string;
  storage: ReadableStorage | null | undefined;
}): DirectoryView {
  return readDirectoryViewFromSearch(search) ?? readStoredDirectoryView(storage) ?? DEFAULT_DIRECTORY_VIEW;
}

export function availableDirectoryViews(_options?: { narrow?: boolean }): readonly DirectoryView[] {
  return DIRECTORY_VIEWS;
}

/** Smoothly maps current or legacy view names to the active production view (`grid` or `list`). */
export function effectiveDirectoryView(view: string | DirectoryView, _options?: { narrow?: boolean }): DirectoryView {
  return normalizeDirectoryView(view) ?? DEFAULT_DIRECTORY_VIEW;
}

// ---------- Directory sorting helpers ----------

export const DIRECTORY_SORT_KEYS = ['status', 'date', 'name', 'records'] as const;
export type DirectorySortKey = typeof DIRECTORY_SORT_KEYS[number];
export type DirectorySortDirection = 'asc' | 'desc';
export interface DirectorySort {
  key: DirectorySortKey;
  direction: DirectorySortDirection;
}

export const DEFAULT_DIRECTORY_SORT: DirectorySort = { key: 'status', direction: 'asc' };

export const DIRECTORY_SORT_LABELS: Record<DirectorySortKey, string> = {
  status: '状态',
  date: '举办日期',
  name: '活动名称',
  records: '记录数',
};

const INITIAL_DIRECTION: Record<DirectorySortKey, DirectorySortDirection> = {
  status: 'asc',
  date: 'asc',
  name: 'asc',
  records: 'desc',
};

export function isDirectorySortKey(value: unknown): value is DirectorySortKey {
  return typeof value === 'string' && (DIRECTORY_SORT_KEYS as readonly string[]).includes(value);
}

export function toggleDirectorySort(current: DirectorySort, key: DirectorySortKey): DirectorySort {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: INITIAL_DIRECTION[key] };
}

export interface DirectorySortableEntry {
  id: string;
  name: string;
  status: string;
  startsAt: string | null;
  days?: readonly string[];
  recordCounts?: { tasks: number; purchases: number; settlements: number } | undefined;
}

const STATUS_ORDER: Record<string, number> = { active: 0, prepared: 1, draft: 2, settling: 3, closed: 4, archived: 5 };

function statusRank(status: string): number {
  return STATUS_ORDER[status] ?? 6;
}

/** First scheduled day (JST date) or the legacy start timestamp, as epoch ms; `null` when undated. */
export function directoryEntryDate(entry: Pick<DirectorySortableEntry, 'startsAt' | 'days'>): number | null {
  const firstDay = entry.days?.[0];
  if (firstDay) {
    const parsed = Date.parse(`${firstDay}T00:00:00+09:00`);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (entry.startsAt) {
    const parsed = Date.parse(entry.startsAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Total of tasks, purchases and settlements; `null` when the counts were not loaded. */
export function directoryEntryRecordTotal(entry: Pick<DirectorySortableEntry, 'recordCounts'>): number | null {
  const counts = entry.recordCounts;
  if (!counts) return null;
  return counts.tasks + counts.purchases + counts.settlements;
}

const nameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function compareNullableNumber(a: number | null, b: number | null, direction: DirectorySortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === 'asc' ? a - b : b - a;
}

export function sortDirectoryEntries<T extends DirectorySortableEntry>(entries: readonly T[], sort: DirectorySort): T[] {
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    let primary = 0;
    switch (sort.key) {
      case 'status':
        primary = sign * (statusRank(a.status) - statusRank(b.status));
        break;
      case 'date':
        primary = compareNullableNumber(directoryEntryDate(a), directoryEntryDate(b), sort.direction);
        break;
      case 'name':
        primary = sign * nameCollator.compare(a.name, b.name);
        break;
      case 'records':
        primary = compareNullableNumber(directoryEntryRecordTotal(a), directoryEntryRecordTotal(b), sort.direction);
        break;
    }
    return primary
      || compareNullableNumber(directoryEntryDate(a), directoryEntryDate(b), 'asc')
      || nameCollator.compare(a.name, b.name)
      || a.id.localeCompare(b.id);
  });
}
