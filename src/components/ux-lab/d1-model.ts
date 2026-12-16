import { createContext, useContext } from 'react';
import { collectFolderSubtreeIds } from '../../lib/ux-lab-domain.ts';
import type {
  D1FilterState,
  UxLabEvent,
  UxLabFolder,
  UxLabFolderScope,
  UxLabPersonalNote,
  UxLabPersonalNoteImage,
  UxLabTeam,
} from '../../lib/ux-lab-types.ts';

export type D1ViewMode = 'grid' | 'list';
export type D1Perspective = 'team' | 'personal';
export type D1FolderSelection = string | null | '__unfiled__';

export interface D1FolderNode {
  folder: UxLabFolder;
  depth: number;
  /** Unique in-scope events inside this folder and all of its descendants. */
  count: number;
}

export type D1FolderRequest =
  | { mode: 'create'; parentId?: string | null; assignEventIds?: string[] }
  | { mode: 'edit' | 'delete'; folder: UxLabFolder };

export type D1NoteMode = 'preview' | 'edit';

export interface D1NoteDraft {
  markdown: string;
  images: UxLabPersonalNoteImage[];
}

export interface D1ContextValue {
  perspective: D1Perspective;
  scope: UxLabFolderScope;
  teamId: string | null;
  /** Events visible in the current perspective (one team, or every joined event). */
  events: UxLabEvent[];
  /** Folders of the current namespace only (team shared or personal private). */
  folders: UxLabFolder[];
  tree: D1FolderNode[];
  teamsById: ReadonlyMap<string, UxLabTeam>;
  viewMode: D1ViewMode;
  setViewMode: (mode: D1ViewMode) => void;
  assign: (folderId: string, eventIds: readonly string[]) => void;
  unassign: (folderId: string, eventIds: readonly string[]) => void;
  requestFolder: (request: D1FolderRequest) => void;
  /** Private per-event notes; omitted where notes are not offered (e.g. D2 team detail). */
  notesByEventId?: Readonly<Record<string, UxLabPersonalNote>>;
  /** Opens the personal note sheet; cards hide the note control when this is absent. */
  openNote?: (eventId: string, initialMode?: D1NoteMode) => void;
}

export const D1Context = createContext<D1ContextValue | null>(null);

export function useD1(): D1ContextValue {
  const value = useContext(D1Context);
  if (!value) throw new Error('D1Context provider is missing');
  return value;
}

export const EMPTY_D1_FILTER: D1FilterState = {
  year: null,
  month: null,
  statuses: [],
  query: '',
  folderId: null,
};

export function countActiveFilters(filter: D1FilterState): number {
  let count = filter.statuses.length;
  if (filter.year !== null) count += 1;
  if (filter.month !== null) count += 1;
  if (filter.query.trim()) count += 1;
  return count;
}

const MAX_TREE_DEPTH = 6;

/** Depth-first flattened folder tree; orphaned parents are lifted to the top level. */
export function buildFolderTree(
  folders: readonly UxLabFolder[],
  events: readonly UxLabEvent[],
): D1FolderNode[] {
  const inScope = new Set(events.map(event => event.id));
  const known = new Set(folders.map(folder => folder.id));
  const out: D1FolderNode[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of folders) {
      const parent = folder.parentId && known.has(folder.parentId) ? folder.parentId : null;
      if (parent !== parentId) continue;
      const subtree = collectFolderSubtreeIds(folders, folder.id);
      const unique = new Set<string>();
      for (const candidate of folders) {
        if (!subtree.has(candidate.id)) continue;
        for (const id of candidate.eventIds) if (inScope.has(id)) unique.add(id);
      }
      out.push({ folder, depth, count: unique.size });
      if (depth < MAX_TREE_DEPTH) walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function findEventFolder(folders: readonly UxLabFolder[], eventId: string): UxLabFolder | null {
  return folders.find(folder => folder.eventIds.includes(eventId)) ?? null;
}

export function folderPath(folders: readonly UxLabFolder[], folderId: string | null): UxLabFolder[] {
  const path: UxLabFolder[] = [];
  let cursor = folderId ? folders.find(folder => folder.id === folderId) : undefined;
  let guard = 0;
  while (cursor && guard < 12) {
    path.unshift(cursor);
    const parentId = cursor.parentId;
    cursor = parentId ? folders.find(folder => folder.id === parentId) : undefined;
    guard += 1;
  }
  return path;
}

export function childFolders(folders: readonly UxLabFolder[], parentId: string | null): UxLabFolder[] {
  const known = new Set(folders.map(folder => folder.id));
  return folders.filter(folder => {
    const parent = folder.parentId && known.has(folder.parentId) ? folder.parentId : null;
    return parent === parentId;
  });
}

export function eventsDirectlyIn(events: readonly UxLabEvent[], folder: UxLabFolder | null): UxLabEvent[] {
  if (!folder) return [];
  const ids = new Set(folder.eventIds);
  return events.filter(event => ids.has(event.id));
}

export function folderName(folders: readonly UxLabFolder[], folderId: string): string {
  return folders.find(folder => folder.id === folderId)?.name ?? '';
}
