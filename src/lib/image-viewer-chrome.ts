// Pure chrome logic for image viewer v2. Contract: docs/image-viewer-v2-ux.md.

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

const EDGE_ZONE_MIN_PX = 72;
const EDGE_ZONE_MAX_PX = 160;
const EDGE_ZONE_FRACTION = 0.14;

/** 0-based index -> "3 / 9"; '' for a single image or an invalid index. */
export function formatViewerCounter(index: number, total: number): string {
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 2 || index < 0 || index >= total) return '';
  return `${index + 1} / ${total}`;
}

/** Ratio to fit (1 = fit) -> rounded "123%"; '' when not finite or <= 0. */
export function formatZoomPercent(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return '';
  return `${Math.round(scale * 100)}%`;
}

/** True when the ratio to fit differs from 1 by more than 1%. */
export function isViewerZoomed(ratio: number): boolean {
  return Number.isFinite(ratio) && Math.abs(ratio - 1) > 0.01;
}

/** First-run hint lines (1-3, each <= 24 chars); only gestures the viewer really supports. */
export function viewerHintText(input: ViewerInput, options?: ViewerHintOptions): string[] {
  const multiple = options?.multiple ?? true;
  if (input === 'touch') {
    return ['双指张合或双击缩放', multiple ? '左右滑动切换，上下滑动关闭' : '上下滑动关闭', '轻点图片显示或隐藏按钮'];
  }
  return ['滚轮或双击缩放，放大后可拖动', multiple ? '← → 切换图片，右键复制或旋转' : '右键复制或旋转', '按 ? 查看全部快捷键'];
}

/** Keyboard shortcuts for the help panel (mouse input only). */
export function viewerShortcutList(options?: { mac?: boolean }): ViewerShortcut[] {
  return [
    { keys: ['←', '→'], label: '上一张／下一张' },
    { keys: ['+', '-'], label: '放大／缩小' },
    { keys: ['0'], label: '重置缩放' },
    { keys: ['R'], label: '顺时针旋转 90°' },
    { keys: [options?.mac ? '⌘' : 'Ctrl', 'C'], label: '复制图片' },
    { keys: ['?'], label: '打开或关闭操作说明' },
    { keys: ['Tab'], label: '显示按钮并依次切换' },
    { keys: ['Esc'], label: '关闭菜单、说明或查看器' },
  ];
}

/** Pointer gestures for the help panel, per input kind. */
export function viewerGestureList(input: ViewerInput, options?: ViewerHintOptions): ViewerShortcut[] {
  const multiple = options?.multiple ?? true;
  const list: (ViewerShortcut | false)[] = input === 'touch' ? [
    { keys: ['双指张合'], label: '缩放图片' },
    { keys: ['双击'], label: '放大 2 倍／还原' },
    { keys: ['双击后按住上下拖'], label: '连续缩放' },
    { keys: ['拖动'], label: '放大后平移' },
    multiple && { keys: ['左右滑'], label: '切换上一张／下一张' },
    { keys: ['上下滑'], label: '关闭查看器' },
    { keys: ['轻点图片'], label: '显示／隐藏按钮' },
  ] : [
    { keys: ['滚轮'], label: '以指针为中心缩放，触控板可捏合' },
    { keys: ['双击'], label: '放大 2 倍／还原' },
    { keys: ['拖动'], label: '放大后平移' },
    multiple && { keys: ['左右拖动'], label: '切换上一张／下一张' },
    { keys: ['上下拖动'], label: '关闭查看器' },
    { keys: ['右键'], label: '复制图片、复制链接或旋转' },
    { keys: ['单击图片'], label: '显示／隐藏按钮' },
  ];
  return list.filter((item): item is ViewerShortcut => Boolean(item));
}

export function initialChromeVisibility(input: ViewerInput): ChromeVisibilityState {
  return { input, visible: true, zooming: false, hoverChrome: false, focusInChrome: false, helpOpen: false };
}

const pinned = (state: ChromeVisibilityState) => state.hoverChrome || state.focusInChrome || state.helpOpen;

/** Visible, mouse input, and not pinned by hover, focus or the help panel. */
export function chromeIdleEligible(state: ChromeVisibilityState): boolean {
  return state.visible && state.input === 'mouse' && !pinned(state);
}

/** Returns `state` itself when nothing changes, so React can bail out. */
function patch(state: ChromeVisibilityState, changes: Partial<ChromeVisibilityState>): ChromeVisibilityState {
  const keys = Object.keys(changes) as (keyof ChromeVisibilityState)[];
  return keys.every(key => state[key] === changes[key]) ? state : { ...state, ...changes };
}

