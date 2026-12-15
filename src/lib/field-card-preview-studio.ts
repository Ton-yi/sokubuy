import type { FieldAction, FieldSide, FieldSwipePreferences, FieldTaskPreferences } from './field-preferences.ts';
import { classifyTaskCardSwipe, taskCardSwipeArmed, taskCardSwipeIntent, taskCardSwipePosition } from './swipe.ts';

export type PreviewTaskRegion = 'layout' | 'checkbox' | 'image' | 'body' | 'swipe';
export type CardThumbnailKind = FieldTaskPreferences['thumbnail'];

/** Preferred cycling order when tapping the active thumbnail in the settings preview. */
export const PREVIEW_THUMBNAIL_CYCLE_ORDER = ['catalog', 'booth', 'map'] as const satisfies readonly CardThumbnailKind[];

/**
 * First click on the preview card thumbnail selects the `'image'` region without mutating
 * preferences; subsequent clicks while already focused cycle catalog -> booth -> map.
 */
export function handlePreviewThumbnailClick(
  currentRegion: PreviewTaskRegion,
  currentThumbnail: CardThumbnailKind,
): { nextRegion: 'image'; nextThumbnail: CardThumbnailKind; cycled: boolean } {
  if (currentRegion !== 'image') {
    return { nextRegion: 'image', nextThumbnail: currentThumbnail, cycled: false };
  }
  const index = PREVIEW_THUMBNAIL_CYCLE_ORDER.indexOf(currentThumbnail);
  const nextThumbnail = PREVIEW_THUMBNAIL_CYCLE_ORDER[(index + 1) % PREVIEW_THUMBNAIL_CYCLE_ORDER.length]!;
  return { nextRegion: 'image', nextThumbnail, cycled: true };
}

export type ResolvedCurrentCardImageTarget =
  | { kind: 'catalog'; action: 'catalog-images' }
  | { kind: 'booth'; action: 'booth-photo' }
  | { kind: 'map'; action: 'locate' };

/** Maps whichever thumbnail the task card is currently showing to its corresponding viewer action. */
export function resolveCurrentCardImageTarget(displayedKind: CardThumbnailKind): ResolvedCurrentCardImageTarget {
  if (displayedKind === 'catalog') return { kind: 'catalog', action: 'catalog-images' };
  if (displayedKind === 'booth') return { kind: 'booth', action: 'booth-photo' };
  return { kind: 'map', action: 'locate' };
}

export type PreviewSwipePhase = 'idle' | 'pending' | 'dragging' | 'open';

export type PreviewSwipeFeedback = {
  kind: 'direct-action' | 'rail-action' | 'defer';
  side: FieldSide;
  action?: FieldAction;
};

export type PreviewSwipeState = {
  phase: PreviewSwipePhase;
  pointerId: number | null;
  startX: number;
  startY: number;
  startedAt: number;
  cardWidth: number;
  restOffset: number;
  offset: number;
  activeSide: FieldSide | null;
  openSide: FieldSide | null;
  armed: boolean;
  progress: number;
};

export type PreviewSwipeConfig = Record<FieldSide, FieldSwipePreferences>;

const FACE_PEEK_WIDTH = 52;
const DISABLED_MAX_RESISTANCE = 14;

export function previewSwipeActionsFor(config: PreviewSwipeConfig, side: FieldSide): FieldAction[] {
  const entry = config[side];
  return entry.mode === 'icons' ? [...new Set(entry.actions)].slice(0, 3) : [];
}

export function isPreviewSwipeSideEnabled(
  config: PreviewSwipeConfig,
  side: FieldSide,
  deferralEnabled: boolean,
): boolean {
  const entry = config[side];
  if (entry.mode === 'icons') return previewSwipeActionsFor(config, side).length > 0;
  if (entry.mode === 'defer') return deferralEnabled;
  return false;
}

