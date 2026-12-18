/**
 * Teammate presence markers on the field map — pure, framework-free rules.
 *
 * A teammate's last reported booth is drawn as an avatar marker that starts at
 * 80 % opacity and eases down to `minOpacity` over `decaySeconds`. When the map
 * is zoomed in far enough to read booth numbers, markers are smoothly capped at
 * 10 % so they never hide the booth labels underneath.
 *
 * Kept free of React / DOM so the production field map can reuse it directly.
 */

export const PRESENCE_INITIAL_OPACITY = 0.8;
export const PRESENCE_DEFAULT_DECAY_SECONDS = 50;
export const PRESENCE_DECAY_SECONDS_MIN = 15;
export const PRESENCE_DECAY_SECONDS_MAX = 180;
export const PRESENCE_DECAY_STEP_SECONDS = 5;
export const PRESENCE_DEFAULT_MIN_OPACITY = 0.2;
export const PRESENCE_MIN_OPACITY_FLOOR = 0;
export const PRESENCE_MIN_OPACITY_CEILING = 0.5;
export const PRESENCE_MIN_OPACITY_STEP_PCT = 5;

/** Opacity cap applied while the map is zoomed in to read booth numbers. */
export const PRESENCE_CLOSE_ZOOM_OPACITY = 0.1;
/** Zoom scale at (and above) which the 10 % cap is fully applied. */
export const PRESENCE_CLOSE_ZOOM_THRESHOLD = 1.8;
/** Zoom scale where the cap starts blending in, so markers fade rather than pop. */
export const PRESENCE_CLOSE_ZOOM_BLEND_START = 1.4;

