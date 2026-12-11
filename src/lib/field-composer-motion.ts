import { findFieldChatBoothQuery } from './field-chat-booths.ts';

export type ComposerLayoutState = 'idle' | 'overlay' | 'docked';

export type ComposerQuery = {
  kind: 'mention' | 'booth';
  start: number;
  end: number;
  text: string;
};

/** Trigger docking before text visually touches the left edge of the floating action buttons. */
export const COMPOSER_CLEARANCE_PX = 14;

/** Hysteresis deadband (px) below the trigger threshold required before undocking back to overlay. */
export const COMPOSER_HYSTERESIS_PX = 24;

/** Minimum downward drag distance (px) starting on the composer bar to dismiss the soft keyboard. */
export const COMPOSER_SWIPE_DISMISS_COMPOSER_DY = 36;

/** Minimum downward drag distance (px) starting on the message/comment list to dismiss the soft keyboard. */
export const COMPOSER_SWIPE_DISMISS_LIST_DY = 56;

/** Minimum vertical-to-horizontal ratio so diagonal or horizontal swipes do not dismiss the keyboard. */
export const COMPOSER_SWIPE_AXIS_RATIO = 1.35;

/** Target height fraction of the visible viewport for `@` / `@@` candidate popups. */
export const MENTION_POPUP_HEIGHT_RATIO = 2 / 3;

export type ComposerDockEvaluationInput = {
  focused: boolean;
  text: string;
  currentlyDocked: boolean;
  firstLineWidth: number;
  containerInnerWidth: number;
  actionsWidth: number;
  clearancePx?: number;
  hysteresisPx?: number;
};

/**
 * Pure state transition for the unified chat/comment composer:
 * - Blurred -> `'idle'` (compact input pill beside full-brightness actions).
 * - Focused & empty -> `'overlay'` (full-width input with dimmed floating actions on the right).
 * - Focused & multiline -> `'docked'` (actions drop smoothly onto their own row below).
 * - Focused & single line -> docks once `firstLineWidth` reaches `containerInnerWidth - actionsWidth - clearancePx`,
 *   and holds `'docked'` until `firstLineWidth <= triggerThreshold - hysteresisPx`.
 */
export function evaluateComposerDockState(input: ComposerDockEvaluationInput): ComposerLayoutState {
  if (!input.focused) return 'idle';
  if (input.text.length === 0) return 'overlay';
  if (input.text.includes('\n')) return 'docked';

  const clearance = input.clearancePx ?? COMPOSER_CLEARANCE_PX;
  const hysteresis = input.hysteresisPx ?? COMPOSER_HYSTERESIS_PX;
  const innerWidth = Number.isFinite(input.containerInnerWidth) ? Math.max(0, input.containerInnerWidth) : 0;
  const actionsWidth = Number.isFinite(input.actionsWidth) ? Math.max(0, input.actionsWidth) : 0;
  const lineWidth = Number.isFinite(input.firstLineWidth) ? Math.max(0, input.firstLineWidth) : 0;

  const triggerThreshold = Math.max(0, innerWidth - actionsWidth - clearance);
  if (input.currentlyDocked) {
    const releaseThreshold = Math.max(0, triggerThreshold - hysteresis);
    return lineWidth <= releaseThreshold ? 'overlay' : 'docked';
  }
  return lineWidth >= triggerThreshold ? 'docked' : 'overlay';
}

export type AtButtonInsertionResult = {
  nextText: string;
  cursor: number;
  inserted: string;
  triggeredKind: 'mention' | 'booth';
};

/**
 * Computes the insertion when the user taps the `@` action button.
 * - Tapping once after text or empty inserts `@` (or ` @`) for members/halls.
 * - Tapping a second time immediately after a standalone `@` / `＠` appends `@` to form `@@` for booths
 *   (when `enableBoothTrigger` is true).
 * - Tapping after `@@` inserts ` @` so it never produces invalid `@@@`.
 */
export function computeAtButtonInsertion(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  enableBoothTrigger = true,
): AtButtonInsertionResult {
  const start = Math.max(0, Math.min(text.length, selectionStart));
  const end = Math.max(start, Math.min(text.length, selectionEnd));
  const prefix = text.slice(0, start);
  const suffix = text.slice(end);
  const upgradesToBooth = enableBoothTrigger && start === end && /(?:^|\s)[@＠]$/u.test(prefix);
  const needsSpace = Boolean(prefix) && !/\s$/u.test(prefix) && !upgradesToBooth;
  const inserted = needsSpace ? ' @' : '@';
  const nextText = prefix + inserted + suffix;
  const cursor = start + inserted.length;
  return {
    nextText,
    cursor,
    inserted,
    triggeredKind: upgradesToBooth ? 'booth' : 'mention',
  };
}

/** Unified `@` (mention) and `@@` (booth) query detector shared by FieldChat and FieldTaskComments. */
export function findComposerQuery(
  text: string,
  cursor: number,
  enableBooths = true,
): ComposerQuery | undefined {
  const clamped = Math.max(0, Math.min(text.length, cursor));
  if (enableBooths) {
    const booth = findFieldChatBoothQuery(text, clamped);
    if (booth) return { ...booth, kind: 'booth' };
  }
  const before = text.slice(0, clamped);
  // Avoid misparsing `@@...` or `@@@` as a single-@ mention when booth trigger is disabled.
  if (/(?:^|\s)[@＠]{2}[^\s]*$/u.test(before)) return undefined;
  const token = /(?:^|\s)[@＠]([^\s@＠]*)$/u.exec(before);
  if (!token) return undefined;
  return {
    kind: 'mention',
    start: clamped - token[1].length - 1,
    end: clamped,
    text: token[1],
  };
}

