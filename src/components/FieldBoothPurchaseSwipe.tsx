import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ChevronRight } from 'lucide-react';
import {
  PURCHASE_SWIPE_AFTER_ACTION_CLOSE_MS, PURCHASE_SWIPE_FACE_PEEK_PX, PURCHASE_SWIPE_RAIL_RETAIN_MS,
  purchaseDeferLiftDelta, purchaseDeferLiftDurationMs, purchaseDeferLiftOffsetY,
  purchaseSwipeOffset, purchaseSwipeRailWidth, purchaseSwipeSettleDurationMs, resolvePurchaseSwipeRelease,
} from '../lib/field-drawer-gestures.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { useFieldV090Wave4Messages } from '../i18n/field-v090-wave4.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './field-booth-purchase-swipe.css';

type FieldBoothPurchaseSwipeProps = {
  boothKey: string;
  /** The compact deferral controls. A function receives a callback that closes the rail shortly after an action. */
  deferPanel: ReactNode | ((close: () => void) => ReactNode);
  /** Changes whenever this booth's deferral changes, so a saved action closes the rail. */
  deferRevisionKey?: string;
  editorOpen?: boolean;
  /** The `.booth-purchase-summary` element. */
  children: ReactNode;
};

type Drag = {
  startY: number;
  startedAt: number;
  /** Filled in on release; the rail resolver needs them next to the horizontal travel. */
  y: number;
  durationMs: number;
  width: number;
  pos: number;
  armed: boolean;
  moved: boolean;
  ended: boolean;
};

/** Lives as long as the rail. `distance` is 0 unless the low map strip has to rise to fit the rail. */
type Lift = { sheet: HTMLElement | null; distance: number };

const textControls = 'input, select, textarea, [contenteditable]';
const railControls = `${textControls}, label, a, .field-deferral-recipient-list`;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sheetIsMoving = (sheet: HTMLElement | null) => ['dragging', 'settling', 'closing'].includes(sheet?.dataset.sheetMotion ?? '');

/** Buttons are fine to start from: a tap stays a native click and a claimed drag suppresses it. */
function canDragTarget(target: EventTarget, slide: HTMLElement, open: boolean): boolean {
  if (!(target instanceof Element) || !slide.contains(target)) return false;
  if (!open) return Boolean(target.closest('.booth-purchase-face')) && !target.closest(textControls);
  if (target.closest(railControls)) return false;
  // The open face is inert, so a press on its visible strip can land on the slide itself.
  if (target === slide || target.closest('.booth-purchase-face, .booth-purchase-collapse')) return true;
  if (!target.closest('.booth-purchase-rail')) return false;
  // The time wheel scrolls natively on the vertical axis; horizontal drift may still close the rail.
  return Boolean(target.closest('.field-wheel')) || !target.closest('[role="listbox"], .field-deferral-wheel');
}

