import Dexie, { type Table } from 'dexie';
import { parseMapTemplateFile, serializeMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';

type StoredDraft = { scope: string; id: string; revision: number; content: string };
export type MapDraft = Omit<StoredDraft, 'content'> & { file: MapTemplateFile };

const db = new Dexie('stallrun-map-drafts');
db.version(1).stores({ drafts: '[scope+id],scope' });
const drafts = db.table('drafts') as Table<StoredDraft, [string, string]>;

export async function readMapDrafts(scope: string): Promise<MapDraft[]> {
  const rows = await drafts.where('scope').equals(scope).toArray();
  return rows.map(({ content, ...row }) => ({ ...row, file: parseMapTemplateFile(content) }));
}

export async function saveMapDraft(scope: string, id: string, revision: number, file: MapTemplateFile): Promise<MapDraft> {
  const content = serializeMapTemplateFile(file);
  const next = { scope, id, revision: revision + 1 };
  await db.transaction('rw', drafts, async () => {
    const previous = await drafts.get([scope, id]);
    if ((previous?.revision ?? 0) !== revision) throw new Error('这份草稿已在另一页面更新。请先导出当前修改，再重新打开草稿。');
    await drafts.put({ ...next, content });
  });
  return { ...next, file };
}
