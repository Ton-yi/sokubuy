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

export function mapSheetRubberBandHeight(rawHeight: number, high: number): number {
  if (rawHeight <= high) return Math.max(0, rawHeight);
  return high + Math.min(18, (rawHeight - high) * 0.24 / (1 + (rawHeight - high) / 72));
}

export function mapSheetDismissOpacity(height: number, low: number): number {
  if (height >= low || low <= 0) return 1;
  return 0.68 + 0.32 * Math.max(0, height / low);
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
  if (level === 'middle') {
    // Tremor / tiny drag stays at middle (Google Maps calibration).
    if (Math.abs(travel) < 12 && Math.abs(speed) < 0.32) return 'middle';
    // Deliberate directional flick steps immediately.
    if (Math.abs(speed) >= 0.32 && Math.abs(travel) >= 10) return rising ? 'high' : 'low';
    // Slow drag: require crossing a proportional threshold toward the next stop.
    const nextGap = rising ? high - middle : middle - low;
    const leaveThreshold = Math.min(56, Math.max(Math.min(22, nextGap * 0.55), nextGap * 0.22));
    return Math.abs(projected - middle) >= leaveThreshold ? (rising ? 'high' : 'low') : 'middle';
  }
  if (level === 'low' && !rising) {
    return projected < low - Math.min(64, low * .32) || (travel < -16 && speed < -.65) ? 'closed' : 'low';
  }
  if (level === 'high' && rising) return 'high';
  const innerGap = rising ? high - middle : middle - low;
  // Leave a band just beyond middle so grabbing the middle stop feels intentional.
  const pastMiddle = Math.min(innerGap * .7, 56, Math.max(16, innerGap * .22));
  const crossesMiddle = rising ? projected > middle + pastMiddle : projected < middle - pastMiddle;
  const fling = (Math.abs(speed) >= 1.55 || launchSpeed >= 1.85) && Math.abs(travel) >= 24;
  if (fling || crossesMiddle) return rising ? 'high' : 'low';
  const middleThreshold = Math.min(22, Math.abs(stops[level] - middle) * .45);
  return Math.abs(travel) >= middleThreshold || Math.abs(speed) >= .32 ? 'middle' : level;
}

export const MAP_SHEET_OPEN_DURATION_MS = 180;
export const MAP_SHEET_CLOSE_DURATION_MS = 160;

// ---------------------------------------------------------------------------
// Free (stepless) drawer: the sheet parks wherever the finger lets go.
// ---------------------------------------------------------------------------
export type MapSheetDragMode = 'snap' | 'free';
/** Top magnet band, as a fraction of the high stop height: releasing inside it docks at high. */
export const MAP_SHEET_FREE_MAGNET_RATIO = 0.09;
/** Releasing below this fraction of the low stop height dismisses the drawer. */
export const MAP_SHEET_FREE_CLOSE_RATIO = 0.55;
/** Finger travel under this many px is a tap/tremor and leaves the drawer where it was. */
export const MAP_SHEET_FREE_TAP_SLOP = 6;

export type MapSheetFreeRelease = {
  /** `middle` = parked at `height`; free mode never asks for the compact low layout. */
  destination: Exclude<MapSheetDestination, 'low'>;
  height: number;
  /** Free mode never projects momentum. */
  velocity: 0;
};

/** Lowest height inside the top magnet band. */
export function mapSheetFreeMagnetHeight(stops: MapSheetStops) {
  return stops.high * (1 - MAP_SHEET_FREE_MAGNET_RATIO);
}

/** A release at or below this height closes the drawer. */
export function mapSheetFreeCloseHeight(stops: MapSheetStops) {
  return Math.max(24, stops.low * MAP_SHEET_FREE_CLOSE_RATIO);
}

/**
 * Clamp a parking height to the current layout. The floor is the close
 * threshold (not the low stop) so a release between the close threshold and
 * the low stop parks exactly where the finger let go instead of bouncing up.
 */
