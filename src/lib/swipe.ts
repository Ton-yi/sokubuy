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

type TaskCardSwipeDirection = 'left' | 'right';
export type TaskCardSwipeSample = { x: number; at: number };

export const taskCardVelocityWindow = 100;

export function taskCardSwipeIntent(x: number, y: number): SwipeAxis | null {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  if (horizontal >= 9 && horizontal >= vertical * 1.15) return 'horizontal';
  if (vertical >= 9 && vertical >= horizontal * 1.15) return 'vertical';
  return null;
}

export function taskCardSwipeVelocity(samples: readonly TaskCardSwipeSample[]) {
  const end = samples.at(-1);
  if (!end) return 0;
  const start = samples.find(sample => sample.at >= end.at - taskCardVelocityWindow && sample.at < end.at);
  return start ? (end.x - start.x) / Math.max(16, end.at - start.at) : 0;
}

export function classifyTaskCardSwipe(
  { x, y, durationMs, velocityX = x / Math.max(16, durationMs) }: { x: number; y: number; durationMs: number; velocityX?: number },
  locked: boolean,
  { closingDirection, railWidth }: { closingDirection?: TaskCardSwipeDirection; railWidth?: number } = {},
): TaskCardSwipeDirection | null {
  if (![x, y, durationMs, velocityX].every(Number.isFinite) || durationMs < 0) return null;
  if (!locked && taskCardSwipeIntent(x, y) !== 'horizontal') return null;
  const distance = Math.abs(x);
  const direction = x < 0 ? 'left' : 'right';
  const closing = direction === closingDirection;
  const width = railWidth && Number.isFinite(railWidth) && railWidth > 0 ? railWidth : 100;
  const threshold = closing ? Math.max(18, Math.min(32, width * .28)) : Math.max(32, Math.min(44, width * .4));
  const velocity = velocityX * Math.sign(x);
  if (distance >= threshold && velocity >= -.2) return direction;
  if (distance >= (closing ? 12 : 18) && velocity >= (closing ? .32 : .42)) return direction;
  return null;
}

export function shouldDismissFieldSheet(distance: number, velocity: number, height: number) {
  const threshold = Math.max(64, Math.min(112, height * .3));
  return (distance >= threshold && velocity >= -.15) || (distance >= 24 && velocity >= .62);
}
