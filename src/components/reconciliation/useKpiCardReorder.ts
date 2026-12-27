import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { elastic, trackPointer } from './KpiSlotMenu.tsx';

const HOLD_MS = 260;
const HOLD_SLOP = 8;
const GLIDE = { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
/** A released card; matches the resting transition of .rv2-kpi-layer. */
const SETTLE = { ...GLIDE, duration: 280 };
const LANDED = { scale: '1', boxShadow: 'none', zIndex: 2 };

const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const buzz = (ms: number) => { try { navigator.vibrate?.(ms); } catch { /* Haptics are optional. */ } };
/** Keeps text selection and native drag-and-drop out of a gesture, from the press to the release. */
const blockNative = (event: Event) => event.preventDefault();

export type KeyTrail = { signature: string; keys: readonly string[]; before: readonly string[] };

/** Remembers the previous order, which tells a moved metric from a newly picked one. */
export function useKeyTrail(keys: readonly string[]): KeyTrail {
  const signature = keys.join('\n');
  const [trail, setTrail] = useState<KeyTrail>({ signature, keys, before: [] });
  if (trail.signature !== signature) setTrail({ signature, keys, before: trail.keys });
  return trail;
}

type Corner = { left: number; top: number };
/** `hit` is the whole slot. The corner and width leave out its hairline border: that is where the face rests. */
type SlotRect = Corner & { hit: DOMRect; width: number; face: HTMLElement };
/** `to` is -1 while the pointer is over no other card. `shifts` holds the --rv2-shift-* values of the cards making room. */
export type CardDrag = { from: number; to: number; shifts: readonly (CSSProperties | undefined)[] };
/** The released card's look, and where every metric was on screen: no card restarts from a slot it had already left. */
type CardDrop = { key: string; look: Keyframe; spots: ReadonlyMap<string, Corner> };

/** Only the faces are ever translated, so the slots always measure as their resting places. */
function measureStrip(strip: Element) {
  const slots = [...strip.children].map((card): SlotRect => {
    const hit = card.getBoundingClientRect();
    const face = card.querySelector<HTMLElement>('.rv2-kpi-layer--next')!;
    return { hit, face, left: hit.left + card.clientLeft, top: hit.top + card.clientTop, width: hit.width - card.clientLeft };
  });
  return { frame: strip.getBoundingClientRect(), slots };
}

/** The cards between the lifted one and its target each step one slot towards the gap it left. */
function shiftsFor(slots: readonly SlotRect[], from: number, to: number): CardDrag['shifts'] {
  return slots.map((slot, index) => {
    const step = to < 0 ? 0 : index > from && index <= to ? -1 : index < from && index >= to ? 1 : 0;
    const { left, top, width } = slots[index + step]!;
    return step === 0 ? undefined : { '--rv2-shift-x': `${left - slot.left}px`, '--rv2-shift-y': `${top - slot.top}px`, '--rv2-shift-w': `${width}px` } as CSSProperties;
  });
}

/** Long-press reordering on the cards: hold, lift, neighbours make room, settle. */
export function useCardReorder(stripRef: RefObject<HTMLDivElement | null>, trail: KeyTrail, onReorder?: (from: number, to: number) => void) {
  const [holdingIndex, setHoldingIndex] = useState<number | null>(null);
  const [drag, setDrag] = useState<CardDrag | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  /** Slot positions cached at lift; null means that no card is lifted. */
  const rectsRef = useRef<ReturnType<typeof measureStrip> | null>(null);
  const dropRef = useRef<CardDrop | null>(null);
  const enabled = onReorder !== undefined && trail.keys.length > 1;

  /** Unmounting, or a list that changed under the pointer, drops the drag before paint/scroll clamping. */
  useLayoutEffect(() => () => stopRef.current?.(), [trail, enabled]);
  /** The new order commits together with the end of the drag, so a drop is spent (or was refused) once that is on screen. */
  useEffect(() => { dropRef.current = null; }, [drag]);

  /** Browsers only let a page hold back touch scrolling when this listener exists before the touch starts. */
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !enabled) return;
    const holdScroll = (event: TouchEvent) => { if (rectsRef.current && event.cancelable) event.preventDefault(); };
    strip.addEventListener('touchmove', holdScroll, { passive: false });
    return () => strip.removeEventListener('touchmove', holdScroll);
  }, [stripRef, enabled]);

  /** Metrics that changed slot glide over from the old one. After a drop only the released card still has a way to go. */
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || trail.before.length !== trail.keys.length || strip.children.length !== trail.keys.length || prefersStill()) return;
    const drop = dropRef.current;
    const { slots } = measureStrip(strip);
    trail.keys.forEach((key, index) => {
      const origin = trail.before.indexOf(key);
      if (origin < 0 || origin === index) return;
      const home = slots[index]!;
      const start = drop?.spots.get(key) ?? slots[origin]!;
      const [x, y] = [start.left - home.left, start.top - home.top];
      const look = drop?.key === key ? drop.look : undefined;
      // Neighbours that already made room are home; one caught mid-glide finishes the rest of its way.
      if (!look && Math.hypot(x, y) < 0.5) return;
      home.face.animate?.([{ translate: `${x}px ${y}px`, ...look }, { translate: '0px 0px', ...(look && LANDED) }], drop ? SETTLE : GLIDE);
    });
  }, [stripRef, trail]);

  const beginHold = (event: ReactPointerEvent<HTMLDivElement>, from: number) => {
    const card = event.currentTarget;
    const strip = stripRef.current;
    if (!enabled || !strip || !event.isPrimary || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('.rv2-kpi-tools')) return;
    stopRef.current?.();
    // Attached during the press, as a selection can start before React commits the hold. The press keeps its default, so a swipe still scrolls.
    document.addEventListener('selectstart', blockNative, true);
    document.addEventListener('dragstart', blockNative, true);
    // Selected text would be dragged instead of the card. A caret in a focused field stays: this press may turn out to be a scroll.
    if (!window.getSelection()?.isCollapsed) window.getSelection()?.removeAllRanges();
    const { pointerId } = event;
    let startX = event.clientX;
    let startY = event.clientY;
    const slotCount = strip.children.length;
    const offset = { x: 0, y: 0 };
    let to = -1;
    const measure = () => {
      if (strip.children.length !== slotCount) return;
      const prevHome = rectsRef.current?.slots[from];
      const next = measureStrip(strip);
      const nextHome = next.slots[from];
      if (prevHome && nextHome) {
        startX += nextHome.left - prevHome.left;
        startY += nextHome.top - prevHome.top;
      }
      rectsRef.current = next;
    };
    const timer = window.setTimeout(() => {
      try { card.setPointerCapture(pointerId); } catch { stopRef.current?.(); return; }
      measure();
      // The cache holds for the whole drag; only a scroll moves the slots under the pointer.
      window.addEventListener('scroll', measure, true);
      window.getSelection()?.removeAllRanges();
      buzz(10);
      setHoldingIndex(null);
      setDrag({ from, to, shifts: [] });
    }, HOLD_MS);
    setHoldingIndex(from);
    stopRef.current = trackPointer(pointerId, {
      engaged: () => rectsRef.current !== null,
      move: ({ clientX, clientY }) => {
        const [dx, dy] = [clientX - startX, clientY - startY];
        const rects = rectsRef.current;
        // Moving before the hold completes is a scroll or a stray drag, so the gesture bows out.
        if (!rects && Math.hypot(dx, dy) > HOLD_SLOP) stopRef.current?.();
        if (!rects) return;
        const { frame, slots } = rects;
        const homeSlot = slots[from];
        if (!homeSlot) return;
        const home = homeSlot.hit;
        offset.x = elastic(dx, frame.left - home.left, frame.right - home.right);
        offset.y = elastic(dy, frame.top - home.top, frame.bottom - home.bottom);
        card.style.setProperty('--rv2-drag-x', `${offset.x}px`);
        card.style.setProperty('--rv2-drag-y', `${offset.y}px`);
        // Tested against the resting slots, so a neighbour gliding away never changes the answer.
        const over = slots.findIndex(({ hit }, index) => index !== from
          && clientX >= hit.left && clientX < hit.right && clientY >= hit.top && clientY < hit.bottom);
        if (over === to) return;
        to = over;
        if (to >= 0) buzz(4);
        setDrag({ from, to, shifts: shiftsFor(slots, from, to) });
      },
      end: committed => {
        window.clearTimeout(timer);
        window.removeEventListener('scroll', measure, true);
        document.removeEventListener('selectstart', blockNative, true);
        document.removeEventListener('dragstart', blockNative, true);
        stopRef.current = null;
        setHoldingIndex(null);
        const slots = rectsRef.current?.slots;
        rectsRef.current = null;
        if (!slots) return;
        const home = slots[from];
        const landed = Boolean(home && committed && to >= 0);
        if (landed && home) {
          // Read before the reset, while every face is where the user sees it. The lifted one is scaled, so its own rect would be off.
          const { scale, boxShadow } = window.getComputedStyle(home.face);
          const lead = { left: home.left + offset.x, top: home.top + offset.y };
          const spots = slots.map(({ face }, index): [string, Corner] => [trail.keys[index]!, index === from ? lead : face.getBoundingClientRect()]);
          dropRef.current = { key: trail.keys[from]!, look: { scale, boxShadow, zIndex: 2 }, spots: new Map(spots) };
        }
        card.style.removeProperty('--rv2-drag-x');
        card.style.removeProperty('--rv2-drag-y');
        setDrag(null);
        if (landed) {
          onReorder?.(from, to);
        } else if (home && !prefersStill()) {
          home.face.animate?.({ zIndex: [2, 2] }, SETTLE); // CSS springs the card back; this keeps it on top meanwhile.
        }
      },
    });
  };

  return { drag, holdingIndex, beginHold: enabled ? beginHold : undefined };
}
