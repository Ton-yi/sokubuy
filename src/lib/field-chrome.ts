type Axis = 'vertical' | 'horizontal';

export type FieldChromeSwipe = { x: number; y: number; lastY: number; distance: number; axis?: Axis };

export function startFieldChromeSwipe(x: number, y: number): FieldChromeSwipe {
  return { x, y, lastY: y, distance: 0 };
}

/** Use the actual finger movement. A scroll position moves in the opposite direction. */
export function moveFieldChromeSwipe(swipe: FieldChromeSwipe, x: number, y: number): boolean | undefined {
  if (!swipe.axis) {
    const dx = Math.abs(x - swipe.x);
    const dy = Math.abs(y - swipe.y);
    if (dy > 8 && dy > dx * 1.3) swipe.axis = 'vertical';
    else if (dx > 8 && dx > dy * 1.3) swipe.axis = 'horizontal';
  }
  if (swipe.axis !== 'vertical') return;
  const delta = y - swipe.lastY;
  swipe.lastY = y;
  if (!delta) return;
  swipe.distance = Math.sign(swipe.distance) === Math.sign(delta) ? swipe.distance + delta : delta;
  if (swipe.distance >= 24) return true;
  if (swipe.distance <= -14) return false;
}