export function isPreviewSwipeDirect(config: PreviewSwipeConfig, side: FieldSide): boolean {
  return config[side].mode === 'icons' && previewSwipeActionsFor(config, side).length === 1;
}

export function previewSwipeRailWidth(
  config: PreviewSwipeConfig,
  side: FieldSide,
  cardWidth: number,
  deferralEnabled: boolean,
): number {
  if (!isPreviewSwipeSideEnabled(config, side, deferralEnabled)) return 0;
  const safeWidth = Math.max(160, cardWidth || 320);
  const available = Math.max(64, safeWidth - FACE_PEEK_WIDTH);
  if (config[side].mode === 'defer') return Math.min(available, Math.max(156, Math.round(available * 0.72)));
  const count = previewSwipeActionsFor(config, side).length;
  return Math.min(available, count * 64 + 10);
}

export function createPreviewSwipeState(): PreviewSwipeState {
  return {
    phase: 'idle',
    pointerId: null,
    startX: 0,
    startY: 0,
    startedAt: 0,
    cardWidth: 320,
    restOffset: 0,
    offset: 0,
    activeSide: null,
    openSide: null,
    armed: false,
    progress: 0,
  };
}

export function closePreviewSwipe(): PreviewSwipeState {
  return createPreviewSwipeState();
}

export function startPreviewSwipe(
  state: PreviewSwipeState,
  input: { pointerId: number; clientX: number; clientY: number; cardWidth: number; now?: number },
): PreviewSwipeState {
  if (state.pointerId !== null && state.pointerId !== input.pointerId) return state;
  return {
    ...state,
    phase: 'pending',
    pointerId: input.pointerId,
    startX: input.clientX,
    startY: input.clientY,
    startedAt: input.now ?? 0,
    cardWidth: Math.max(160, input.cardWidth || state.cardWidth || 320),
    restOffset: state.openSide ? state.offset : 0,
    armed: false,
  };
}

export function movePreviewSwipe(
  state: PreviewSwipeState,
  input: {
    pointerId: number;
    clientX: number;
    clientY: number;
    config: PreviewSwipeConfig;
    deferralEnabled: boolean;
  },
): PreviewSwipeState {
  if (state.pointerId !== input.pointerId || (state.phase !== 'pending' && state.phase !== 'dragging')) {
    return state;
  }
  const dx = input.clientX - state.startX;
  const dy = input.clientY - state.startY;

  if (state.phase === 'pending') {
    const intent = taskCardSwipeIntent(dx, dy);
    if (intent === 'vertical') {
      return state.openSide
        ? { ...state, phase: 'open', pointerId: null, offset: state.restOffset, armed: false }
        : createPreviewSwipeState();
    }
    if (intent !== 'horizontal') return state;
  }

  // Decide which rail side is being revealed or closed.
  const openSide = state.openSide;
  const candidateSide: FieldSide = openSide ?? (dx < 0 ? 'left' : 'right');
  const closing = Boolean(openSide && ((openSide === 'left' && dx > 0) || (openSide === 'right' && dx < 0)));
  const enabled = isPreviewSwipeSideEnabled(input.config, candidateSide, input.deferralEnabled);

  if (!enabled) {
    // Disabled side gives subtle damped resistance and never arms.
    const damped = Math.sign(dx) * Math.min(DISABLED_MAX_RESISTANCE, Math.abs(dx) * 0.16);
    return {
      ...state,
      phase: 'dragging',
      activeSide: candidateSide,
      offset: damped,
      armed: false,
      progress: 0,
    };
  }

  const width = previewSwipeRailWidth(input.config, candidateSide, state.cardWidth, input.deferralEnabled);
  const min = candidateSide === 'left' ? -width : 0;
  const max = candidateSide === 'right' ? width : 0;
  const offset = taskCardSwipePosition(state.restOffset, dx, min, max);
  const progress = width > 0 ? Math.min(1, Math.max(0, Math.abs(offset) / width)) : 0;
  const actionable = !openSide || closing;
  const armed = actionable && taskCardSwipeArmed(dx, width, closing);

  return {
    ...state,
    phase: 'dragging',
    activeSide: candidateSide,
    offset,
    armed,
    progress,
  };
}

