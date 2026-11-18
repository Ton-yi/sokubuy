/** Finger travel beyond the scrollable range, with iOS native overshoot clamped out. */
export function fieldListPullDistance(startTop: number, scrollTop: number, maxScroll: number, fingerTravel: number) {
  const max = Math.max(0, maxScroll);
  const projected = Math.min(max, Math.max(0, startTop)) - fingerTravel;
  if (scrollTop <= 1 && projected < 0) return -projected;
  if (scrollTop >= max - 1 && projected > max) return max - projected;
  return 0;
}

export function fieldListPullOffset(distance: number) {
  return Math.sign(distance) * 32 * (1 - Math.exp(-Math.abs(distance) / 88));
}

const composerPullThreshold = 120;

export function fieldListPullFocusesComposer(distance: number, maxScroll: number, horizontalTravel: number) {
  if (Math.abs(distance) < Math.abs(horizontalTravel) * 1.4) return false;
  return distance <= -composerPullThreshold || (maxScroll <= 1 && distance >= composerPullThreshold);
}
