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

// CSS pixels per millisecond. A tight turn should take effect immediately,
// while high-frequency, uneven pointer samples benefit from a little smoothing.
export function fieldListDragVelocity(previous: number, travel: number, elapsed: number) {
  if (elapsed <= 0) return previous;
  const speed = travel / elapsed;
  if (Math.sign(speed) !== Math.sign(previous) || elapsed > 80) previous = 0;
  return previous + (speed - previous) * (1 - Math.exp(-elapsed / 32));
}

export function fieldListReleaseVelocity(speed: number, idle: number) {
  const recent = speed * Math.max(0, 1 - Math.max(0, idle - 18) / 58);
  return Math.abs(recent) < .18 ? 0 : Math.max(-2.5, Math.min(2.5, recent));
}

// Cubic ease-out starts at exactly the measured release speed. Limit a flick
// to less than one screen so small scroll areas remain easy to control.
export function fieldListGlide(speed: number, height: number, elapsed: number) {
  const distance = Math.min(Math.abs(speed) * 158, height * .82);
  const duration = speed ? 3 * distance / Math.abs(speed) : 0;
  const progress = duration ? Math.min(1, Math.max(0, elapsed / duration)) : 1;
  const remaining = 1 - progress;
  return { travel: Math.sign(speed) * distance * (1 - remaining ** 3), speed: speed * remaining ** 2, done: progress === 1 };
}

export function fieldListRebound(offset: number, speed: number, elapsed: number) {
  // Apply the local slope of the rubber band to finger velocity, then return
  // with a critically damped spring. Never cross the resting edge.
  const velocity = speed * (32 - Math.abs(offset)) / 88;
  const direction = Math.sign(offset || speed);
  const stretched = (Math.abs(offset) + (direction * velocity + Math.abs(offset) / 45) * elapsed) * Math.exp(-elapsed / 45);
  return direction * Math.max(0, Math.min(32, stretched));
}

const composerPullThreshold = 120;

export function fieldListPullFocusesComposer(distance: number, maxScroll: number, horizontalTravel: number) {
  if (Math.abs(distance) < Math.abs(horizontalTravel) * 1.4) return false;
  return distance <= -composerPullThreshold || (maxScroll <= 1 && distance >= composerPullThreshold);
}
