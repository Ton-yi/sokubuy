// Team activity directory view preference (cards / dense list / master-detail split),
// remembered per browser and mirrored to `?view=` without touching the `#team/...` hash route.

export const DIRECTORY_VIEWS = ['cards', 'list', 'split'] as const;
export type DirectoryView = typeof DIRECTORY_VIEWS[number];

export const DIRECTORY_VIEW_STORAGE_KEY = 'sokubuy.directory-view.v1';
export const DIRECTORY_VIEW_QUERY_KEY = 'view';
export const DEFAULT_DIRECTORY_VIEW: DirectoryView = 'cards';
/** Below 640px the split view is not offered; a stored `split` preference degrades to the dense list. */
export const DIRECTORY_NARROW_MEDIA_QUERY = '(max-width: 639.98px)';
/** From 1024px the split view shows its two columns side by side. */
export const DIRECTORY_SPLIT_MEDIA_QUERY = '(min-width: 1024px)';

export const DIRECTORY_VIEW_LABELS: Record<DirectoryView, string> = {
  cards: '概览卡片',
  list: '精简列表',
  split: '详情分栏',
};

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

export function isDirectoryView(value: unknown): value is DirectoryView {
  return typeof value === 'string' && (DIRECTORY_VIEWS as readonly string[]).includes(value);
}

export function readStoredDirectoryView(storage: ReadableStorage | null | undefined): DirectoryView | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(DIRECTORY_VIEW_STORAGE_KEY);
    return isDirectoryView(raw) ? raw : null;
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

export function readDirectoryViewFromSearch(search: string): DirectoryView | null {
  const value = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get(DIRECTORY_VIEW_QUERY_KEY);
  return isDirectoryView(value) ? value : null;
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

export function availableDirectoryViews({ narrow }: { narrow: boolean }): readonly DirectoryView[] {
  return narrow ? DIRECTORY_VIEWS.filter(view => view !== 'split') : DIRECTORY_VIEWS;
}

/** The view actually rendered: narrow screens show the dense list instead of the split view. */
export function effectiveDirectoryView(view: DirectoryView, { narrow }: { narrow: boolean }): DirectoryView {
  return narrow && view === 'split' ? 'list' : view;
}

// ---------- Dense list sorting ----------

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

/** Direction used when a column is first selected (busiest activities first for record counts). */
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
  // Missing values always sink to the end regardless of direction.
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
