export type SwipeAxis = 'horizontal' | 'vertical';
export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

export function classifySwipe(
  delta: { x: number; y: number; durationMs: number },
  axis: SwipeAxis,
): SwipeDirection | null {
  const { x, y, durationMs } = delta;
  // Deliberate slow drags work too; distance and direction establish intent.
  if (![x, y, durationMs].every(Number.isFinite) || durationMs < 0) return null;
  const distance = Math.abs(axis === 'horizontal' ? x : y);
  const cross = Math.abs(axis === 'horizontal' ? y : x);
  if (distance < 60 || distance < cross * 1.4) return null;
  return axis === 'horizontal' ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
}

export function classifyTaskCardSwipe({ x, y, durationMs }: { x: number; y: number; durationMs: number }, locked: boolean): 'left' | 'right' | null {
  const distance = Math.abs(x);
  if (distance < Math.abs(y) * (locked ? 1 : 1.25)) return null;
  if (distance < 52 && (distance < 24 || distance / Math.max(16, durationMs) < .5)) return null;
  return x < 0 ? 'left' : 'right';
}

export function shouldDismissFieldSheet(distance: number, velocity: number, height: number) {
  const threshold = Math.max(64, Math.min(112, height * .3));
  return (distance >= threshold && velocity >= -.15) || (distance >= 24 && velocity >= .62);
}
