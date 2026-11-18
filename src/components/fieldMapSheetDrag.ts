import { fieldListDragVelocity, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';
import { mapSheetDestination, mapSheetLaunchSpeed, mapSheetSettle, type MapSheetDestination, type MapSheetLevel, type MapSheetStops } from '../lib/field-map-sheet-motion.ts';

export type MapSheetOptions = { level: MapSheetLevel; onLevel: (level: MapSheetLevel) => void };
type Point = { y: number; at: number };

export function createMapSheetDrag(sheet: HTMLElement, options: () => MapSheetOptions, close: () => void) {
  const backdrop = sheet.parentElement!;
  const page = sheet.closest<HTMLElement>('.live-field-page');
  // Resolve the same CSS length as the resting low layout, including the screen's safe-area inset.
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;inset:0 auto auto 0;visibility:hidden;pointer-events:none;width:0;height:var(--map-sheet-low-height,160px);overflow:hidden';
  sheet.append(probe);
  function stops(): MapSheetStops {
    const box = getComputedStyle(backdrop);
    const middle = backdrop.clientHeight * .4;
    return { low: Math.min(middle - 1, probe.getBoundingClientRect().height), middle,
      high: backdrop.clientHeight - parseFloat(box.paddingTop) - parseFloat(box.paddingBottom) };
  }

  let frame = 0;
  let destination: MapSheetDestination | undefined;
  let onSettled: (() => void) | undefined;
  let heldTarget: MapSheetDestination | undefined;
  let level = options().level;
  let displayedLevel = level;
  let visibleHeight: number | undefined;
  let drag: { from: number; stops: MapSheetStops; last: Point; velocity: number; start: Point; launch: number; launchAt: number } | undefined;

  function present(next: MapSheetLevel) {
    if (displayedLevel === next) return;
    displayedLevel = next;
    options().onLevel(next);
  }
  function paint(height: number, low: number) {
    visibleHeight = height;
    page?.style.setProperty('--live-field-map-sheet-height', `${height}px`);
    // Below low the whole card leaves the screen with the finger; its controls keep their sizes.
    sheet.style.setProperty('--map-sheet-motion-height', `${Math.max(low, height)}px`);
    sheet.style.setProperty('--field-sheet-offset', `${Math.max(0, low - height)}px`);
  }
  function reset() {
    visibleHeight = undefined;
    sheet.style.removeProperty('--map-sheet-motion-height');
    sheet.style.removeProperty('--field-sheet-offset');
    sheet.dataset.sheetMotion = 'rest';
  }
  function settle(next: MapSheetDestination, speed = 0, opening = false, after?: () => void) {
    const anchors = stops();
    const start = opening ? 0 : visibleHeight ?? sheet.getBoundingClientRect().height;
    const target = next === 'closed' ? 0 : anchors[next];
    cancelAnimationFrame(frame);
    drag = undefined;
    heldTarget = undefined;
    onSettled = after;
    if (next !== 'closed') {
      present(next);
      level = next;
      if (next === 'low') sheet.scrollTop = 0;
    }
    sheet.dataset.sheetMotion = next === 'closed' ? 'closing' : 'settling';
    destination = next;
    const finish = () => {
      destination = undefined;
      page?.style.setProperty('--live-field-map-sheet-height', `${target}px`);
      if (next === 'closed') close();
      reset();
      if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
    };
    if (Math.abs(start - target) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const motion = mapSheetSettle(start, target, speed);
    const began = performance.now();
    paint(start, anchors.low);
    const tick = (now: number) => {
      const elapsed = now - began;
      if (elapsed >= motion.duration) { finish(); return; }
      paint(motion.heightAt(elapsed), anchors.low);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function begin(start: Point) {
    cancelAnimationFrame(frame);
    const from = visibleHeight ?? sheet.getBoundingClientRect().height;
    const anchors = stops();
    if (heldTarget) {
      // A caught animation behaves like the stop nearest the finger, not its old destination.
      const levels: MapSheetLevel[] = ['low', 'middle', 'high'];
      level = levels.reduce((near, next) => Math.abs(from - anchors[next]) < Math.abs(from - anchors[near]) ? next : near);
    }
    destination = undefined;
    heldTarget = undefined;
    onSettled = undefined;
    drag = { from, stops: anchors, last: start, velocity: 0, start, launch: 0, launchAt: start.at };
    sheet.dataset.sheetMotion = 'dragging';
  }
  function move(point: Point) {
    if (!drag) return;
    const travel = drag.start.y - point.y;
    const height = Math.min(drag.stops.high, Math.max(0, drag.from + travel));
    if (point.at > drag.last.at) {
      const dt = point.at - drag.last.at;
      const delta = drag.last.y - point.y;
      // Seed from the first deliberate stroke. Later samples smooth jitter and discard a stale launch after a pause.
      drag.velocity = drag.last === drag.start && dt < 90
        ? delta / Math.max(14, dt) : fieldListDragVelocity(drag.velocity, delta, dt);
      if (dt >= 52 || (drag.launch * delta < 0 && Math.abs(delta) >= 3)) drag.launch = 0;
      if (point.at - drag.start.at <= 80 && Math.abs(travel) >= 18 && Math.abs(drag.velocity) > Math.abs(drag.launch)) {
        drag.launch = drag.velocity;
        drag.launchAt = point.at;
      }
      drag.last = point;
    }
    if (level === 'low') present(height > drag.stops.low + 12 ? 'middle' : 'low');
    paint(height, drag.stops.low);
  }
  function release(point: Point) {
    if (!drag) return;
    if (point.y !== drag.last.y) move(point);
    const idle = point.at - drag.last.at;
    const speed = fieldListReleaseVelocity(drag.velocity, idle);
    const launch = mapSheetLaunchSpeed(drag.launch, point.at - drag.launchAt, idle, speed);
    const next = mapSheetDestination(level, drag.stops, visibleHeight ?? drag.from, drag.start.y - point.y, speed, launch);
    settle(next, speed);
  }
  let lastWidth = backdrop.clientWidth;
  let lastHeight = backdrop.clientHeight;
  function resize() {
    if (backdrop.clientWidth === lastWidth && backdrop.clientHeight === lastHeight) return;
    lastWidth = backdrop.clientWidth;
    lastHeight = backdrop.clientHeight;
    if (drag) {
      const height = visibleHeight ?? drag.from;
      drag.stops = stops();
      drag.from = height - (drag.start.y - drag.last.y);
      paint(Math.min(height, drag.stops.high), drag.stops.low);
    } else if (destination) settle(destination, 0, false, onSettled);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(backdrop);
  settle(level, 0, true);
  return {
    begin, move, release,
    settle: (next: MapSheetDestination, after?: () => void) => settle(next, 0, false, after),
    sync(next: MapSheetLevel) { if (next !== displayedLevel) settle(next); },
    hold() {
      if (!destination) return;
      heldTarget = destination;
      destination = undefined;
      cancelAnimationFrame(frame);
    },
    resume() { if (heldTarget) settle(heldTarget, 0, false, onSettled); },
    cancel: () => settle(level),
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      probe.remove();
      reset();
      delete sheet.dataset.sheetMotion;
    },
  };
}
