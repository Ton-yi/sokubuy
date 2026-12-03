export type FieldViewportBounds = { height: number; top: number };

export type FieldNavigationViewport = FieldViewportBounds & { width: number; scale: number };

/** Keep bottom controls at the visible viewport's pre-keyboard edge while the
 * browser animates its size and pan. A rotation or pinch starts a new baseline. */
export function fieldNavigationOcclusion(resting: FieldNavigationViewport, current: FieldNavigationViewport) {
  if (Math.abs(resting.width - current.width) > 2 || Math.abs(resting.scale - current.scale) > .01) {
    return undefined;
  }
  const loss = resting.height - current.height;
  return {
    offset: loss > 0 ? Math.max(0, Math.round(loss + resting.top - current.top)) : 0,
    covered: loss >= Math.max(96 / current.scale, resting.height * .15),
  };
}

/** Reveal the input and fit as many inline suggestions as the visible drawer allows. */
export function fieldEditorScrollDelta(input: Pick<DOMRect, 'top' | 'bottom'>, top: number, bottom: number, groupBottom = input.bottom): number {
  if (bottom <= top || input.bottom <= input.top) return 0;
  const end = Math.max(input.bottom, Math.min(groupBottom, input.top + bottom - top));
  const padding = Math.min(8, Math.max(0, (bottom - top - (end - input.top)) / 2));
  if (input.top < top + padding) {
    if (end >= bottom && input.top <= top) return 0;
    return Math.floor(input.top - top - padding);
  }
  return Math.max(0, Math.ceil(end + padding - bottom));
}

export type FieldViewportMetrics = {
  layoutHeight: number;
  height: number;
  offsetTop: number;
  scale: number;
  editing: boolean;
};

export type FieldKeyboardMetrics = Pick<FieldViewportMetrics, 'layoutHeight' | 'height' | 'scale' | 'editing'> & {
  layoutWidth: number;
  width: number;
};

/** A keyboard reduces visible height without changing the layout's width.
 * Normalize browser zoom and reject mismatched geometry during rotation. */
export function fieldKeyboardVisible(metrics: FieldKeyboardMetrics): boolean {
  const { layoutHeight, layoutWidth, height, width, scale, editing } = metrics;
  if (!editing || ![layoutHeight, layoutWidth, height, width, scale].every(value => Number.isFinite(value) && value > 0)) return false;
  if (Math.abs(layoutWidth - width * scale) > Math.max(2, layoutWidth * .02)) return false;
  return layoutHeight - height * scale >= Math.max(96, layoutHeight * .15);
}

/** Compact chat chrome uses hysteresis around 480px so height jitter during
 * keyboard animation does not flap the top bar and padding mid-transition. */
export function fieldCompactViewport(height: number, wasCompact = false): boolean {
  if (!Number.isFinite(height) || height <= 0) return false;
  return wasCompact ? height < 500 : height < 460;
}

/** Keep ordinary scrolling out of the fixed shell's position. Only a keyboard
 * or browser zoom may pan its visible viewport inside the layout viewport. */
export function fieldViewportBounds(metrics: FieldViewportMetrics): FieldViewportBounds {
  const layoutHeight = Math.max(1, Number.isFinite(metrics.layoutHeight) ? metrics.layoutHeight : 1);
  const height = Math.max(1, Number.isFinite(metrics.height) ? metrics.height : layoutHeight);
  const scale = Number.isFinite(metrics.scale) && metrics.scale > 0 ? metrics.scale : 1;
  const zoomed = Math.abs(scale - 1) > .01;
  // A few pixels of browser-toolbar movement or rounding is not a keyboard.
  const keyboard = metrics.editing && layoutHeight - height * scale >= Math.max(96, layoutHeight * .15);
  const offset = Number.isFinite(metrics.offsetTop) ? metrics.offsetTop : 0;
  const top = keyboard || zoomed ? Math.min(Math.max(0, offset), Math.max(0, layoutHeight - height)) : 0;
  return { height: Math.round(height), top: Math.round(top) };
}

const edgeClass = 'field-edge-navigation-blocked';
const fieldBackEdgeWidth = 20;
type EdgeDocument = Pick<Document, 'documentElement' | 'addEventListener' | 'removeEventListener'>;
type EdgeNavigator = Pick<Navigator, 'platform' | 'maxTouchPoints'>;

export function blockFieldEdgeNavigation(document: EdgeDocument, navigator: EdgeNavigator): () => void {
  const classes = document.documentElement.classList;
  const wasBlocked = classes.contains(edgeClass);
  const appleTouch = /^(iPhone|iPad|iPod)/.test(navigator.platform) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const listener = { capture: true, passive: false };

  function guardEdge(event: TouchEvent) {
    if (!event.cancelable || event.touches.length !== 1 || event.changedTouches.length !== 1) return;
    const { clientX } = event.changedTouches[0];
    if (clientX >= 0 && clientX < fieldBackEdgeWidth) event.preventDefault();
  }

  classes.add(edgeClass);
  // iOS can claim a navigation gesture at touchstart, before the app has
  // enough movement to classify it. Keep the fallback on the screen edge.
  if (appleTouch) document.addEventListener('touchstart', guardEdge, listener);
  return () => {
    classes.toggle(edgeClass, wasBlocked);
    if (appleTouch) document.removeEventListener('touchstart', guardEdge, listener);
  };
}

const lockClass = 'field-document-lock';
const offsets = ['--field-document-left', '--field-document-top'] as const;
type LockDocument = Pick<Document, 'documentElement' | 'body'>;
type LockWindow = Pick<Window, 'scrollX' | 'scrollY' | 'scrollTo'>;

/** The shell owns a CSS lock, independently of the sheet's inline overflow
 * lock. Removing either one cannot accidentally release the other. */
export function lockFieldDocument(document: LockDocument, window: LockWindow): () => void {
  const elements = [document.documentElement, document.body];
  const priorClasses = elements.map(element => element.classList.contains(lockClass));
  const style = document.body.style;
  const priorOffsets = offsets.map(name => ({ value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) }));
  const left = window.scrollX;
  const top = window.scrollY;
  style.setProperty(offsets[0], `${-left}px`);
  style.setProperty(offsets[1], `${-top}px`);
  elements.forEach(element => element.classList.add(lockClass));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    elements.forEach((element, index) => element.classList.toggle(lockClass, priorClasses[index]));
    offsets.forEach((name, index) => {
      const prior = priorOffsets[index];
      if (prior.value) style.setProperty(name, prior.value, prior.priority);
      else style.removeProperty(name);
    });
    window.scrollTo({ left, top, behavior: 'instant' });
  };
}
