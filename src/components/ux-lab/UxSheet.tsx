import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import {
  SHEET_GESTURE_EXCLUDED_SELECTOR, classifySheetDragLock, computeSheetDragVelocity, evaluateSheetDragRelease,
  fieldSheetBackdropOpacity, fieldSheetDragOffset, fieldSheetReleaseDuration, shouldIgnoreSheetGestureStart,
  type SheetDragSample, type SheetGestureTargetMeta,
} from '../../lib/ux-lab-sheet-gesture.ts';
import { useUxLabI18n } from './i18n.ts';

export interface UxSheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** `dialog`: centered card on >= 640px, bottom sheet on phones. `drawer`: always a bottom sheet. */
  variant?: 'dialog' | 'drawer';
  /** `wide`: full-height sheet on phones, large centered workspace (up to 1080px) on >= 640px. */
  size?: 'default' | 'wide';
  /** Render children directly in `.ux-sheet`; the caller then marks its own `[data-ux-sheet-scroll]` body. */
  customBody?: boolean;
}

/** Open sheets in stacking order; keyboard handling only applies to the topmost one. */
const sheetStack: symbol[] = [];
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';
const HANDLE_SELECTOR = '[data-sheet-handle], .ux-sheet-head';
const INTERACTIVE_SELECTOR = 'button, a[href], input, select, textarea, [role="button"]';
const SHEET_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SAMPLE_WINDOW_MS = 160;
const DRAG_SURFACE_STYLE: CSSProperties = { touchAction: 'none' }; // native panning never cancels handle drags

function getVisibleFocusables(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
    .filter(el => el.getClientRects().length > 0);
}

const matchesMedia = (query: string) => typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
const toElement = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