export function mapSheetFreeClamp(height: number, stops: MapSheetStops) {
  if (!Number.isFinite(height)) return stops.middle;
  return Math.min(stops.high, Math.max(Math.min(stops.high, mapSheetFreeCloseHeight(stops)), height));
}

// Release velocity is intentionally not an input: the position alone decides.
export function mapSheetFreeRelease(stops: MapSheetStops, height: number, travel: number, from: number): MapSheetFreeRelease {
  if (Math.abs(travel) < MAP_SHEET_FREE_TAP_SLOP) {
    const resting = mapSheetFreeClamp(from, stops);
    return { destination: resting >= stops.high - .5 ? 'high' : 'middle', height: resting, velocity: 0 };
  }
  if (height >= mapSheetFreeMagnetHeight(stops)) return { destination: 'high', height: stops.high, velocity: 0 };
  if (height <= mapSheetFreeCloseHeight(stops)) return { destination: 'closed', height: 0, velocity: 0 };
  return { destination: 'middle', height: mapSheetFreeClamp(height, stops), velocity: 0 };
}

/**
 * Height covered by the drawer for camera anchoring. A free drawer reports its
 * live parked height; the three-stop drawer (or a free drawer that has not
 * measured yet) uses the stop height for its level.
 */
export function mapSheetCameraCover(mode: MapSheetDragMode, stopHeight: number, parkedHeight?: number) {
  if (mode === 'free' && parkedHeight !== undefined && Number.isFinite(parkedHeight) && parkedHeight > 0) return parkedHeight;
  return Math.max(0, Number.isFinite(stopHeight) ? stopHeight : 0);
}

export type MapSheetSettleMode = boolean | 'level' | 'open' | 'close';

// `height` relative to `anchors` as a continuous progress 0 = low, 1 = middle/high.
// Degenerate layouts (middle <= low) step at the middle anchor.
export function mapSheetExpandProgress(height: number, anchors: MapSheetStops): number {
  if (anchors.middle <= anchors.low) return height >= anchors.middle ? 1 : 0;
  const t = (height - anchors.low) / (anchors.middle - anchors.low);
  return Math.min(1, Math.max(0, t));
}

// Critically-damped spring with exact boundary corrections: f(0)=0, f'(0)=slope, f(1)=1, f'(1)=0.
// Strictly monotonic for slope in [0, k=6.2], giving fast responsive acceleration with a silky tail.
export function mapSheetSettle(from: number, to: number, velocity: number, mode: MapSheetSettleMode = false) {
  const distance = Math.abs(to - from);
  const speed = Math.max(0, Math.sign(to - from) * velocity);
  let duration: number;
  if (mode === 'open') duration = MAP_SHEET_OPEN_DURATION_MS;
  else if (mode === 'close') duration = Math.max(110, MAP_SHEET_CLOSE_DURATION_MS - Math.min(50, speed * 25));
  else {
    const baseDuration = Math.max(180, Math.min(360, 175 + 7.2 * Math.sqrt(distance) - Math.min(70, speed * 32)));
    duration = mode === true || mode === 'level' ? baseDuration / 1.25 : baseDuration;
  }
  const k = 6.2;
  const slope = distance ? Math.min(3.8, (speed * duration) / distance) : 0;
  // Base critically-damped response: g(u) = 1 - (1 + (k-slope)*u) * exp(-k*u)
  // g(0)=0, g'(0)=slope, g'(u) >= 0 for slope in [0, k] (strictly monotonic).
  const g1 = 1 - (1 + (k - slope)) * Math.exp(-k);
  const gp1 = (slope + k * (k - slope)) * Math.exp(-k);
  // Cubic correction c(u) = a*u^2 + b*u^3 so f(1)=1 and f'(1)=0 exactly.
  const a = 3 * (1 - g1) + gp1;
  const b = -2 * (1 - g1) - gp1;
  return { duration, heightAt(elapsed: number) {
    const u = Math.min(1, Math.max(0, elapsed / duration));
    const g = 1 - (1 + (k - slope) * u) * Math.exp(-k * u);
    return from + (to - from) * (g + a * u * u + b * u * u * u);
  } };
}