function transition(state: ChromeVisibilityState, event: ChromeVisibilityEvent): ChromeVisibilityState {
  switch (event.type) {
    case 'pointer-move':
      return event.input === 'mouse' ? patch(state, { input: 'mouse', visible: true }) : patch(state, { input: 'touch' });
    case 'idle-timeout':
      return chromeIdleEligible(state) ? patch(state, { visible: false }) : state;
    case 'tap-image':
      if (state.helpOpen) return patch(state, { helpOpen: false, visible: true });
      return state.visible ? patch(state, { visible: false, focusInChrome: false, hoverChrome: false }) : patch(state, { visible: true });
    case 'reveal':
      return patch(state, { visible: true });
    case 'zoom-start':
      return patch(state, pinned(state) ? { zooming: true } : { zooming: true, visible: false });
    case 'zoom-end':
      return patch(state, { zooming: false });
    case 'focus-in-chrome':
      return patch(state, { focusInChrome: true, visible: true });
    case 'focus-out-chrome':
      return patch(state, { focusInChrome: false });
    case 'hover-chrome':
      return patch(state, { hoverChrome: true, visible: true, input: 'mouse' });
    case 'leave-chrome':
      return patch(state, { hoverChrome: false });
    case 'help-open':
      return patch(state, { helpOpen: true, visible: true });
    case 'help-close':
      return patch(state, { helpOpen: false });
  }
}

/** Pure transition; never mutates `state`. */
export function nextChromeVisibility(state: ChromeVisibilityState, event: ChromeVisibilityEvent): ChromeVisibilityResult {
  const next = transition(state, event);
  return { state: next, armIdle: chromeIdleEligible(next) };
}

/** Blank-backdrop tap priority: menu, help, reveal hidden chrome, then close. */
export function resolveBackdropTap(context: ViewerBackdropContext): ViewerBackdropAction {
  if (context.menuOpen) return 'close-menu';
  if (context.helpOpen) return 'close-help';
  return context.chromeVisible ? 'close' : 'reveal-chrome';
}

/** Unmodified keys only (Shift allowed); Escape is always passed. */
export function resolveViewerKeyAction(key: string, options: ViewerKeyContext): ViewerKeyAction | null {
  switch (key) {
    case 'Escape': return options.menuOpen ? 'close-menu' : options.helpOpen ? 'close-help' : 'close';
    case '?': return 'toggle-help';
    case 'ArrowLeft': return 'previous';
    case 'ArrowRight': return 'next';
    case '+': case '=': return 'zoom-in';
    case '-': case '_': return 'zoom-out';
    case '0': return options.zoomed ? 'zoom-reset' : null;
    case 'r': case 'R': return 'rotate';
    default: return null;
  }
}

/** Desktop edge-hover zone, `clamp(72px, 14% of width, 160px)` wide; null outside [0, width] or for invalid input. */
export function viewerEdgeZone(x: number, width: number): ViewerEdge | null {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0 || x < 0 || x > width) return null;
  const zone = Math.min(EDGE_ZONE_MAX_PX, Math.max(EDGE_ZONE_MIN_PX, width * EDGE_ZONE_FRACTION));
  if (x < zone) return 'left';
  return x > width - zone ? 'right' : null;
}

/** 'touch' for touch pointers; mouse and pen count as 'mouse'. */
export function viewerInputFromPointer(pointerType: string): ViewerInput {
  return pointerType === 'touch' ? 'touch' : 'mouse';
}

/** Initial input from `(pointer: coarse)`; 'mouse' when matchMedia is missing or throws. */
export function resolveViewerInput(matchMedia?: MatchMedia | null): ViewerInput {
  if (!matchMedia) return 'mouse';
  try {
    return matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
  } catch {
    return 'mouse';
  }
}

/** Desktop thumbnails for 2..VIEWER_THUMB_STRIP_MAX images. */
export function viewerThumbStripEnabled(total: number, input: ViewerInput): boolean {
  return input === 'mouse' && total >= 2 && total <= VIEWER_THUMB_STRIP_MAX;
}

/** Show only when storage is readable and the key is unset; never throws. */
export function shouldShowFirstRunHint(storage: Pick<Storage, 'getItem'> | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(VIEWER_HINT_STORAGE_KEY) === null;
  } catch {
    return false;
  }
}

/** Persist the seen flag; null storage or a throwing setItem is ignored. */
export function markFirstRunHintSeen(storage: Pick<Storage, 'setItem'> | null): void {
  if (!storage) return;
  try {
    storage.setItem(VIEWER_HINT_STORAGE_KEY, '1');
  } catch {
    // Private mode or a full quota: the hint simply shows again next time.
  }
}
