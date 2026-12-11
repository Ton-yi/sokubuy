import assert from 'node:assert/strict';
import { act, createElement, type ComponentProps, type PointerEvent, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { defaultMapLabelStyle, layoutMapBoothLabels } from '../src/domain/map-label-style.ts';
import type { EventMapSnapshot } from '../src/domain/types.ts';
import { fieldJoinedBooths } from '../src/lib/field-joined-booths.ts';
import { selectVisibleBoothLabels } from '../src/lib/map-label-culling.ts';

const test = (globalThis as { test?: typeof import('node:test').test }).test ?? (await import('node:test')).test;
const numbering = { format: 'hyphenated', numberWidth: 2 } as const;
const map: EventMapSnapshot = {
  id: 'map', eventId: 'event', hallId: 'hall', name: 'Hall', templateId: 'template', templateVersionId: 'v1',
  createdAt: '2026-12-12T00:00:00Z', numbering, labelStyle: { ...defaultMapLabelStyle, mode: 'split' },
  units: generateBoothUnits(Array.from({ length: 2650 }, (_, i) => {
    const row = Math.floor(i / 50);
    return {
      id: 'cell-' + i, prefix: String.fromCharCode(65 + Math.floor(row / 26), 65 + row % 26), number: 1 + i % 50,
      split: 'double', splitDirection: i % 11 === 0 ? 'diagonal' : 'vertical',
      geometry: { x: (i % 50 + .05) / 50, y: (row + .05) / 53, width: .9 / 50, height: .9 / 53 },
    };
  }), numbering),
};
const first = map.units[0], second = map.units[1], last = map.units[5299];
const joinedCode = first.code + 'b';
const joinedBooths = fieldJoinedBooths(map, [{
  eventMapId: map.id, eventBoothId: first.id, boothCode: joinedCode, joinedBoothIds: [first.id, second.id],
}]);
const canvas = { width: 1000, height: 1000 };
const overview = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
const top = { ...overview, maxX: 100, maxY: 5000 / 53 };
const bottom = { ...overview, minX: 900, minY: 48000 / 53 };
const tone = () => 'empty';
const noTasks = () => 0;
type Canvas = typeof import('../src/components/FieldMapCanvas.tsx').default;
type Viewport = typeof import('../src/components/FieldMapViewport.tsx').default;

async function withMapModules(run: (canvas: Canvas, viewport: Viewport) => void | Promise<void>) {
  const server = await createServer({
    configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const field = await server.ssrLoadModule('/src/components/FieldMapCanvas.tsx');
    const viewport = await server.ssrLoadModule('/src/components/FieldMapViewport.tsx');
    await run(field.default, viewport.default);
  } finally {
    await server.close();
  }
}

function draw(Canvas: Canvas, props: Partial<ComponentProps<Canvas>> = {}) {
  return renderToStaticMarkup(createElement(Canvas, {
    map, published: true, zoom: 12, labelScale: 12, tone, requestCount: noTasks, open() {}, viewportBounds: top, ...props,
  }));
}

const groups = (svg: string) => new Map(Array.from(svg.matchAll(/<g [^>]*?data-field-booth="([^"]+)"[^>]*>/g), match => [match[1], match[0]]));
const labels = (svg: string) => new Set(Array.from(svg.matchAll(/<text [^>]*>([^<]+)<\/text>/g), match => match[1]));

function inert(tag: string | undefined) {
  assert.ok(tag, 'visible geometry missing');
  assert.match(tag, /pointer-events="none"/);
  assert.doesNotMatch(tag, /role="button"|tabindex=|aria-label=/i);
}

test('5,300 booths: empty geometry and readable numbers follow the viewport, while task/route/highlight pins stay mounted', () =>
  withMapModules(Canvas => {
    assert.equal(map.units.length, 5300);
    for (const tasks of [false, true]) {
      for (const viewportBounds of [top, bottom]) {
        const pinned = tasks ? new Set([map.units[2400].code, map.units[3000].code, map.units[4000].code]) : new Set<string>();
        const svg = draw(Canvas, {
          viewportBounds,
          requestCount: code => Number(tasks && code === map.units[2400].code),
          highlight: code => tasks && code === map.units[3000].code ? '#ffcc66' : undefined,
          route: tasks ? { stops: [{ boothCode: map.units[4000].code }] } : undefined,
        });
        assert.equal(svg.includes('field-booth-empty-grid'), false, 'global grid still present');
        const visible = map.units.filter(({ hitArea: a }) => a.x * 1000 < viewportBounds.maxX && (a.x + a.width) * 1000 > viewportBounds.minX
          && a.y * 1000 < viewportBounds.maxY && (a.y + a.height) * 1000 > viewportBounds.minY);
        const tags = groups(svg);
        assert.deepEqual(new Set(tags.keys()), new Set([...visible.map(unit => unit.code), ...pinned]));
        const text = labels(svg);
        for (const unit of visible) {
          inert(tags.get(unit.code));
          assert.ok(text.has(unit.code), 'missing readable label ' + unit.code);
        }
        assert.ok(!text.has(viewportBounds === top ? last.code : first.code));
        assert.match(svg, /<polygon /);
        assert.match(svg, /<rect [^>]*data-field-shape/);
        if (tasks) {
          assert.match(tags.get(map.units[2400].code)!, /role="button"/);
          inert(tags.get(map.units[3000].code));
          inert(tags.get(map.units[4000].code));
        }
      }
    }
    const distant = draw(Canvas, { viewportBounds: overview, labelScale: .12, zoom: .12 });
    assert.ok(groups(distant).size <= 1200);
    assert.equal(labels(distant).size, 0);
    const sampled = groups(draw(Canvas, { viewportBounds: overview, labelScale: 1, zoom: 1 }));
    assert.ok(sampled.size > 0 && sampled.size <= 1200, 'dense overview stays bounded');
    assert.ok(map.units.slice(0, 200).some(unit => sampled.has(unit.code)));
    assert.ok(map.units.slice(-200).some(unit => sampled.has(unit.code)));
    const pendingMeasure = draw(Canvas, { viewportBounds: undefined, labelScale: 0 });
    assert.ok(groups(pendingMeasure).size <= 1200 && labels(pendingMeasure).size === 0);
  }));

test('viewport in one corner of a split cell excludes the hidden triangle, unless it has a task', () =>
  withMapModules(Canvas => {
    const viewportBounds = { minX: 3, minY: 12, maxX: 5, maxY: 15 };
    assert.deepEqual([...groups(draw(Canvas, { viewportBounds })).keys()], [first.code]);
    const pinned = groups(draw(Canvas, { viewportBounds, requestCount: code => Number(code === second.code) }));
    assert.deepEqual(new Set(pinned.keys()), new Set([first.code, second.code]));
    assert.match(pinned.get(second.code)!, /role="button"/);
    const merged = groups(draw(Canvas, { viewportBounds, joinedBooths }));
    assert.equal(merged.size, 1);
    inert(merged.get(joinedCode));
  }));

test('a legible 800-label view includes its last rows regardless of the global storage order', () => {
  const layout = layoutMapBoothLabels(map.units, numbering, canvas, map.labelStyle!);
  const viewportBounds = { minX: 200, minY: 20000 / 53, maxX: 600, maxY: 40000 / 53 };
  const expected = layout.fixed.filter(l => l.x > viewportBounds.minX && l.x < viewportBounds.maxX
    && l.y > viewportBounds.minY && l.y < viewportBounds.maxY);
  assert.equal(expected.length, 800);
  for (const source of [layout.fixed, [...layout.fixed].reverse()]) {
    const visible = new Set(selectVisibleBoothLabels(source, { viewportBounds, pixelsPerUnit: 12 }).map(l => l.key));
    assert.ok(expected.every(l => visible.has(l.key)), 'readable labels were truncated by iteration order');
  }
});

test('small published maps and joined booths stay inert until either half or the joined booth has a task; management keeps buttons', () =>
  withMapModules(Canvas => {
    const small = { ...map, units: map.units.slice(0, 4) };
    assert.equal(joinedBooths.size, 1);
    inert(groups(draw(Canvas, { map: small })).get(first.code));
    inert(groups(draw(Canvas, { map: small, joinedBooths })).get(joinedCode));
    for (const code of [first.code, second.code, joinedCode]) {
      const tags = groups(draw(Canvas, { map: small, joinedBooths, requestCount: candidate => Number(candidate === code) }));
      assert.match(tags.get(joinedCode)!, /role="button"/);
      assert.match(tags.get(joinedCode)!, /1 项需求/);
      assert.equal(tags.has(second.code), false);
    }
    for (const props of [{ managed: true }, { published: false }]) {
      assert.match(groups(draw(Canvas, { map: small, ...props })).get(first.code)!, /role="button"/);
    }
  }));

test('the mounted live viewport treats empty single/double/hold as background, and responds to assignment and revocation', () =>
  withMapModules(async (_Canvas, Viewport) => {
    // Mount the real camera hooks and exercise their pointer handlers against an SVG background.
    const doc = Object.assign(new EventTarget(), { hidden: false });
    class Surface extends EventTarget {
      clientWidth = 1000;
      clientHeight = 1000;
      ownerDocument = doc;
      isConnected = true;
      getBoundingClientRect() { return { left: 0, top: 0 }; }
      closest(name: string) { return name === 'svg.field-map' ? this : null; }
      setPointerCapture() {}
    }
    const target = new Surface();
    const globals = {
      window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }), document: doc,
      Element: Surface, ResizeObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.getOwnPropertyDescriptors(globalThis);
    Object.assign(globalThis, globals);
    const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
    type SurfaceProps = {
      ref: { current: Surface };
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
      children: [unknown, ReactElement<{ style: { width: number }; children: ReactElement<ComponentProps<Canvas>> }>];
    };
    let surface!: SurfaceProps;
    const calls: string[] = [];
    let assigned: string | undefined;
    function Probe() {
      const frame = Viewport({
        map, tone, joinedBooths, requestCount: code => Number(code === assigned), boothProductRows: () => undefined,
        onBoothSingle: code => calls.push('tap ' + code), onBoothDouble: code => calls.push('double ' + code),
        onBoothHold: code => calls.push('hold ' + code), onBackgroundTap: () => calls.push('background'),
      });
      surface = frame.props.children[0].props;
      surface.ref.current = target;
      return null;
    }
    const render = async (code?: string) => {
      assigned = code;
      await act(async () => root.render(createElement(Probe)));
    };
    // This point is inside the first triangular half. The task is on the opposite half.
    const pointer = (timeStamp: number) => ({
      target, currentTarget: target, pointerId: 1, pointerType: 'touch', button: 0,
      clientX: 5, clientY: 12, timeStamp, preventDefault() {},
    }) as unknown as PointerEvent<HTMLDivElement>;
    const tap = (at: number) => {
      surface.onPointerDown(pointer(at));
      surface.onPointerUp(pointer(at + 10));
    };
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    try {
      await render();
      const liveCanvas = () => renderToStaticMarkup(surface.children[1].props.children);
      tap(0);
      await wait(260);
      assert.deepEqual(calls.splice(0), ['background']);
      inert(groups(liveCanvas()).get(joinedCode));
      surface.onPointerDown(pointer(300));
      await wait(550);
      surface.onPointerUp(pointer(870));
      assert.deepEqual(calls, [], 'empty hold must not open a booth');
      await render(second.code);
      assert.match(groups(liveCanvas()).get(joinedCode)!, /role="button"/);
      tap(1000);
      await wait(260);
      assert.deepEqual(calls.splice(0), ['tap ' + joinedCode]);
      surface.onPointerDown(pointer(1400));
      await wait(550);
      surface.onPointerUp(pointer(1970));
      assert.deepEqual(calls.splice(0), ['hold ' + joinedCode]);
      tap(2000);
      await render();
      await wait(260);
      assert.deepEqual(calls, [], 'a queued open must not outlive its task');
      const startWidth = surface.children[1].props.style.width;
      await act(async () => { tap(2400); tap(2460); });
      assert.ok(surface.children[1].props.style.width > startWidth, 'background double-tap must zoom');
      assert.deepEqual(calls, []);
    } finally {
      await act(async () => root.unmount());
      for (const key of Object.keys(globals)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }));
