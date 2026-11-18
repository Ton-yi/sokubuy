// Screen-space heights increase upward. Speeds use CSS pixels per millisecond.
export type MapSheetLevel = 'low' | 'middle' | 'high';
export type MapSheetDestination = MapSheetLevel | 'closed';
export type MapSheetStops = Record<MapSheetLevel, number>;

// A strong launch can skip middle through a brief deceleration. A pause, direction
// change or a long drag cancels its influence. Settling still uses the actual release speed.
export function mapSheetLaunchSpeed(launch: number, age: number, idle: number, release: number) {
  if (idle >= 52 || Math.abs(release) < .28 || Math.sign(launch) !== Math.sign(release)) return 0;
  return Math.abs(launch) * Math.min(1, Math.max(0, (150 - age) / 80));
}

export function mapSheetDestination(level: MapSheetLevel, stops: MapSheetStops,
  height: number, travel: number, speed: number, launchSpeed = 0): MapSheetDestination {
  const { low, middle, high } = stops;
  // Only the actual finger position can dismiss directly from an upper stop.
  if (height <= Math.min(24, low * .18) && travel < -24 && speed <= 0) return 'closed';
  if (Math.abs(travel) < 8 && Math.abs(speed) < .35) return level;
  // A deliberate reversal at release gets precedence over the earlier travel.
  const rising = Math.abs(speed) >= .38 ? speed > 0 : travel > 0;
  const momentum = Math.min(76, Math.abs(speed) * 44);
  const projected = height + (rising ? momentum : -momentum);
  if (level === 'middle') return rising ? 'high' : 'low';
  if (level === 'low' && !rising) {
    return projected < low - Math.min(64, low * .32) || (travel < -16 && speed < -.65) ? 'closed' : 'low';
  }
  if (level === 'high' && rising) return 'high';
  const innerGap = rising ? high - middle : middle - low;
  // Leave a band just beyond middle so grabbing the middle stop feels intentional.
  const pastMiddle = Math.min(innerGap * .7, 56, Math.max(16, innerGap * .22));
  const crossesMiddle = rising ? projected > middle + pastMiddle : projected < middle - pastMiddle;
  const fling = (Math.abs(speed) >= 1.65 || launchSpeed >= 1.95) && Math.abs(travel) >= 26;
  if (fling || crossesMiddle) return rising ? 'high' : 'low';
  const middleThreshold = Math.min(18, Math.abs(stops[level] - middle) * .7);
  return Math.abs(travel) >= middleThreshold || Math.abs(speed) >= .35 ? 'middle' : level;
}

// A cubic Hermite curve starts at the measured release velocity and ends at rest.
// Constraining its slope keeps extremely fast releases monotonic and within the detents.
export function mapSheetSettle(from: number, to: number, velocity: number, changingLevel = false) {
  const distance = Math.abs(to - from);
  const speed = Math.max(0, Math.sign(to - from) * velocity);
  const baseDuration = Math.max(135, Math.min(340, 135 + 6.8 * Math.sqrt(distance) - Math.min(55, speed * 28)));
  const duration = changingLevel ? baseDuration / 1.25 : baseDuration;
  const slope = distance ? Math.min(2.8, speed * duration / distance) : 0;
  return { duration, heightAt(elapsed: number) {
    const t = Math.min(1, Math.max(0, elapsed / duration));
    return from + (to - from) * (t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2);
  } };
}
