/**
 * Soft-keyboard dismissal detection for the live-field top search bars.
 *
 * Android Chrome / WebView (back gesture, keyboard hide key) and some WKWebView builds close the
 * keyboard without blurring the focused `<input>`. The search bars stay expanded in that case, so
 * they watch `visualViewport` instead: once the keyboard was seen up while the bar held focus, the
 * viewport rebounding to (nearly) full height counts as a dismissal.
 */

export type SoftKeyboardMetrics = {
  /** Layout viewport height in CSS px (`max(clientHeight, innerHeight)`). */
  layoutHeight: number;
  /** `visualViewport.height`. */
  viewportHeight: number;
  /** `visualViewport.scale`. */
  scale: number;
};

export type SoftKeyboardWatch = { armed: boolean; dismissed: boolean };

function heightLoss({ layoutHeight, viewportHeight, scale }: SoftKeyboardMetrics): number | undefined {
  if (![layoutHeight, viewportHeight, scale].every(value => Number.isFinite(value) && value > 0)) return undefined;
  return layoutHeight - viewportHeight * scale;
}

/** The keyboard is up: it eats at least 15% (min 96px) of the layout height. Matches `useFieldViewport`. */
export function isSoftKeyboardHeightLoss(metrics: SoftKeyboardMetrics): boolean {
  const loss = heightLoss(metrics);
  return loss !== undefined && loss >= Math.max(96, metrics.layoutHeight * 0.15);
}

/** The viewport has rebounded: under 8% (min 48px) of loss, which tolerates browser chrome drift. */
export function isSoftKeyboardSettled(metrics: SoftKeyboardMetrics): boolean {
  const loss = heightLoss(metrics);
  return loss !== undefined && loss < Math.max(48, metrics.layoutHeight * 0.08);
}

/**
 * Pure step: arm while focused with the keyboard up; report a dismissal once an armed watch sees
 * the viewport settle. Losing focus disarms, because a real blur already collapsed the bar.
 */
export function nextSoftKeyboardWatch(armed: boolean, focused: boolean, metrics: SoftKeyboardMetrics): SoftKeyboardWatch {
  if (!focused) return { armed: false, dismissed: false };
  if (isSoftKeyboardHeightLoss(metrics)) return { armed: true, dismissed: false };
  if (armed && isSoftKeyboardSettled(metrics)) return { armed: false, dismissed: true };
  return { armed, dismissed: false };
}

export function readSoftKeyboardMetrics(viewport: VisualViewport): SoftKeyboardMetrics {
  return {
    layoutHeight: Math.max(document.documentElement.clientHeight, window.innerHeight),
    viewportHeight: viewport.height,
    scale: viewport.scale,
  };
}

/**
 * Calls `onDismiss` once per keyboard cycle when the soft keyboard closes while `isFocused()` holds,
 * even if the browser never fired `blur`. Returns the unsubscribe function; a no-op without
 * `visualViewport` (desktop fallbacks rely on the real `blur`).
 */
export function observeSoftKeyboardDismiss(isFocused: () => boolean, onDismiss: () => void): () => void {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport;
  if (!viewport) return () => {};
  let armed = false;
  const measure = () => {
    const step = nextSoftKeyboardWatch(armed, isFocused(), readSoftKeyboardMetrics(viewport));
    armed = step.armed;
    if (step.dismissed) onDismiss();
  };
  measure();
  viewport.addEventListener('resize', measure);
  window.addEventListener('resize', measure);
  document.addEventListener('focusin', measure);
  return () => {
    viewport.removeEventListener('resize', measure);
    window.removeEventListener('resize', measure);
    document.removeEventListener('focusin', measure);
  };
}
