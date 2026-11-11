export type FieldChromeScroll = { top: number; distance: number };

/** Follow the content position and ignore elastic overscroll at either edge. */
export function moveFieldChromeScroll(scroll: FieldChromeScroll, scrollTop: number, maxTop: number): boolean | undefined {
  const top = Math.max(0, Math.min(scrollTop, maxTop));
  const delta = top - scroll.top;
  scroll.top = top;
  if (top <= 1) {
    scroll.distance = 0;
    return false;
  }
  if (!delta) return;
  scroll.distance = Math.sign(scroll.distance) === Math.sign(delta) ? scroll.distance + delta : delta;
  if (scroll.distance >= 24) return true;
  if (scroll.distance <= -14) return false;
}
