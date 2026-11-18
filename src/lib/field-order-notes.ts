import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';

export type FieldOrderNote = { id: string; label: string; text: string; images: FieldDemandImage[] };

export function fieldOrderNotes(rows: readonly CloudDemandTask[]): FieldOrderNote[] {
  const groups = new Map<string, { label: string; lines: Set<string>; pictures: Map<string, FieldDemandImage> }>();
  function add(id: string, label: string, text?: string | null, images: readonly FieldDemandImage[] = []) {
    const line = text?.trim();
    if (!line && !images.length) return;
    const group = groups.get(id) ?? { label, lines: new Set<string>(), pictures: new Map<string, FieldDemandImage>() };
    if (line) group.lines.add(line);
    for (const image of images) {
      const key = image.path || image.url;
      if (key && !group.pictures.has(key)) group.pictures.set(key, image);
    }
    groups.set(id, group);
  }
  for (const row of rows) {
    const id = row.orderNoteCustomerId || JSON.stringify([row.sourceSystem, row.customerRef]);
    // In older snapshots the images alongside boothTaskNote.text are the catalog.
    add('shared', '摊位', row.boothTaskNote?.text);
    const imported = row.importedOrderNote;
    if (imported) add(imported.customerId, imported.customerName, imported.text, imported.images);
    else add(id, row.customerName, row.boothCustomerNote);
    add(id, row.customerName, row.note, row.orderNoteImages);
  }
  return Array.from(groups, ([id, group]) => ({ id, label: group.label, text: [...group.lines].join('\n'), images: [...group.pictures.values()] }));
}
