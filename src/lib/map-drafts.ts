import Dexie, { type Table } from 'dexie';
import { parseMapTemplateFile, serializeMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { TemplateImage } from './map-template-package.ts';
import { operationId } from './id.ts';

type DraftDetails = {
  location?: { venueId: string; venueName: string; hallId: string; hallName: string };
  image?: TemplateImage;
};
type StoredVersion = DraftDetails & { scope: string; id: string; revision: number; content: string; savedAt?: string };
type StoredDraft = StoredVersion & { publicationId?: string };
export type MapDraft = Omit<StoredVersion, 'content' | 'savedAt'> & { file: MapTemplateFile };
export type MapDraftVersion = MapDraft & { savedAt?: string };

const db = new Dexie('stallrun-map-drafts');
db.version(1).stores({ drafts: '[scope+id],scope' });
db.version(2).stores({ versions: '[scope+id+revision],[scope+id]' });
const drafts = db.table('drafts') as Table<StoredDraft, [string, string]>;
const versions = db.table('versions') as Table<StoredVersion, [string, string, number]>;

function toMapDraft({ scope, id, revision, content, location, image }: StoredVersion): MapDraft {
  return { scope, id, revision, file: parseMapTemplateFile(content), location, image };
}

export async function readMapDrafts(scope: string): Promise<MapDraft[]> {
  const rows = await drafts.where('scope').equals(scope).toArray();
  return rows.map(toMapDraft);
}

export function removeLocalMapDraft(scope: string, id: string, expectedRevision?: number): Promise<void> {
  return db.transaction('rw', drafts, async () => {
    const draft = await drafts.get([scope, id]);
    if (!draft) return;
    if (expectedRevision !== undefined && draft.revision !== expectedRevision) throw new Error('本机模板已在另一页面更新，请重新读取。');
    await drafts.delete([scope, id]);
  });
}

export async function readMapDraftLastSavedAt(scope: string, id: string): Promise<string | undefined> {
  return (await drafts.get([scope, id]))?.savedAt;
}

export async function readMapDraftVersions(scope: string, id: string): Promise<MapDraftVersion[]> {
  const [current, earlier] = await db.transaction('r', drafts, versions, () => Promise.all([
    drafts.get([scope, id]),
    versions.where('[scope+id]').equals([scope, id]).reverse().toArray(),
  ]));
  return (current ? [current, ...earlier] : earlier).map(row => ({ ...toMapDraft(row), savedAt: row.savedAt }));
}

export async function saveMapDraft(scope: string, id: string, revision: number, file: MapTemplateFile, details: DraftDetails = {}): Promise<MapDraft> {
  const content = serializeMapTemplateFile(file);
  const next = { scope, id, revision: revision + 1, ...details };
  await db.transaction('rw', drafts, versions, async () => {
    const previous = await drafts.get([scope, id]);
    if ((previous?.revision ?? 0) !== revision) throw new Error('这份草稿已在另一页面更新。请先导出当前修改，再重新打开草稿。');
    if (previous) {
      const { publicationId: _publicationId, ...snapshot } = previous;
      await versions.add(snapshot);
    }
    await drafts.put({ ...next, content, savedAt: new Date().toISOString() });
  });
  return { ...next, file };
}

export function reserveMapPublication(scope: string, id: string, revision: number): Promise<string> {
  return db.transaction('rw', drafts, async () => {
    const draft = await drafts.get([scope, id]);
    if (!draft || draft.revision !== revision) throw new Error('草稿已在另一页面更新，请重新打开后再发布。');
    if (draft.publicationId) return draft.publicationId;
    const publicationId = operationId();
    await drafts.put({ ...draft, publicationId });
    return publicationId;
  });
}
