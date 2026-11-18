import Dexie, { type Table } from 'dexie';
import type { FieldBoothProductGroup } from './field-booth-todos.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldTaskState } from './field-operations.ts';
import type { BoothPurchaseDraft } from './field-booth-purchase.ts';

export type BoothPurchaseInput = {
  outcome: BoothPurchaseDraft['outcome'];
  restoredOperationId?: string;
  amount: string;
  note: string;
  counts: Record<string, string>;
  images: BoothPurchaseDraft['images'];
  versions: Record<string, string>;
};

export function fromBoothSubmission(draft: BoothPurchaseDraft, versions: Record<string, string>, restoredOperationId?: string): BoothPurchaseInput {
  return { outcome: draft.outcome, amount: draft.amountMinor == null ? '' : String(draft.amountMinor), note: draft.note,
    counts: Object.fromEntries(draft.products.map(product => [product.key, String(product.quantity)])),
    images: draft.images, versions, restoredOperationId };
}

export function initialBoothPurchaseInput(rows: readonly CloudDemandTask[], products: readonly FieldBoothProductGroup[],
  states: ReadonlyMap<string, FieldTaskState>, versions: Record<string, string>): BoothPurchaseInput {
  const records = rows.map(row => states.get(row.taskId));
  const receipt = records[0]?.boothPurchase;
  if (receipt && records.every(state => state?.boothPurchase?.id === receipt.id)) {
    return fromBoothSubmission({ ...receipt, images: [] }, versions);
  }

  const counts: Record<string, string> = {};
  let bought = 0;
  let requested = 0;
  let totalAmount: number | null = 0;
  for (const product of products) {
    let productCount = 0;
    let recorded = false;
    const pendingReceipts = new Set<string>();
    for (const row of product.rows) {
      const state = states.get(row.taskId);
      const receipt = state?.boothPurchase;
      const unallocated = receipt && (receipt.memberPendingAllocation ?? (receipt.pendingAllocation && !state?.purchase));
      let line: { quantity: number; amountMinor?: number | null } | undefined = state?.purchase ?? undefined;
      if (receipt && unallocated) {
        // One unresolved product total belongs to the entire receipt, even when every customer row carries it.
        if (pendingReceipts.has(receipt.id)) continue;
        pendingReceipts.add(receipt.id);
        line = receipt.products.find(item => item.key === product.key);
      }
      if (!line) continue;
      productCount += line.quantity;
      totalAmount = totalAmount === null || line.amountMinor == null ? null : totalAmount + line.amountMinor;
      recorded = true;
    }
    counts[product.key] = recorded ? String(productCount) : '';
    bought += productCount;
    requested += product.quantity;
  }
  const recorded = records.length > 0 && records.every(state => state?.boothPurchase || state?.purchase);
  let outcome: BoothPurchaseInput['outcome'] = 'purchased';
  if (recorded) outcome = bought === 0 ? 'unavailable' : bought < requested ? 'partial' : 'purchased';
  else if (records.some(state => state?.provisional === 'partial')) outcome = 'partial';
  else if (records.length && records.every(state => state?.provisional === 'unavailable')) outcome = 'unavailable';
  const amount = recorded && Number.isSafeInteger(totalAmount) ? String(totalAmount) : '';
  const notes = [...new Set(records.map(state => state?.boothPurchase?.note ?? state?.purchase?.note).filter(Boolean))];
  return { outcome, amount, counts, note: notes.join('\n'), versions, images: [] };
}

type StoredDraft = Omit<BoothPurchaseInput, 'images'> & {
  scope: string;
  id: string;
  imageIds: string[];
};
type StoredPhoto = { scope: string; id: string; file: File };

const db = new Dexie('stallrun-booth-purchase-drafts');
db.version(1).stores({ drafts: 'scope', photos: '[scope+id],scope' });
const drafts: Table<StoredDraft, string> = db.table('drafts');
const photos: Table<StoredPhoto, [string, string]> = db.table('photos');

export function readBoothPurchaseDraft(scope: string) {
  return db.transaction('r', drafts, photos, async () => {
    const saved = await drafts.get(scope);
    if (!saved) return;
    const photosInDraft = await photos.bulkGet(saved.imageIds.map(id => [scope, id]));
    const images = photosInDraft.map(photo => {
      if (!photo) throw new Error('购买草稿的附图暂时无法读取。');
      return { id: photo.id, file: photo.file };
    });
    return { id: saved.id, input: { outcome: saved.outcome, amount: saved.amount, note: saved.note,
      counts: saved.counts, versions: saved.versions, restoredOperationId: saved.restoredOperationId, images } };
  });
}

export function writeBoothPurchaseDraft(scope: string, id: string, input: BoothPurchaseInput, previousId?: string) {
  return db.transaction('rw', drafts, photos, async () => {
    const previous = await drafts.get(scope);
    if (previous?.id !== previousId && previous?.id !== id) throw new Error('另一页面修改了这份购买草稿，请重新打开摊位核对。');
    const { images, ...fields } = input;
    const imageIds = images.map(photo => photo.id);
    for (const photo of images) {
      if (!previous?.imageIds.includes(photo.id)) await photos.put({ scope, ...photo });
    }
    for (const oldId of previous?.imageIds ?? []) {
      if (!imageIds.includes(oldId)) await photos.delete([scope, oldId]);
    }
    await drafts.put({ scope, id, ...fields, imageIds });
  });
}

export function clearBoothPurchaseDraft(scope: string, id: string) {
  return db.transaction('rw', drafts, photos, async () => {
    const saved = await drafts.get(scope);
    if (saved?.id !== id) return;
    await photos.bulkDelete(saved.imageIds.map(photoId => [scope, photoId]));
    await drafts.delete(scope);
  });
}