/** Swiping the whole purchase card left uncovers the deferral rail behind it. */
export default function FieldBoothPurchaseSwipe({
  boothKey, deferPanel, deferRevisionKey, editorOpen = false, children,
}: FieldBoothPurchaseSwipeProps) {
  const { t: deep } = useFieldDeepMessages();
  const { t: wave4 } = useFieldV090Wave4Messages();
  const railId = `${useId()}-purchase-rail`;
  const [open, setOpen] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const [railMounted, setRailMounted] = useState(false);
  const [lifting, setLifting] = useState(false);
  const slideRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  const drag = useRef<Drag | null>(null);
  const lift = useRef<Lift | null>(null);
  const retainTimer = useRef<number | undefined>(undefined);
  const actionTimer = useRef<number | undefined>(undefined);
  const revision = useRef({ boothKey, deferRevisionKey });

  function writeLift(y: number, durationMs = 0) {
    const sheet = lift.current?.sheet;
    if (!sheet || reducedMotion()) return;
    sheet.style.setProperty('--purchase-lift-ms', `${durationMs}ms`);
    sheet.style.setProperty('--purchase-lift-y', `${y.toFixed(2)}px`);
  }

  function endLift() {
    const sheet = lift.current?.sheet;
    lift.current = null;
    sheet?.style.removeProperty('--purchase-lift-y');
    sheet?.style.removeProperty('--purchase-lift-ms');
  }

  function mountRail() {
    window.clearTimeout(retainTimer.current);
    const face = faceRef.current;
    if (!lift.current && face) {
      // Measured once, before the face grows. A drag that interrupts a closing rail must not take the grown height for it.
      const sheet = face.closest<HTMLElement>('.field-sheet[data-map-level="low"]');
      const distance = sheet ? purchaseDeferLiftDelta(face.getBoundingClientRect().height) : 0;
      lift.current = { sheet: distance > 0 ? sheet : null, distance };
      if (distance > 0) {
        // The sheet grows by this distance as the rail mounts, so it starts pushed down by the same amount.
        writeLift(distance);
        setLifting(true);
      }
    }
    setRailMounted(true);
  }

  function unmountRail() {
    window.clearTimeout(retainTimer.current);
    endLift();
    setRailMounted(false);
    setLifting(false);
  }

  /** Ends everything at once, without waiting for the closing motion. */
  function reset() {
    window.clearTimeout(actionTimer.current);
    drag.current = null;
    openRef.current = false;
    unmountRail();
    setOpen(false);
    setSwiping(false);
  }

  function settle(next: boolean, { width, pos }: Pick<Drag, 'width' | 'pos'>, velocityX = 0) {
    window.clearTimeout(retainTimer.current);
    if (next) mountRail();
    const remaining = next ? Math.max(0, width - Math.abs(pos)) : Math.abs(pos);
    slideRef.current?.style.setProperty('--purchase-settle-ms', `${purchaseSwipeSettleDurationMs(remaining, velocityX)}ms`);
    const distance = lift.current?.distance ?? 0;
    writeLift(next ? 0 : distance, purchaseDeferLiftDurationMs(distance));
    openRef.current = next;
    setOpen(next);
    // Flushed together with the sheet variables, otherwise the strip could jump for one frame.
    if (!next) retainTimer.current = window.setTimeout(() => flushSync(unmountRail), reducedMotion() ? 0 : PURCHASE_SWIPE_RAIL_RETAIN_MS);
  }

  function close(restoreFocus = false) {
    window.clearTimeout(actionTimer.current);
    if (!openRef.current) return;
    const width = purchaseSwipeRailWidth(slideRef.current?.clientWidth ?? 0);
    settle(false, { width, pos: -width });
    if (restoreFocus) requestAnimationFrame(() => {
      slideRef.current?.querySelector<HTMLElement>('[data-field-purchase-note]')?.focus({ preventScroll: true });
    });
  }

  function scheduleActionClose() {
    window.clearTimeout(actionTimer.current);
    actionTimer.current = window.setTimeout(() => close(false), PURCHASE_SWIPE_AFTER_ACTION_CLOSE_MS);
  }

  function handleOffset(dx: number) {
    const slide = slideRef.current;
    const active = drag.current;
    if (!slide || !active) return;
    active.ended = dx === 0;
    if (dx === 0) {
      // useFieldGesture also reports 0 right before onSwipeRelease. Settle back here; the release may still override it.
      if (!active.moved) return;
      setSwiping(false);
      settle(openRef.current, active);
      return;
    }
    if (!active.moved) {
      if (sheetIsMoving(slide.closest<HTMLElement>('.field-sheet'))) { drag.current = null; return; }
      window.clearTimeout(actionTimer.current);
      active.moved = true;
      active.width = purchaseSwipeRailWidth(slide.clientWidth);
    }
    const next = purchaseSwipeOffset(openRef.current, dx, active.width);
    if (next.shouldMountRail) mountRail();
    slide.style.setProperty('--purchase-live-x', `${next.pos.toFixed(2)}px`);
    slide.style.setProperty('--purchase-progress', next.progress.toFixed(3));
    writeLift(purchaseDeferLiftOffsetY(lift.current?.distance ?? 0, next.progress));
    if (next.armed && !active.armed) {
      try { navigator.vibrate?.(8); } catch { /* Haptics are optional. */ }
    }
    active.armed = next.armed;
    active.pos = next.pos;
    setSwiping(true);
  }

  function handleRelease({ x, velocityX }: { x: number; velocityX: number }) {
    const active = drag.current;
    drag.current = null;
    if (!active?.ended || !active.moved) return;
    const action = resolvePurchaseSwipeRelease(openRef.current, { x, y: active.y, durationMs: active.durationMs, velocityX }, true, active.width);
    settle(action ? action === 'open' : openRef.current, active, velocityX);
  }

  const gesture = useFieldGesture({
    retainNativeClick: true, disabled: editorOpen, scope: boothKey,
    onSwipe: () => {}, onOffset: handleOffset, onSwipeRelease: handleRelease,
  });

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (!event.isPrimary || !canDragTarget(event.target, event.currentTarget, openRef.current)) return;
    drag.current = { startY: event.clientY, startedAt: event.timeStamp, y: 0, durationMs: 0, width: 0, pos: 0, armed: false, moved: false, ended: false };
    gesture.onPointerDown?.(event);
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLElement>) {
    const active = drag.current;
    if (active) {
      active.y = event.clientY - active.startY;
      active.durationMs = event.timeStamp - active.startedAt;
    }
    gesture.onPointerUp?.(event);
  }

  // Another booth or an opened editor starts from a closed card. Layout effects run before paint, so nothing flashes.
  useLayoutEffect(() => { reset(); }, [boothKey, editorOpen]);

  useLayoutEffect(() => () => {
    window.clearTimeout(retainTimer.current);
    window.clearTimeout(actionTimer.current);
    endLift();
  }, []);

  useEffect(() => {
    const previous = revision.current;
    revision.current = { boothKey, deferRevisionKey };
    if (openRef.current && previous.boothKey === boothKey && previous.deferRevisionKey !== deferRevisionKey) scheduleActionClose();
  }, [boothKey, deferRevisionKey]);

  // The sheet owns vertical motion. Once it moves or changes its stop, a raised strip would measure wrong.
  useLayoutEffect(() => {
    const sheet = railMounted ? slideRef.current?.closest<HTMLElement>('.field-sheet') : null;
    if (!sheet) return;
    const level = sheet.dataset.mapLevel;
    const observer = new MutationObserver(() => {
      if (sheet.dataset.mapLevel !== level || sheetIsMoving(sheet)) flushSync(reset);
    });
    observer.observe(sheet, { attributes: true, attributeFilter: ['data-sheet-motion', 'data-map-level'] });
    return () => observer.disconnect();
  }, [railMounted]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || slideRef.current?.contains(target) || target.closest('.field-deferral-sheet-dialog')) return;
      // The press itself goes through, so one tap closes the rail and still reaches what was tapped.
      close(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [open]);

  return <div ref={slideRef} className="booth-purchase-slide" data-no-swipe="" data-rail={railMounted ? 'true' : undefined}
    data-swipe-open={open ? 'true' : 'false'} data-swiping={swiping ? 'true' : undefined} data-lift={lifting ? 'true' : undefined}
    style={{ '--purchase-face-peek': `${PURCHASE_SWIPE_FACE_PEEK_PX}px` } as CSSProperties}
    onPointerDownCapture={handlePointerDown}
    onPointerMoveCapture={gesture.onPointerMove}
    onPointerUpCapture={handlePointerUp}
    onPointerCancelCapture={gesture.onPointerCancel}
    onLostPointerCaptureCapture={event => { if (event.target === event.currentTarget) gesture.onLostPointerCapture?.(event); }}
    onKeyDown={event => {
      // Keys pressed inside the portaled deferral list also bubble here through the React tree.
      if (event.key !== 'Escape' || !open || !event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }}>
    {railMounted && <div className="booth-purchase-rail" id={railId} role="group" aria-label={wave4('deferralDrawerRailAria')}
      aria-hidden={!open} inert={!open}>
      {typeof deferPanel === 'function' ? deferPanel(scheduleActionClose) : deferPanel}
    </div>}
    <div ref={faceRef} className="booth-purchase-face" inert={open}>{children}</div>
    {railMounted && <button type="button" className="booth-purchase-collapse" aria-label={deep('cardCollapseSwipeAria')} aria-controls={railId}
      tabIndex={open ? 0 : -1} aria-hidden={!open}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); close(true); }}>
      <ChevronRight size={20} aria-hidden="true" />
    </button>}
  </div>;
}
