import type { BoothProductEdit } from './field-booth-purchase.ts';
import type { FieldBoothTodo } from './field-booth-todos.ts';
import type { FieldTaskState } from './field-operations.ts';

export type ProductEditEntry = {
  operationId: string; scope: string; groupId: string; anchorTaskId: string;
  versions: Record<string,string>; key: string; field: 'price' | 'quantity'; value: number | null;
  expectedRevision: string | null; created: number; rejected?: string;
};

/** Applying one field may never replace the other field's independently versioned value. */
export function withBoothProductEdit(previous: BoothProductEdit | undefined, entry: ProductEditEntry): BoothProductEdit {
  const edit = previous ?? { key: entry.key };
  return entry.field === 'price'
    ? { ...edit, actualUnitPriceMinor: entry.value, priceRevision: entry.operationId }
    : { ...edit, quantity: entry.value!, quantityRevision: entry.operationId };
}

/** Put dependent edits after their predecessor, even after two tabs write within one millisecond. */
export function orderedProductEdits(entries: readonly ProductEditEntry[]) {
  const sorted = [...entries].sort((a,b) => a.created - b.created || a.operationId.localeCompare(b.operationId));
  const byId = new Map(sorted.map(entry => [entry.operationId, entry]));
  const ordered: ProductEditEntry[] = [];
  function append(entry: ProductEditEntry) {
    if (!byId.delete(entry.operationId)) return;
    const parent = entry.expectedRevision && byId.get(entry.expectedRevision);
    if (parent) append(parent);
    ordered.push(entry);
  }
  sorted.forEach(append);
  return ordered;
}

/** A rejected revision blocks its descendants, while other product fields can still sync. */
export function blockedProductEdits(entries: readonly ProductEditEntry[]) {
  const blocked = new Set<string>();
  for (const entry of orderedProductEdits(entries)) {
    if (entry.rejected || (entry.expectedRevision && blocked.has(entry.expectedRevision))) blocked.add(entry.operationId);
  }
  return blocked;
}

export function projectedBoothProductEdits(group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>, entries: readonly ProductEditEntry[]) {
  const values = new Map<string,BoothProductEdit>();
  for (const row of group.rows) {
    const edit = states.get(row.taskId)?.boothProductEdit;
    if (edit) values.set(edit.key, edit);
  }
  for (const entry of orderedProductEdits(entries.filter(entry => entry.groupId === group.id && !entry.rejected))) {
    // Completing, moving or changing the roster invalidates any local projection of its old task versions.
    if (Object.keys(entry.versions).length !== group.rows.length ||
      group.rows.some(row => entry.versions[row.taskId] !== states.get(row.taskId)?.version)) continue;
    const before = values.get(entry.key);
    const revision = entry.field === 'price' ? before?.priceRevision : before?.quantityRevision;
    if ((revision ?? null) === entry.expectedRevision) values.set(entry.key, withBoothProductEdit(before, entry));
  }
  return values;
}