export type ReverseSwipeDismissInput = {
  focused: boolean;
  dx: number;
  dy: number;
  startedOnComposer: boolean;
  insidePopup?: boolean;
  textareaCanScrollUp?: boolean;
};

/**
 * Pure reverse-swipe predicate for dismissing the soft keyboard.
 * Strictly downward (`dy > 0`), so it never interferes with upward bottom-pull-to-focus in `useFieldListPull`.
 */
export function shouldReverseSwipeDismissKeyboard(input: ReverseSwipeDismissInput): boolean {
  if (!input.focused || input.insidePopup || input.textareaCanScrollUp) return false;
  if (!Number.isFinite(input.dx) || !Number.isFinite(input.dy) || input.dy <= 0) return false;
  const minDy = input.startedOnComposer
    ? COMPOSER_SWIPE_DISMISS_COMPOSER_DY
    : COMPOSER_SWIPE_DISMISS_LIST_DY;
  if (input.dy < minDy) return false;
  return input.dy >= Math.abs(input.dx) * COMPOSER_SWIPE_AXIS_RATIO;
}

export type MentionPopupPlacementInput = {
  anchorTop: number;
  anchorBottom: number;
  anchorLeft: number;
  anchorWidth: number;
  viewportTop: number;
  viewportLeft: number;
  viewportWidth: number;
  viewportHeight: number;
  layoutHeight: number;
  safeTopPx: number;
  maxHeightRatio?: number;
  gapPx?: number;
  topMarginPx?: number;
  bottomMarginPx?: number;
  horizontalMarginPx?: number;
};

export type MentionPopupPlacement = {
  placement: 'above' | 'below';
  left: number;
  width: number;
  /** Fixed CSS `bottom` when placement is `'above'`. */
  bottom?: number;
  /** Fixed CSS `top` when placement is `'below'`. */
  top?: number;
  /** Viewport Y coordinate of the popup's anchored edge (bottom edge when above, top edge when below). */
  anchorEdgeY: number;
  maxHeight: number;
};

/**
 * Computes fixed viewport placement for `@` / `@@` mention & booth popups:
 * - Targets ~2/3 of the visible viewport height (`visualViewport.height`).
 * - Clamps strictly below `viewportTop + safeTopPx + topMarginPx` so the top never clips off-screen.
 * - Flips below the anchor only if the composer sits near the very top with insufficient headroom above.
 */
export function computeMentionPopupPlacement(input: MentionPopupPlacementInput): MentionPopupPlacement {
  const ratio = input.maxHeightRatio ?? MENTION_POPUP_HEIGHT_RATIO;
  const gap = input.gapPx ?? 6;
  const topMargin = input.topMarginPx ?? 8;
  const bottomMargin = input.bottomMarginPx ?? 8;
  const hMargin = input.horizontalMarginPx ?? 8;

  const vpTop = Number.isFinite(input.viewportTop) ? input.viewportTop : 0;
  const vpLeft = Number.isFinite(input.viewportLeft) ? input.viewportLeft : 0;
  const vpWidth = Math.max(0, Number.isFinite(input.viewportWidth) ? input.viewportWidth : 360);
  const vpHeight = Math.max(0, Number.isFinite(input.viewportHeight) ? input.viewportHeight : 640);
  const layoutHeight = Math.max(vpHeight, Number.isFinite(input.layoutHeight) ? input.layoutHeight : vpHeight);
  const safeTop = Math.max(0, Number.isFinite(input.safeTopPx) ? input.safeTopPx : 0);

  const safeFloorY = Math.floor(vpTop + Math.max(0, vpHeight - bottomMargin));
  const safeCeilingY = Math.min(safeFloorY, Math.ceil(vpTop + safeTop + topMargin));
  const targetMaxHeight = Math.round(vpHeight * ratio);

  // Scrolling or keyboard panning can move the editor or its attachment tray outside the visual viewport.
  const clampEdge = (y: number) => Math.max(safeCeilingY, Math.min(safeFloorY, Math.round(y)));
  const aboveBottomY = clampEdge(input.anchorTop - gap);
  const availableAbove = Math.max(0, Math.floor(aboveBottomY - safeCeilingY));

  const belowTopY = clampEdge(input.anchorBottom + gap);
  const availableBelow = Math.max(0, Math.floor(safeFloorY - belowTopY));

  const minLeft = Math.ceil(vpLeft + Math.min(hMargin, vpWidth / 2));
  const maxRight = Math.floor(vpLeft + vpWidth - Math.min(hMargin, vpWidth / 2));
  const width = Math.max(0, Math.min(Math.round(Math.max(200, input.anchorWidth)), maxRight - minLeft));
  const rawLeft = Number.isFinite(input.anchorLeft) ? input.anchorLeft : vpLeft + hMargin;
  const left = Math.max(minLeft, Math.min(Math.round(rawLeft), maxRight - width));

  const shouldFlipBelow = availableAbove < 64 ? availableBelow > availableAbove
    : availableAbove < 120 && availableBelow > availableAbove + 40;
  if (shouldFlipBelow) {
    return {
      placement: 'below',
      left,
      width,
      top: Math.round(belowTopY),
      anchorEdgeY: Math.round(belowTopY),
      maxHeight: Math.min(targetMaxHeight, availableBelow),
    };
  }

  return {
    placement: 'above',
    left,
    width,
    bottom: Math.round(layoutHeight - aboveBottomY),
    anchorEdgeY: Math.round(aboveBottomY),
    maxHeight: Math.min(targetMaxHeight, availableAbove),
  };
}
