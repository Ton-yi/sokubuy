import { fieldListDragVelocity, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';
import { mapSheetDestination, mapSheetDismissOpacity, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle, type MapSheetDestination, type MapSheetLevel, type MapSheetStops } from '../lib/field-map-sheet-motion.ts';

export type MapSheetOptions = { level: MapSheetLevel; onLevel: (level: MapSheetLevel) => void };
type Point = { y: number; at: number };

export function createMapSheetDrag(sheet: HTMLElement, options: () => MapSheetOptions, close: () => void) {
  const backdrop = sheet.parentElement!;
  const page = sheet.closest<HTMLElement>('.live-field-page');
  // These siblings resolve percentages against the same container as the sheet itself.
  function measureStop(level: MapSheetLevel) {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;inset:0 auto auto 0;width:0;height:var(--map-sheet-${level}-height);visibility:hidden;pointer-events:none`;
    backdrop.append(probe);
    return probe;
  }
  const probes = { low: measureStop('low'), middle: measureStop('middle'), high: measureStop('high') };
  function stops(): MapSheetStops {
    return { low: probes.low.getBoundingClientRect().height, middle: probes.middle.getBoundingClientRect().height,
      high: probes.high.getBoundingClientRect().height };
  }

  let frame = 0;
  let destination: { target: MapSheetDestination; changingLevel: boolean } | undefined;
  let onSettled: (() => void) | undefined;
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
    const opacity = mapSheetDismissOpacity(height, low);
    if (opacity < 1) sheet.style.opacity = String(opacity);
    else sheet.style.removeProperty('opacity');
  }
  function reset() {
    visibleHeight = undefined;
    sheet.style.removeProperty('--map-sheet-motion-height');
    sheet.style.removeProperty('--field-sheet-offset');
    sheet.style.removeProperty('opacity');
    sheet.dataset.sheetMotion = 'rest';
  }
  function settle(next: MapSheetDestination, speed = 0, opening = false, after?: () => void, immediate = false) {
    // Keep the transition's timing when a resize updates its physical destination.
    const changingLevel = !opening && next !== 'closed' && (next !== level || (destination?.target === next && destination.changingLevel));
    const anchors = stops();
    const start = opening ? 0 : visibleHeight ?? sheet.getBoundingClientRect().height;
    const target = next === 'closed' ? 0 : anchors[next];
    cancelAnimationFrame(frame);
    drag = undefined;
    onSettled = after;
    if (next !== 'closed') {
      present(next);
      level = next;
      if (next !== 'high') sheet.scrollTop = 0;
    }
    sheet.dataset.sheetMotion = next === 'closed' ? 'closing' : 'settling';
    destination = { target: next, changingLevel };
    const finish = () => {
      destination = undefined;
      page?.style.setProperty('--live-field-map-sheet-height', `${target}px`);
      if (next === 'closed') close();
      reset();
      if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
    };
    if (immediate || Math.abs(start - target) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const motion = mapSheetSettle(start, target, speed, changingLevel);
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
    if (destination) {
      // A caught animation behaves like the stop nearest the finger, not its old destination.
      const levels: MapSheetLevel[] = ['low', 'middle', 'high'];
      level = levels.reduce((near, next) => Math.abs(from - anchors[next]) < Math.abs(from - anchors[near]) ? next : near);
    }
    destination = undefined;
    onSettled = undefined;
    drag = { from, stops: anchors, last: start, velocity: 0, start, launch: 0, launchAt: start.at };
    sheet.dataset.sheetMotion = 'dragging';
  }
  function move(point: Point) {
    if (!drag) return;
    const travel = drag.start.y - point.y;
    const height = mapSheetRubberBandHeight(drag.from + travel, drag.stops.high);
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
    // Keep the touched layout mounted until release commits the next stop.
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
  let lastStops = stops();
  function resize() {
    const next = stops();
    if (next.low === lastStops.low && next.middle === lastStops.middle && next.high === lastStops.high) return;
    lastStops = next;
    if (drag) {
      const height = Math.min(visibleHeight ?? drag.from, next.high);
      drag.stops = next;
      drag.from = height - (drag.start.y - drag.last.y);
      paint(height, next.low);
    } else if (destination) settle(destination.target, 0, false, onSettled);
  }
  const observer = new ResizeObserver(resize);
  for (const probe of Object.values(probes)) observer.observe(probe);
  settle(level, 0, true);
  return {
    begin, move, release,
    settle: (next: MapSheetDestination, after?: () => void) => settle(next, 0, false, after),
    sync(next: MapSheetLevel) { if (next !== displayedLevel) settle(next); },
    cancel: () => settle(level),
    suspend() {
      if (drag || destination) settle(destination?.target ?? level, 0, false, onSettled, true);
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const probe of Object.values(probes)) probe.remove();
      reset();
      delete sheet.dataset.sheetMotion;
    },
  };
}