export interface PresenceDecayOptions {
  decaySeconds?: number;
  minOpacity?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Hermite smoothstep: zero slope at both ends, exact 0.5 at the midpoint. */
function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export function clampDecaySeconds(value: number): number {
  if (!Number.isFinite(value)) return PRESENCE_DEFAULT_DECAY_SECONDS;
  return clamp(value, PRESENCE_DECAY_SECONDS_MIN, PRESENCE_DECAY_SECONDS_MAX);
}

export function clampMinOpacity(value: number): number {
  if (!Number.isFinite(value)) return PRESENCE_DEFAULT_MIN_OPACITY;
  return clamp(value, PRESENCE_MIN_OPACITY_FLOOR, PRESENCE_MIN_OPACITY_CEILING);
}

/**
 * Steps a numeric preference by `step` (default 5), snapping to the nearest
 * step grid point and clamping within `[min, max]`.
 */
export function stepPresenceSetting(
  current: number,
  direction: -1 | 1,
  min: number,
  max: number,
  step = PRESENCE_DECAY_STEP_SECONDS,
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 5;
  const base = Number.isFinite(current) ? current : min;
  const snapped = Math.round((base - min) / safeStep) * safeStep + min;
  return clamp(snapped + direction * safeStep, min, max);
}

/** Eased decay progress in [0, 1] (0 = just reported, 1 = fully settled). */
export function presenceDecayProgress(elapsedSeconds: number, decaySeconds = PRESENCE_DEFAULT_DECAY_SECONDS): number {
  // A missing / invalid age (NaN) is treated as "unknown, very old" and renders fully faded.
  const elapsed = Number.isNaN(elapsedSeconds) ? Infinity : Math.max(0, elapsedSeconds);
  return smoothstep(elapsed / clampDecaySeconds(decaySeconds));
}

/** Remaining freshness in [0, 1]; drives the breathing ring of scheme C. */
export function presenceFreshness(elapsedSeconds: number, decaySeconds = PRESENCE_DEFAULT_DECAY_SECONDS): number {
  return 1 - presenceDecayProgress(elapsedSeconds, decaySeconds);
}

/** 80 % → `minOpacity` over `decaySeconds`, eased in and out. */
export function presenceDecayOpacity(elapsedSeconds: number, options: PresenceDecayOptions = {}): number {
  const floor = clampMinOpacity(options.minOpacity ?? PRESENCE_DEFAULT_MIN_OPACITY);
  const progress = presenceDecayProgress(elapsedSeconds, options.decaySeconds ?? PRESENCE_DEFAULT_DECAY_SECONDS);
  return PRESENCE_INITIAL_OPACITY - (PRESENCE_INITIAL_OPACITY - floor) * progress;
}

/** 0 in overview, 1 at/after the close-reading threshold, eased in between. */
export function closeZoomBlend(zoom: number): number {
  if (!Number.isFinite(zoom)) return 0;
  const span = PRESENCE_CLOSE_ZOOM_THRESHOLD - PRESENCE_CLOSE_ZOOM_BLEND_START;
  return smoothstep((zoom - PRESENCE_CLOSE_ZOOM_BLEND_START) / span);
}

export function isCloseZoom(zoom: number): boolean {
  return Number.isFinite(zoom) && zoom >= PRESENCE_CLOSE_ZOOM_THRESHOLD;
}

export interface PresenceOpacityInput extends PresenceDecayOptions {
  elapsedSeconds: number;
  zoom: number;
}

/**
 * Final marker opacity. Close zoom caps the decayed value at 10 % (blended over
 * the zoom band); markers already fainter than 10 % are never brightened.
 */
export function resolvePresenceOpacity(input: PresenceOpacityInput): number {
  const decayed = presenceDecayOpacity(input.elapsedSeconds, input);
  const capped = Math.min(decayed, PRESENCE_CLOSE_ZOOM_OPACITY);
  return decayed + (capped - decayed) * closeZoomBlend(input.zoom);
}

/* ---------------------------------------------------------------------------
 * Marker size & outline specs
 * ------------------------------------------------------------------------- */

export const PRESENCE_MARKER_SIZES = ['compact', 'standard'] as const;
export type PresenceMarkerSize = typeof PRESENCE_MARKER_SIZES[number];

export interface PresenceMarkerSpec {
  /** Avatar diameter in screen px. */
  avatar: number;
  /** Outline / ring stroke width in px. */
  stroke: number;
  /** Initials font size in px. */
  font: number;
}

const MARKER_SPECS: Record<PresenceMarkerSize, PresenceMarkerSpec> = {
  compact: { avatar: 18, stroke: 1.25, font: 9 },
  standard: { avatar: 26, stroke: 1.75, font: 12 },
};

export function presenceMarkerSpec(size: PresenceMarkerSize): PresenceMarkerSpec {
  return MARKER_SPECS[size] ?? MARKER_SPECS.standard;
}

/** `none` first (default); the rest are low-chroma tones that sit calmly on venue base maps. */
export const PRESENCE_OUTLINE_TONES = ['none', 'ink', 'slate', 'sage', 'moss', 'sand', 'clay', 'plum'] as const;
export type PresenceOutlineTone = typeof PRESENCE_OUTLINE_TONES[number];
export const PRESENCE_DEFAULT_OUTLINE: PresenceOutlineTone = 'none';

const OUTLINE_COLORS: Record<Exclude<PresenceOutlineTone, 'none'>, string> = {
  ink: 'oklch(0.32 0.02 255)',
  slate: 'oklch(0.55 0.035 245)',
  sage: 'oklch(0.66 0.05 150)',
  moss: 'oklch(0.52 0.06 128)',
  sand: 'oklch(0.76 0.06 80)',
  clay: 'oklch(0.6 0.08 45)',
  plum: 'oklch(0.5 0.06 330)',
};

export function presenceOutlineColor(tone: PresenceOutlineTone): string | null {
  return tone === 'none' ? null : OUTLINE_COLORS[tone] ?? null;
}

/* ---------------------------------------------------------------------------
 * Same-booth overlap and map-panel avatar stacks
 * ------------------------------------------------------------------------- */

/** Symmetric horizontal fan-out for `count` markers sharing one booth. */
export function presenceOverlapOffset(index: number, count: number, avatarSize: number): { x: number; y: number } {
  if (count <= 1) return { x: 0, y: 0 };
  const step = avatarSize * 0.58;
  return { x: (index - (count - 1) / 2) * step, y: 0 };
}

export function groupPresenceByBooth<T extends { boothId: string }>(items: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.boothId);
    if (list) list.push(item);
    else groups.set(item.boothId, [item]);
  }
  return groups;
}

export interface PresenceAvatarStack<T> {
  visible: T[];
  overflowCount: number;
  total: number;
}

/**
 * Freshest teammates first; never uses more than `maxVisible` slots — when the
 * group overflows, the last slot becomes the `+N` chip.
 */
export function stackPresenceAvatars<T extends { secondsAgo?: number }>(
  items: readonly T[],
  maxVisible: number,
): PresenceAvatarStack<T> {
  const slots = maxVisible === Infinity
    ? Math.max(1, items.length)
    : Math.max(1, Math.floor(Number.isFinite(maxVisible) ? maxVisible : 1));
  const sorted = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.secondsAgo ?? Infinity) - (b.item.secondsAgo ?? Infinity) || a.index - b.index)
    .map(entry => entry.item);
  if (sorted.length <= slots) return { visible: sorted, overflowCount: 0, total: sorted.length };
  const visible = sorted.slice(0, slots - 1);
  return { visible, overflowCount: sorted.length - visible.length, total: sorted.length };
}
