// Pure chrome logic for image viewer v2. Contract: docs/image-viewer-v2-ux.md.
// Signatures and constants are final; bodies are stubs until implemented.

export type ViewerInput = 'touch' | 'mouse';
export type ViewerEdge = 'left' | 'right';
export type ViewerShortcut = { keys: string[]; label: string };
export type ViewerHintOptions = { multiple?: boolean };

export type ViewerKeyAction =
  | 'close-menu' | 'close-help' | 'close' | 'toggle-help'
  | 'previous' | 'next' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'rotate';
export type ViewerKeyContext = { helpOpen: boolean; zoomed: boolean; menuOpen?: boolean };

export type ViewerBackdropAction = 'close-menu' | 'close-help' | 'reveal-chrome' | 'close';
export type ViewerBackdropContext = { chromeVisible: boolean; helpOpen: boolean; menuOpen: boolean };

export type ChromeVisibilityState = {
  input: ViewerInput;
  visible: boolean;
  /** Zoomed away from fit; the chrome is compact (optional parts hidden). */
  zooming: boolean;
  hoverChrome: boolean;
  focusInChrome: boolean;
  helpOpen: boolean;
};
export type ChromeVisibilityEvent =
  | { type: 'pointer-move'; input: ViewerInput }
  | { type: 'idle-timeout' | 'tap-image' | 'reveal' | 'zoom-start' | 'zoom-end'
      | 'focus-in-chrome' | 'focus-out-chrome' | 'hover-chrome' | 'leave-chrome' | 'help-open' | 'help-close' };
/** `armIdle`: clear any pending idle timer, then start a new one only when true. */
export type ChromeVisibilityResult = { state: ChromeVisibilityState; armIdle: boolean };

type MatchMedia = (query: string) => { matches: boolean };

export const VIEWER_HINT_STORAGE_KEY = 'sokubuy.imageViewer.hints.v1';
export const VIEWER_IDLE_HIDE_MS = 2500;
export const VIEWER_HINT_DURATION_MS = 6000;
export const VIEWER_ZOOM_BADGE_MS = 1200;
export const VIEWER_ZOOM_STEP = 1.25;
export const VIEWER_THUMB_STRIP_MAX = 40;

function notImplemented(name: string): never {
  throw new Error(`not implemented: ${name}`);
}

/** 0-based index -> "3 / 9"; '' for a single image or an invalid index. */
export function formatViewerCounter(index: number, total: number): string {
  void index; void total;
  return notImplemented('formatViewerCounter');
}

/** Ratio to fit (1 = fit) -> rounded "123%"; '' when not finite or <= 0. */
export function formatZoomPercent(scale: number): string {
  void scale;
  return notImplemented('formatZoomPercent');
}

/** True when the ratio to fit differs from 1 by more than 1%. */
export function isViewerZoomed(ratio: number): boolean {
  void ratio;
  return notImplemented('isViewerZoomed');
}

/** First-run hint lines (1-3, each <= 24 chars); only gestures the viewer really supports. */
export function viewerHintText(input: ViewerInput, options?: ViewerHintOptions): string[] {
  void input; void options;
  return notImplemented('viewerHintText');
}

/** Keyboard shortcuts for the help panel (mouse input only). */
export function viewerShortcutList(options?: { mac?: boolean }): ViewerShortcut[] {
  void options;
  return notImplemented('viewerShortcutList');
}

/** Pointer gestures for the help panel, per input kind. */
export function viewerGestureList(input: ViewerInput, options?: ViewerHintOptions): ViewerShortcut[] {
  void input; void options;
  return notImplemented('viewerGestureList');
}

export function initialChromeVisibility(input: ViewerInput): ChromeVisibilityState {
  void input;
  return notImplemented('initialChromeVisibility');
}

/** Visible, mouse input, and not pinned by hover, focus or the help panel. */
export function chromeIdleEligible(state: ChromeVisibilityState): boolean {
  void state;
  return notImplemented('chromeIdleEligible');
}

/** Pure transition; never mutates `state`. */
export function nextChromeVisibility(state: ChromeVisibilityState, event: ChromeVisibilityEvent): ChromeVisibilityResult {
  void state; void event;
  return notImplemented('nextChromeVisibility');
}

/** Blank-backdrop tap priority: menu, help, reveal hidden chrome, then close. */
export function resolveBackdropTap(context: ViewerBackdropContext): ViewerBackdropAction {
  void context;
  return notImplemented('resolveBackdropTap');
}

/** Unmodified keys only (Shift allowed); Escape is always passed. */
export function resolveViewerKeyAction(key: string, options: ViewerKeyContext): ViewerKeyAction | null {
  void key; void options;
  return notImplemented('resolveViewerKeyAction');
}

/** Desktop edge-hover zone, `clamp(72px, 14% of width, 160px)` wide; null outside [0, width] or for invalid input. */
export function viewerEdgeZone(x: number, width: number): ViewerEdge | null {
  void x; void width;
  return notImplemented('viewerEdgeZone');
}

/** 'touch' for touch pointers; mouse and pen count as 'mouse'. */
export function viewerInputFromPointer(pointerType: string): ViewerInput {
  void pointerType;
  return notImplemented('viewerInputFromPointer');
}

/** Initial input from `(pointer: coarse)`; 'mouse' when matchMedia is missing or throws. */
export function resolveViewerInput(matchMedia?: MatchMedia | null): ViewerInput {
  void matchMedia;
  return notImplemented('resolveViewerInput');
}

/** Desktop thumbnails for 2..VIEWER_THUMB_STRIP_MAX images. */
export function viewerThumbStripEnabled(total: number, input: ViewerInput): boolean {
  void total; void input;
  return notImplemented('viewerThumbStripEnabled');
}

/** Show only when storage is readable and the key is unset; never throws. */
export function shouldShowFirstRunHint(storage: Pick<Storage, 'getItem'> | null): boolean {
  void storage;
  return notImplemented('shouldShowFirstRunHint');
}

/** Persist the seen flag; null storage or a throwing setItem is ignored. */
export function markFirstRunHintSeen(storage: Pick<Storage, 'setItem'> | null): void {
  void storage;
  notImplemented('markFirstRunHintSeen');
}
