export type FieldViewportBounds = { height: number; top: number };

export type FieldViewportMetrics = {
  layoutHeight: number;
  height: number;
  offsetTop: number;
  scale: number;
  editing: boolean;
};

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
