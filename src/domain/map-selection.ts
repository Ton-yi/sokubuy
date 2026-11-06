import type { BoothCell, Rect } from './types.ts';

type BoothSelection = {
  readonly ids: readonly string[];
  readonly anchor?: string;
};

function normalizedPrefix(prefix: string): string {
  return prefix.normalize('NFKC').replace(/\s/gu, '');
}

export function selectMapBooth(cells: readonly BoothCell[], selection: BoothSelection, id: string, mode: 'toggle' | 'range'): BoothSelection {
  const target = cells.find(cell => cell.id === id);
  if (!target) return selection;
  if (mode === 'toggle') {
    if (!selection.ids.includes(id)) return { ids: [...selection.ids, id], anchor: id };
    const ids = selection.ids.filter(selected => selected !== id);
    return { ids, anchor: selection.anchor === id ? ids.at(-1) : selection.anchor };
  }

  const anchor = cells.find(cell => cell.id === selection.anchor);
  const prefix = normalizedPrefix(target.prefix);
  if (!anchor || normalizedPrefix(anchor.prefix) !== prefix) return { ids: [id], anchor: id };

  const first = Math.min(anchor.number, target.number);
  const last = Math.max(anchor.number, target.number);
  return {
    ids: cells.filter(cell => cell.number >= first && cell.number <= last && normalizedPrefix(cell.prefix) === prefix).map(cell => cell.id),
    anchor: anchor.id,
  };
}

export function selectMapBoothsInRect(cells: readonly BoothCell[], rect: Rect): readonly string[] {
  const tolerance = 1e-9;
  return cells.filter(({ geometry }) =>
    geometry.x >= rect.x - tolerance && geometry.y >= rect.y - tolerance &&
    geometry.x + geometry.width <= rect.x + rect.width + tolerance &&
    geometry.y + geometry.height <= rect.y + rect.height + tolerance).map(cell => cell.id);
}
