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