export function endPreviewSwipe(
  state: PreviewSwipeState,
  input: {
    pointerId: number;
    clientX: number;
    velocityX: number;
    config: PreviewSwipeConfig;
    deferralEnabled: boolean;
    now?: number;
  },
): { session: PreviewSwipeState; feedback: PreviewSwipeFeedback | null } {
  if (state.pointerId !== input.pointerId) {
    return { session: state, feedback: null };
  }

  if (state.phase !== 'dragging') {
    const resting = state.openSide
      ? { ...state, phase: 'open' as const, pointerId: null, offset: state.restOffset, armed: false }
      : createPreviewSwipeState();
    return { session: resting, feedback: null };
  }

  const dx = input.clientX - state.startX;
  const side = state.activeSide ?? (dx < 0 ? 'left' : 'right');
  const openSide = state.openSide;
  const closing = Boolean(openSide && ((openSide === 'left' && dx > 0) || (openSide === 'right' && dx < 0)));
  const enabled = isPreviewSwipeSideEnabled(input.config, side, input.deferralEnabled);

  if (!enabled) {
    return { session: createPreviewSwipeState(), feedback: null };
  }

  const width = previewSwipeRailWidth(input.config, side, state.cardWidth, input.deferralEnabled);
  const durationMs = input.now !== undefined && state.startedAt > 0
    ? Math.max(1, input.now - state.startedAt)
    : Math.abs(input.velocityX) > 0.01
      ? Math.max(16, Math.round(Math.abs(dx) / Math.abs(input.velocityX)))
      : 220;

  const closingDirection: FieldSide | undefined = openSide === 'left' ? 'right' : openSide === 'right' ? 'left' : undefined;
  const classified = classifyTaskCardSwipe(
    { x: dx, y: 0, durationMs, velocityX: input.velocityX },
    true,
    { railWidth: width, closingDirection },
  );
  const committed = state.armed || (classified !== null && (closing
    ? (openSide === 'left' && classified === 'right') || (openSide === 'right' && classified === 'left')
    : classified === side));

  if (closing) {
    if (committed) {
      return { session: createPreviewSwipeState(), feedback: null };
    }
    const pinnedOffset = openSide === 'left' ? -width : width;
    return {
      session: {
        ...state,
        phase: 'open',
        pointerId: null,
        offset: pinnedOffset,
        restOffset: pinnedOffset,
        activeSide: openSide,
        openSide,
        armed: false,
        progress: 1,
      },
      feedback: null,
    };
  }

  if (!committed) {
    return { session: createPreviewSwipeState(), feedback: null };
  }

  // Single-action icons rail executes directly and rebounds cleanly to rest.
  if (isPreviewSwipeDirect(input.config, side)) {
    const action = previewSwipeActionsFor(input.config, side)[0];
    return {
      session: createPreviewSwipeState(),
      feedback: action ? { kind: 'direct-action', side, action } : null,
    };
  }

  // Multi-action icons rail or defer rail stays open at rail width for interactive preview.
  const pinnedOffset = side === 'left' ? -width : width;
  return {
    session: {
      ...state,
      phase: 'open',
      pointerId: null,
      offset: pinnedOffset,
      restOffset: pinnedOffset,
      activeSide: side,
      openSide: side,
      armed: false,
      progress: 1,
    },
    feedback: null,
  };
}

export function triggerPreviewSwipeRailAction(
  _state: PreviewSwipeState,
  side: FieldSide,
  action: FieldAction,
): { session: PreviewSwipeState; feedback: PreviewSwipeFeedback } {
  return {
    session: createPreviewSwipeState(),
    feedback: { kind: 'rail-action', side, action },
  };
}
