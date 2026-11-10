export const mapPanelDockSlots = ['left-full', 'left-top', 'left-bottom', 'right-full', 'right-top', 'right-bottom'] as const;
export type MapPanelDockSlot = typeof mapPanelDockSlots[number];
export type MapDockablePanel = { readonly id: string; readonly defaultSlot: MapPanelDockSlot };
export type MapPanelPositions = Readonly<Record<string, MapPanelDockSlot>>;

/** Same-slot panels share tabs; only incompatible full/half slots need moving. */
export function placeMapPanel(positions: MapPanelPositions, panels: readonly MapDockablePanel[], id: string,
  slot: MapPanelDockSlot): Record<string, MapPanelDockSlot> {
  const next = { ...positions };
  if (!panels.some(panel => panel.id === id)) return next;
  const side = slot.split('-')[0];
  for (const panel of panels) {
    if (panel.id === id) continue;
    const previous = positions[panel.id] ?? panel.defaultSlot;
    if (!previous.startsWith(`${side}-`)) continue;
    if (slot.endsWith('-full')) next[panel.id] = slot;
    else if (previous.endsWith('-full')) next[panel.id] = `${side}-${slot.endsWith('-top') ? 'bottom' : 'top'}` as MapPanelDockSlot;
  }
  next[id] = slot;
  return next;
}

/** Hit testing uses the same six logical slots regardless of the dragged panel. */
export function mapPanelDropTarget(x: number, y: number,
  bounds: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }): MapPanelDockSlot | undefined {
  if (![x, y, bounds.left, bounds.top, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) return;
  const localX = x - bounds.left, localY = y - bounds.top;
  if (localX < 0 || localY < 0 || localX > bounds.width || localY > bounds.height) return;
  const edgeWidth = Math.min(420, bounds.width * .38);
  if (localX > edgeWidth && localX < bounds.width - edgeWidth) return;
  const side = localX < bounds.width / 2 ? 'left' : 'right';
  const fraction = (localY - 76) / Math.max(bounds.height - 152, 1);
  if (fraction < .38) return `${side}-top`;
  if (fraction > .62) return `${side}-bottom`;
  return `${side}-full`;
}
