import Dexie, { type Table } from 'dexie';
import { parseMapTemplateFile, serializeMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { TemplateImage } from './map-template-package.ts';
import { operationId } from './id.ts';

type DraftDetails = {
  location?: { venueId: string; venueName: string; hallId: string; hallName: string };
  image?: TemplateImage;
};
type StoredDraft = DraftDetails & { scope: string; id: string; revision: number; content: string; publicationId?: string };
export type MapDraft = Omit<StoredDraft, 'content' | 'publicationId'> & { file: MapTemplateFile };

const db = new Dexie('stallrun-map-drafts');
db.version(1).stores({ drafts: '[scope+id],scope' });
const drafts = db.table('drafts') as Table<StoredDraft, [string, string]>;

export async function readMapDrafts(scope: string): Promise<MapDraft[]> {
  const rows = await drafts.where('scope').equals(scope).toArray();
  return rows.map(({ content, ...row }) => ({ ...row, file: parseMapTemplateFile(content) }));
}

export async function saveMapDraft(scope: string, id: string, revision: number, file: MapTemplateFile, details: DraftDetails = {}): Promise<MapDraft> {
  const content = serializeMapTemplateFile(file);
  const next = { scope, id, revision: revision + 1, ...details };
  await db.transaction('rw', drafts, async () => {
    const previous = await drafts.get([scope, id]);
    if ((previous?.revision ?? 0) !== revision) throw new Error('这份草稿已在另一页面更新。请先导出当前修改，再重新打开草稿。');
    await drafts.put({ ...next, content });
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