/** True inside a tab strip or an inner horizontally scrollable region of `panel`. */
function isInsideHorizontalScroller(el: Element | null, panel: HTMLElement): boolean {
  for (let node = el; node && node !== panel; node = node.parentElement) {
    if (node.getAttribute('role') === 'tablist') return true;
    if (node.scrollWidth > node.clientWidth + 2 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

function readGestureMeta(el: Element | null, panel: HTMLElement): SheetGestureTargetMeta {
  const scrollEl = panel.querySelector<HTMLElement>('[data-ux-sheet-scroll]');
  return {
    insideExcludedSelector: Boolean(el?.closest(SHEET_GESTURE_EXCLUDED_SELECTOR)),
    isRangeInput: el instanceof HTMLInputElement && el.type === 'range',
    insideHorizontalScroller: isInsideHorizontalScroller(el, panel),
    insideScrollableTextarea: el instanceof HTMLTextAreaElement && el.scrollHeight > el.clientHeight + 2 && el.scrollTop > 1,
    fromHandle: Boolean(el?.closest(HANDLE_SELECTOR)),
    bodyScrollTop: scrollEl?.scrollTop ?? 0,
  };
}

/** `originY` is where the drag engaged; offsets start there so the panel never jumps by the deadzone. */
interface SheetDrag {
  source: 'pointer' | 'touch'; id: number; startX: number; startY: number; originY: number;
  fromHandle: boolean; engaged: boolean; offset: number; height: number; samples: SheetDragSample[];
}

/**
 * Swipe-down dismiss for the bottom-sheet presentation: handle / header drag via Pointer Events (touch
 * and mouse), body pull-down via Touch Events only at scroll top. Motion is inline `translate3d` / opacity.
 */
function attachSheetSwipe(
  panel: HTMLElement, scrim: HTMLElement, isActive: () => boolean, dismissingRef: { current: boolean }, close: () => void,
): () => void {
  let drag: SheetDrag | null = null;
  let timer = 0, closeFired = false;
  const paint = (transform: string, opacity: string, timing?: string) => {
    panel.style.transition = timing ? `transform ${timing}` : 'none';
    scrim.style.transition = timing ? `opacity ${timing}` : 'none';
    panel.style.transform = transform;
    scrim.style.opacity = opacity;
  };
  const reset = () => {
    panel.style.transition = panel.style.transform = scrim.style.transition = scrim.style.opacity = '';
    delete panel.dataset.dragging;
  };
  const finishClose = () => {
    if (closeFired) return;
    closeFired = true;
    close();
    // The owner kept the sheet open (e.g. a guarded close): bring the panel back instead of stranding it.
    timer = window.setTimeout(() => {
      closeFired = dismissingRef.current = false;
      settle(false, fieldSheetReleaseDuration(panel.offsetHeight, 0, false), 0);
    }, 360);
  };
  const settle = (dismiss: boolean, durationMs: number, height: number) => {
    window.clearTimeout(timer);
    if (dismiss) dismissingRef.current = true;
    // A finished snap back drops every inline style so the stylesheet stays the source of truth.
    const done = () => { timer = 0; if (dismiss) finishClose(); else reset(); };
    if (matchesMedia('(prefers-reduced-motion: reduce)')) return done();
    panel.getBoundingClientRect(); // flush the last drag frame so the transition starts from it
    const timing = `${durationMs}ms ${SHEET_EASE}`;
    if (dismiss) paint(`translate3d(0, ${Math.max(height, 420)}px, 0)`, '0', timing);
    else paint('translate3d(0, 0, 0)', '1', timing);
    timer = window.setTimeout(done, durationMs + 24);
  };
  const begin = (target: EventTarget | null, x: number, y: number, source: SheetDrag['source'], id: number) => {
    if (drag?.engaged) return false;
    drag = null;
    if (dismissingRef.current || !isActive()) return false;
    const el = toElement(target);
    const meta = readGestureMeta(el, panel);
    // Header buttons keep their click; only the dedicated grab handle drags from any target.
    if (shouldIgnoreSheetGestureStart(meta)
      || (meta.fromHandle && el?.closest(INTERACTIVE_SELECTOR) && !el.closest('[data-sheet-handle]'))) return false;
    drag = { source, id, startX: x, startY: y, originY: y, fromHandle: meta.fromHandle, engaged: false, offset: 0, height: 0, samples: [] };
    return true;
  };
  const step = (x: number, y: number, at: number) => {
    const d = drag;
    if (!d) return;
    if (!d.engaged) {
      const dy = y - d.startY;
      const lock = classifySheetDragLock(x - d.startX, dy);
      // Horizontal intent, or a body drag that wants to scroll the content down: leave it to the browser.
      if (lock === 'horizontal' || (lock === 'vertical' && !d.fromHandle && dy <= 0)) drag = null;
      if (lock !== 'vertical' || !drag) return;
      window.clearTimeout(timer);
      Object.assign(d, { engaged: true, originY: y, height: panel.offsetHeight });
      panel.dataset.dragging = 'true';
      if (d.source === 'pointer') try { panel.setPointerCapture(d.id); } catch { /* pointer already released */ }
    }
    d.samples.push({ y, at });
    while (d.samples.length > 2 && at - d.samples[0].at > SAMPLE_WINDOW_MS) d.samples.shift();
    d.offset = fieldSheetDragOffset(y - d.originY);
    paint(`translate3d(0, ${d.offset}px, 0)`, String(fieldSheetBackdropOpacity(d.offset, d.height)));
  };
  const end = (cancelled: boolean, y: number, at: number) => {
    const d = drag;
    drag = null;
    if (!d?.engaged) return;
    delete panel.dataset.dragging;
    if (!cancelled) d.samples.push({ y, at });
    const velocity = cancelled ? 0 : computeSheetDragVelocity(d.samples);
    const result = evaluateSheetDragRelease({ offset: d.offset, velocity, height: d.height });
    // A cancelled gesture (system takeover, released mouse outside) always snaps back, never dismisses.
    if (cancelled && result.dismiss) settle(false, fieldSheetReleaseDuration(Math.abs(d.offset), 0, false), d.height);
    else settle(result.dismiss, result.durationMs, d.height);
  };
  const onPointerDown = (event: PointerEvent) => {
    if ((event.pointerType === 'mouse' && event.button !== 0) || !toElement(event.target)?.closest(HANDLE_SELECTOR)) return;
    const started = begin(event.target, event.clientX, event.clientY, 'pointer', event.pointerId);
    if (started && event.pointerType === 'mouse') event.preventDefault(); // no header text selection
  };
  const onWindowPointer = (event: PointerEvent) => {
    if (drag?.source !== 'pointer' || drag.id !== event.pointerId) return;
    const mouseReleased = event.pointerType === 'mouse' && (event.buttons & 1) === 0;
    if (event.type === 'pointermove' && !mouseReleased) step(event.clientX, event.clientY, event.timeStamp);
    else end(event.type !== 'pointerup', event.clientY, event.timeStamp);
  };
  const findTouch = (event: TouchEvent, id: number) => Array.from(event.changedTouches).find(touch => touch.identifier === id);
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    // Pointer Events own the handle / header, so header buttons keep their normal clicks.
    if (!touch || event.touches.length !== 1 || drag?.source === 'pointer'
      || toElement(event.target)?.closest(HANDLE_SELECTOR)) return;
    begin(event.target, touch.clientX, touch.clientY, 'touch', touch.identifier);
  };
  const onTouchMove = (event: TouchEvent) => {
    const d = drag;
    if (d?.source === 'pointer' && d.engaged && event.cancelable) event.preventDefault();
    const touch = d?.source === 'touch' ? findTouch(event, d.id) : undefined;
    if (!d || !touch) return;
    step(touch.clientX, touch.clientY, event.timeStamp);
    const dy = touch.clientY - d.startY;
    // Claim engaged moves; while undecided, hold back the top overscroll of a downward pull.
    const claim = drag === d && (d.engaged || (dy >= 3 && dy >= Math.abs(touch.clientX - d.startX)));
    if (claim && event.cancelable) event.preventDefault();
  };
  const onTouchEnd = (event: TouchEvent) => {
    const touch = drag?.source === 'touch' ? findTouch(event, drag.id) : undefined;
    if (touch) end(event.type === 'touchcancel', touch.clientY, event.timeStamp);
  };

  const controller = new AbortController();
  const { signal } = controller;
  panel.addEventListener('pointerdown', onPointerDown, { signal });
  for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) window.addEventListener(type, onWindowPointer, { signal });
  panel.addEventListener('touchstart', onTouchStart, { passive: true, signal });
  panel.addEventListener('touchmove', onTouchMove, { passive: false, signal });
  for (const type of ['touchend', 'touchcancel'] as const) panel.addEventListener(type, onTouchEnd, { signal });
  return () => {
    controller.abort();
    window.clearTimeout(timer);
    reset();
  };
}

/** Inline modal surface (no portal) inheriting the `.ux-lab` token scope; DOM side effects stay in effects for pure SSR. */
export function UxSheet({
  open, title, onClose, children, footer, variant = 'dialog', size = 'default', customBody = false,
}: UxSheetProps) {
  const { t } = useUxLabI18n();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  /** Set while a swipe dismiss animates out, so scrim / close button / Escape cannot close twice. */
  const dismissingRef = useRef(false);

  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const token = Symbol('ux-sheet');
    sheetStack.push(token);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const panel = panelRef.current;
    const focusableOnOpen = panel ? getVisibleFocusables(panel) : [];
    const autoTarget = panel?.querySelector<HTMLElement>('[data-autofocus]');
    const initial = (autoTarget && focusableOnOpen.includes(autoTarget) ? autoTarget : null)
      ?? focusableOnOpen.find(el => !el.hasAttribute('data-sheet-close'))
      ?? focusableOnOpen[0]
      ?? panel;
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (sheetStack[sheetStack.length - 1] !== token) return;
      if (event.key === 'Escape') {
        if (event.isComposing || event.keyCode === 229) return;
        event.stopPropagation();
        if (!dismissingRef.current) closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusables = getVisibleFocusables(panel);
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      const index = sheetStack.indexOf(token);
      if (index >= 0) sheetStack.splice(index, 1);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  useEffect(() => {
    const [panel, scrim] = [panelRef.current, scrimRef.current];
    if (!open || !panel || !scrim) return undefined;
    dismissingRef.current = false;
    const isActive = () => variant === 'drawer' || matchesMedia('(max-width: 639px)');
    return attachSheetSwipe(panel, scrim, isActive, dismissingRef, () => closeRef.current());
  }, [open, variant]);

  if (!open) return null;

  const requestClose = () => { if (!dismissingRef.current) closeRef.current(); };

  return (
    <div className="ux-sheet-root" data-variant={variant} data-size={size}>
      <div ref={scrimRef} className="ux-sheet-scrim" aria-hidden="true" onClick={requestClose} />
      <div ref={panelRef} className="ux-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="ux-sheet-handle" data-sheet-handle="" aria-hidden="true" style={DRAG_SURFACE_STYLE}>
          <span className="ux-sheet-handle-bar" />
        </div>
        <header className="ux-sheet-head" style={DRAG_SURFACE_STYLE}>
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon" data-sheet-close=""
            aria-label={t('lab.close')} onClick={requestClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {customBody ? children : <div className="ux-sheet-body" data-ux-sheet-scroll="">{children}</div>}
        {footer ? <footer className="ux-sheet-foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

export default UxSheet;
