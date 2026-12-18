import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { after, before, test, type TestContext } from 'node:test';
import { act, createElement, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  chromeIdleEligible, formatViewerCounter, formatZoomPercent, initialChromeVisibility, isViewerZoomed,
  markFirstRunHintSeen, nextChromeVisibility, resolveBackdropTap, resolveViewerInput, resolveViewerKeyAction,
  shouldShowFirstRunHint, viewerEdgeZone, viewerGestureList, viewerHintText, viewerInputFromPointer,
  viewerShortcutList, viewerThumbStripEnabled,
  VIEWER_HINT_STORAGE_KEY, VIEWER_IDLE_HIDE_MS, VIEWER_THUMB_STRIP_MAX, VIEWER_ZOOM_STEP,
  type ChromeVisibilityEvent, type ChromeVisibilityResult, type ChromeVisibilityState,
} from '../src/lib/image-viewer-chrome.ts';

// Image viewer v2 acceptance. Spec: docs/image-viewer-v2-ux.md. Red until v2 is implemented.

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const VIEWER_DIR = 'src/components/image-viewer/';
const viewerDirFiles = (pattern: RegExp) => existsSync(new URL(VIEWER_DIR, root))
  ? readdirSync(new URL(VIEWER_DIR, root)).filter(name => pattern.test(name)).map(name => VIEWER_DIR + name) : [];

let server: ViteDevServer;
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
});
after(() => server.close());

// ---------- markup helpers ----------
type Loose = (props: Record<string, unknown>) => ReactNode;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const decode = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&');
const textOf = (html: string) => decode(html.replace(/<[^>]*>/g, ''));
const firstTag = (html: string) => /^\s*<[^>]+>/.exec(html)?.[0] ?? '';
const attr = (tag: string, name: string) => {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return value === undefined ? undefined : decode(value);
};
const hasAttr = (tag: string, name: string) => new RegExp(`\\s${name}(?:="[^"]*")?(?=[\\s/>])`).test(tag);
const noop = () => {};

/** Outer HTML of each element whose opening tag matches `open`. */
function elements(html: string, open: RegExp): string[] {
  const tags = [...html.matchAll(/<\/?([a-zA-Z][\w-]*)\b[^>]*>/g)];
  const found: string[] = [];
  tags.forEach((match, i) => {
    const tag = match[0];
    if (tag.startsWith('</') || !open.test(tag)) return;
    const name = match[1].toLowerCase();
    const start = match.index ?? 0;
    if (VOID_TAGS.has(name) || tag.endsWith('/>')) { found.push(tag); return; }
    let depth = 0;
    for (let j = i; j < tags.length; j++) {
      const other = tags[j];
      if (other[1].toLowerCase() !== name) continue;
      if (other[0].startsWith('</')) depth -= 1;
      else if (!other[0].endsWith('/>')) depth += 1;
      if (depth === 0) { found.push(html.slice(start, (other.index ?? 0) + other[0].length)); return; }
    }
    found.push(html.slice(start));
  });
  return found;
}
const buttons = (html: string) => elements(html, /^<button\b/);
const findButton = (html: string, label: RegExp) => buttons(html).find(el => label.test(attr(firstTag(el), 'aria-label') ?? ''));
function button(html: string, label: RegExp): string {
  const found = findButton(html, label);
  assert.ok(found, `expected a button labelled ${label}`);
  return found;
}

async function loadDefault(path: string): Promise<Loose> {
  const mod = await server.ssrLoadModule(path) as { default?: unknown };
  assert.equal(typeof mod.default, 'function', `${path} must default-export a component`);
  return mod.default as Loose;
}
const render = (component: Loose, props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(component as unknown as ComponentType<Record<string, unknown>>, props));

function mediaBlocks(css: string, prelude: RegExp): string[] {
  const out: string[] = [];
  for (const match of css.matchAll(/@media([^{]*)\{/g)) {
    if (!prelude.test(match[1])) continue;
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    for (; index < css.length && depth > 0; index++) {
      if (css[index] === '{') depth += 1;
      else if (css[index] === '}') depth -= 1;
    }
    out.push(css.slice(start, index - 1));
  }
  return out;
}

// ---------- chrome state machine helpers ----------
const ev = {
  mouseMove: { type: 'pointer-move', input: 'mouse' },
  touchMove: { type: 'pointer-move', input: 'touch' },
  idle: { type: 'idle-timeout' }, tap: { type: 'tap-image' }, reveal: { type: 'reveal' },
  zoomStart: { type: 'zoom-start' }, zoomEnd: { type: 'zoom-end' },
  focusIn: { type: 'focus-in-chrome' }, focusOut: { type: 'focus-out-chrome' },
  hover: { type: 'hover-chrome' }, leave: { type: 'leave-chrome' },
  helpOpen: { type: 'help-open' }, helpClose: { type: 'help-close' },
} satisfies Record<string, ChromeVisibilityEvent>;

function run(state: ChromeVisibilityState, ...events: ChromeVisibilityEvent[]): ChromeVisibilityResult {
  let result: ChromeVisibilityResult = { state, armIdle: chromeIdleEligible(state) };
  for (const event of events) result = nextChromeVisibility(result.state, event);
  return result;
}

// ============================================================================
// Pure contract: src/lib/image-viewer-chrome.ts
// ============================================================================

test('V2: counter hides for a single image and zoom percent rounds against fit', () => {
  assert.equal(formatViewerCounter(0, 1), '', 'single image shows no counter');
  assert.equal(formatViewerCounter(0, 0), '');
  assert.equal(formatViewerCounter(0, 2), '1 / 2');
  assert.equal(formatViewerCounter(2, 9), '3 / 9');
  assert.equal(formatViewerCounter(8, 9), '9 / 9');
  for (const index of [-1, 9, Number.NaN]) assert.equal(formatViewerCounter(index, 9), '', `invalid index ${index}`);

  assert.equal(formatZoomPercent(1), '100%');
  assert.equal(formatZoomPercent(0.996), '100%');
  assert.equal(formatZoomPercent(1.234), '123%');
  assert.equal(formatZoomPercent(1.256), '126%');
  assert.equal(formatZoomPercent(0.8), '80%');
  assert.equal(formatZoomPercent(2.5), '250%');
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(formatZoomPercent(bad), '', `invalid scale ${bad}`);

  assert.equal(isViewerZoomed(1), false);
  assert.equal(isViewerZoomed(1.005), false, 'sub-1% drift after resize or rotation is still fit');
  assert.equal(isViewerZoomed(0.995), false);
  assert.equal(isViewerZoomed(1.25), true);
  assert.equal(isViewerZoomed(0.8), true);
  assert.equal(isViewerZoomed(Number.NaN), false);
});

test('V2: first-run hint differs for touch and mouse and only names supported gestures', () => {
  const touch = viewerHintText('touch');
  const mouse = viewerHintText('mouse');
  for (const [name, lines] of [['touch', touch], ['mouse', mouse]] as const) {
    assert.ok(lines.length >= 1 && lines.length <= 3, `${name}: 1-3 hint lines`);
    for (const line of lines) assert.ok(line.trim() && [...line].length <= 24, `${name}: short hint line "${line}"`);
  }
  assert.notDeepEqual(touch, mouse, 'touch and mouse hints must differ');
  const t = touch.join('\n');
  const m = mouse.join('\n');
  assert.match(t, /双指/);
  assert.match(t, /双击/);
  assert.match(t, /滑/);
  assert.match(t, /切换/);
  assert.match(m, /滚轮/);
  assert.match(m, /双击/);
  assert.match(m, /切换|←|→/);
  // iOS fires no contextmenu on long press; rotation gestures, fullscreen and download do not exist.
  for (const text of [t, m]) assert.doesNotMatch(text, /长按|全屏|下载|保存|双指旋转|旋转手势|三指|摇一摇/);
  assert.doesNotMatch(t, /滚轮|右键|鼠标|Ctrl|⌘|Esc/);
  assert.doesNotMatch(m, /双指|轻扫/);
  assert.doesNotMatch(viewerHintText('touch', { multiple: false }).join('\n'), /切换|左右滑/, 'single image: no switching hint');
  assert.doesNotMatch(viewerHintText('mouse', { multiple: false }).join('\n'), /切换|←|→/);
});

test('V2: shortcut list advertises only keys the resolver handles', () => {
  const list = viewerShortcutList();
  assert.ok(list.length >= 6);
  const labels = list.map(item => item.label);
  assert.equal(new Set(labels).size, labels.length, 'labels are unique');
  for (const item of list) assert.ok(item.label.trim() && item.keys.length > 0 && item.keys.every(key => key.trim()));
  const keys = list.flatMap(item => item.keys);
  for (const key of ['←', '→', '+', '-', '0', 'R', '?', 'Esc']) assert.ok(keys.includes(key), `advertises ${key}`);
  assert.ok(keys.includes('Ctrl') && !keys.includes('⌘'));
  const macKeys = viewerShortcutList({ mac: true }).flatMap(item => item.keys);
  assert.ok(macKeys.includes('⌘') && !macKeys.includes('Ctrl'), 'mac shows ⌘ instead of Ctrl');
  for (const key of ['Space', '空格', 'F', 'Home', 'End', '↑', '↓', 'Delete', 'Enter']) assert.ok(!keys.includes(key), `does not advertise ${key}`);

  const eventKey: Record<string, string> = {
    '←': 'ArrowLeft', '→': 'ArrowRight', '+': '+', '=': '=', '-': '-', _: '_', '0': '0', R: 'r', r: 'r', '?': '?', Esc: 'Escape',
  };
  const componentKeys = new Set(['Ctrl', '⌘', 'C', 'Tab', 'Shift']);
  for (const key of keys) {
    if (componentKeys.has(key)) continue;
    assert.ok(key in eventKey, `advertised key ${key} has no resolver mapping`);
    assert.notEqual(resolveViewerKeyAction(eventKey[key], { helpOpen: false, zoomed: true }), null, `${key} must trigger an action`);
  }
});

test('V2: gesture list per input names real gestures only', () => {
  const describe = (input: 'touch' | 'mouse', multiple = true) =>
    viewerGestureList(input, { multiple }).map(item => `${item.keys.join(' ')} ${item.label}`).join('\n');
  for (const input of ['touch', 'mouse'] as const) {
    const list = viewerGestureList(input);
    assert.ok(list.length >= 4, `${input}: at least 4 gestures`);
    for (const item of list) assert.ok(item.label.trim() && item.keys.length > 0);
  }
  const t = describe('touch');
  const m = describe('mouse');
  assert.match(t, /双指/);
  assert.match(t, /双击/);
  assert.match(t, /滑/);
  assert.match(t, /单击|轻点/);
  assert.match(m, /滚轮/);
  assert.match(m, /双击/);
  assert.match(m, /拖/);
  assert.match(m, /右键/);
  for (const text of [t, m]) assert.doesNotMatch(text, /长按|全屏|下载|保存|双指旋转|旋转手势|三指/);
  assert.doesNotMatch(t, /滚轮|右键|Ctrl|⌘/);
  assert.doesNotMatch(m, /双指/);
  assert.doesNotMatch(describe('touch', false), /切换/, 'single image: no switching gesture');
});

test('V2: key resolver - Escape closes menu, then help, then viewer; Enter/Space stay native', () => {
  const idle = { helpOpen: false, zoomed: false };
  assert.equal(resolveViewerKeyAction('Escape', { helpOpen: true, zoomed: false, menuOpen: true }), 'close-menu');
  assert.equal(resolveViewerKeyAction('Escape', { ...idle, helpOpen: true }), 'close-help');
  assert.equal(resolveViewerKeyAction('Escape', idle), 'close');
  assert.equal(resolveViewerKeyAction('Escape', { ...idle, zoomed: true }), 'close');
  assert.equal(resolveViewerKeyAction('?', idle), 'toggle-help');
  assert.equal(resolveViewerKeyAction('?', { ...idle, helpOpen: true }), 'toggle-help');
  for (const options of [idle, { ...idle, helpOpen: true }]) {
    assert.equal(resolveViewerKeyAction('ArrowLeft', options), 'previous');
    assert.equal(resolveViewerKeyAction('ArrowRight', options), 'next');
  }
  for (const key of ['+', '=']) assert.equal(resolveViewerKeyAction(key, idle), 'zoom-in');
  for (const key of ['-', '_']) assert.equal(resolveViewerKeyAction(key, idle), 'zoom-out');
  assert.equal(resolveViewerKeyAction('0', { ...idle, zoomed: true }), 'zoom-reset');
  assert.equal(resolveViewerKeyAction('0', idle), null, 'nothing to reset at fit');
  for (const key of ['r', 'R']) assert.equal(resolveViewerKeyAction(key, idle), 'rotate');
  for (const key of ['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown', 'Home', 'a', 'c', 'F']) {
    assert.equal(resolveViewerKeyAction(key, idle), null, `${JSON.stringify(key)} is not a viewer shortcut`);
  }
});

test('V2: desktop chrome fades after idle unless hover, focus or help pins it', () => {
  const start = initialChromeVisibility('mouse');
  assert.deepEqual(start, { input: 'mouse', visible: true, zooming: false, hoverChrome: false, focusInChrome: false, helpOpen: false });
  assert.equal(chromeIdleEligible(start), true, 'desktop arms the idle timer on open');
  assert.ok(VIEWER_IDLE_HIDE_MS >= 2000 && VIEWER_IDLE_HIDE_MS <= 3000);

  let r = run(start, ev.idle);
  assert.equal(r.state.visible, false, 'idle mouse hides chrome');
  assert.equal(r.armIdle, false);
  r = run(r.state, ev.mouseMove);
  assert.equal(r.state.visible, true, 'mouse move reveals');
  assert.equal(r.armIdle, true, 'and re-arms idle');

  r = run(r.state, ev.hover);
  assert.equal(r.armIdle, false, 'hovering chrome cancels idle');
  assert.equal(run(r.state, ev.idle).state.visible, true, 'hovered chrome never fades');
  r = run(r.state, ev.leave);
  assert.equal(r.armIdle, true);
  r = run(r.state, ev.idle);
  assert.equal(r.state.visible, false);

  r = run(r.state, ev.focusIn);
  assert.equal(r.state.visible, true, 'keyboard focus entering chrome reveals it');
  assert.equal(r.armIdle, false);
  assert.equal(run(r.state, ev.idle).state.visible, true, 'focused chrome never fades');
  assert.equal(run(r.state, ev.mouseMove).armIdle, false, 'still pinned by focus');
  r = run(r.state, ev.focusOut);
  assert.equal(r.armIdle, true);

  r = run(r.state, ev.idle, ev.helpOpen);
  assert.equal(r.state.visible, true, 'help reveals hidden chrome');
  assert.equal(r.state.helpOpen, true);
  assert.equal(r.armIdle, false);
  assert.equal(run(r.state, ev.idle).state.visible, true, 'open help pins chrome');
  r = run(r.state, ev.helpClose);
  assert.equal(r.state.helpOpen, false);
  assert.equal(r.armIdle, true);
});

test('V2: touch chrome toggles on tap, never idles, ignores touch moves', () => {
  const start = initialChromeVisibility('touch');
  assert.equal(start.visible, true);
  assert.equal(chromeIdleEligible(start), false, 'touch never auto-hides');
  let r = run(start, ev.idle);
  assert.equal(r.state.visible, true);
  assert.equal(r.armIdle, false);
  r = run(r.state, ev.tap);
  assert.equal(r.state.visible, false, 'tap hides');
  r = run(r.state, ev.touchMove);
  assert.equal(r.state.visible, false, 'touch pointer moves (pan/pinch) never reveal');
  assert.equal(r.state.input, 'touch');
  r = run(r.state, ev.tap);
  assert.equal(r.state.visible, true, 'tap shows again');
  assert.equal(r.armIdle, false);
  const focused = run(start, ev.focusIn, ev.tap).state;
  assert.equal(focused.visible, false, 'an explicit tap hides even with a focused button');
  assert.equal(focused.focusInChrome, false, 'hiding drops the focus pin');
  assert.equal(run(start, ev.tap, ev.reveal).state.visible, true, 'reveal shows hidden chrome');
  r = run(start, ev.mouseMove);
  assert.equal(r.state.input, 'mouse', 'hybrid devices switch to mouse on a mouse move');
  assert.equal(r.armIdle, true);
});

test('V2: zooming compacts chrome and hides it unless pinned', () => {
  let r = run(initialChromeVisibility('touch'), ev.zoomStart);
  assert.equal(r.state.zooming, true);
  assert.equal(r.state.visible, false, 'pinch hides chrome');
  r = run(r.state, ev.tap);
  assert.equal(r.state.visible, true);
  assert.equal(r.state.zooming, true, 'shown while zoomed stays compact');
  r = run(r.state, ev.zoomEnd);
  assert.equal(r.state.zooming, false);
  assert.equal(r.state.visible, true, 'zoom-end keeps visibility');

  r = run(initialChromeVisibility('mouse'), ev.zoomStart);
  assert.equal(r.state.visible, false, 'wheel zoom hides desktop chrome');
  r = run(r.state, ev.mouseMove);
  assert.equal(r.state.visible, true);
  assert.equal(r.state.zooming, true);
  assert.equal(r.armIdle, true);
  assert.equal(run(initialChromeVisibility('mouse'), ev.zoomStart, ev.zoomEnd).state.visible, false);

  for (const pin of [ev.focusIn, ev.hover, ev.helpOpen]) {
    const pinned = run(initialChromeVisibility('mouse'), pin, ev.zoomStart).state;
    assert.equal(pinned.visible, true, `${pin.type} keeps chrome visible while zooming`);
    assert.equal(pinned.zooming, true);
  }
});

test('V2: tap with help open closes help; transitions are pure and armIdle mirrors eligibility', () => {
  const r = run(initialChromeVisibility('touch'), ev.helpOpen, ev.tap);
  assert.equal(r.state.helpOpen, false, 'tap outside the panel closes help');
  assert.equal(r.state.visible, true, 'without hiding chrome');

  const mouse = initialChromeVisibility('mouse');
  const states = [
    mouse, initialChromeVisibility('touch'), run(mouse, ev.idle).state, run(mouse, ev.hover).state,
    run(mouse, ev.focusIn, ev.zoomStart).state, run(initialChromeVisibility('touch'), ev.helpOpen).state,
  ];
  for (const state of states) {
    for (const event of Object.values(ev)) {
      const frozen = Object.freeze({ ...state });
      const snapshot = { ...frozen };
      const result = nextChromeVisibility(frozen, event);
      assert.deepEqual(frozen, snapshot, `${event.type} must not mutate state`);
      assert.equal(result.armIdle, chromeIdleEligible(result.state), `armIdle mirrors eligibility after ${event.type}`);
    }
  }
});

test('V2: blank-backdrop tap closes menu, then help, reveals hidden chrome, else closes', () => {
  assert.equal(resolveBackdropTap({ chromeVisible: true, helpOpen: true, menuOpen: true }), 'close-menu');
  assert.equal(resolveBackdropTap({ chromeVisible: false, helpOpen: true, menuOpen: false }), 'close-help');
  assert.equal(resolveBackdropTap({ chromeVisible: false, helpOpen: false, menuOpen: false }), 'reveal-chrome');
  assert.equal(resolveBackdropTap({ chromeVisible: true, helpOpen: false, menuOpen: false }), 'close');
});

test('V2: first-run hint storage is per device and degrades safely', () => {
  assert.equal(VIEWER_HINT_STORAGE_KEY, 'sokubuy.imageViewer.hints.v1');
  const reads: string[] = [];
  assert.equal(shouldShowFirstRunHint({ getItem: key => { reads.push(key); return null; } }), true);
  assert.deepEqual(reads, [VIEWER_HINT_STORAGE_KEY]);
  assert.equal(shouldShowFirstRunHint({ getItem: () => '1' }), false);
  assert.equal(shouldShowFirstRunHint(null), false, 'no storage: stay quiet');
  assert.equal(shouldShowFirstRunHint({ getItem: () => { throw new DOMException('denied', 'SecurityError'); } }), false);

  const writes: [string, string][] = [];
  markFirstRunHintSeen({ setItem: (key, value) => { writes.push([key, value]); } });
  assert.deepEqual(writes, [[VIEWER_HINT_STORAGE_KEY, '1']]);
  assert.doesNotThrow(() => markFirstRunHintSeen(null));
  assert.doesNotThrow(() => markFirstRunHintSeen({ setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } }));

  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
  assert.equal(shouldShowFirstRunHint(storage), true);
  markFirstRunHintSeen(storage);
  assert.equal(shouldShowFirstRunHint(storage), false, 'shown once per device');
});

test('V2: edge zones, input detection and thumbnail gating', () => {
  assert.equal(viewerEdgeZone(10, 1200), 'left');
  assert.equal(viewerEdgeZone(1190, 1200), 'right');
  assert.equal(viewerEdgeZone(600, 1200), null);
  assert.equal(viewerEdgeZone(150, 1200), 'left', '14% of 1200 is capped at 160px');
  assert.equal(viewerEdgeZone(170, 1200), null);
  assert.equal(viewerEdgeZone(100, 800), 'left', '14% of 800 = 112px');
  assert.equal(viewerEdgeZone(120, 800), null);
  assert.equal(viewerEdgeZone(700, 800), 'right');
  assert.equal(viewerEdgeZone(70, 300), 'left', 'narrow windows keep a 72px floor');
  assert.equal(viewerEdgeZone(80, 300), null);
  assert.equal(viewerEdgeZone(235, 300), 'right');
  for (const [x, width] of [[Number.NaN, 1200], [10, 0], [10, Number.NaN], [-5, 1200], [1300, 1200]]) {
    assert.equal(viewerEdgeZone(x, width), null, `invalid ${x}/${width}`);
  }

  assert.equal(viewerInputFromPointer('touch'), 'touch');
  assert.equal(viewerInputFromPointer('mouse'), 'mouse');
  assert.equal(viewerInputFromPointer('pen'), 'mouse');
  assert.equal(viewerInputFromPointer(''), 'mouse');
  const media = (touch: boolean) => (query: string) => {
    const compact = query.replace(/\s+/g, '');
    const coarse = /pointer:coarse|hover:none/.test(compact);
    const fine = /pointer:fine|hover:hover/.test(compact);
    return { matches: touch ? coarse && !fine : fine && !coarse };
  };
  assert.equal(resolveViewerInput(media(true)), 'touch');
  assert.equal(resolveViewerInput(media(false)), 'mouse');
  assert.equal(resolveViewerInput(() => { throw new Error('matchMedia unavailable'); }), 'mouse');
  assert.equal(resolveViewerInput(undefined), 'mouse');
  assert.equal(resolveViewerInput(null), 'mouse');

  assert.ok(VIEWER_THUMB_STRIP_MAX >= 9 && VIEWER_THUMB_STRIP_MAX <= 100);
  assert.equal(viewerThumbStripEnabled(0, 'mouse'), false);
  assert.equal(viewerThumbStripEnabled(1, 'mouse'), false, 'single image: no strip');
  assert.equal(viewerThumbStripEnabled(2, 'mouse'), true);
  assert.equal(viewerThumbStripEnabled(VIEWER_THUMB_STRIP_MAX, 'mouse'), true);
  assert.equal(viewerThumbStripEnabled(VIEWER_THUMB_STRIP_MAX + 1, 'mouse'), false);
  assert.equal(viewerThumbStripEnabled(5, 'touch'), false, 'phones use swipe and the counter');
  assert.ok(VIEWER_ZOOM_STEP > 1 && VIEWER_ZOOM_STEP <= 1.5);
});

// ============================================================================
// Components (SSR): src/components/image-viewer/*
// ============================================================================

const chromeProps = (overrides: Record<string, unknown> = {}) => ({
  visible: true, compact: false, input: 'mouse', title: '品书图 3', index: 2, total: 9, zoomRatio: 1,
  canTransform: true, helpOpen: false, menuOpen: false, edge: null,
  onClose: noop, onPrevious: noop, onNext: noop, onZoomIn: noop, onZoomOut: noop, onZoomReset: noop,
  onRotate: noop, onMore: noop, onToggleHelp: noop,
  ...overrides,
});

test('V2: ViewerChrome (mouse) - floating chrome with live counter and shortcut tooltips', async () => {
  const Chrome = await loadDefault('/src/components/image-viewer/ViewerChrome.tsx');
  const html = render(Chrome, chromeProps({ children: createElement('i', { 'data-slot-probe': '' }) }));
  const rootTag = firstTag(html);
  assert.match(attr(rootTag, 'class') ?? '', /\bfield-image-viewer__chrome\b/);
  assert.equal(attr(rootTag, 'data-chrome-visible'), 'true');
  assert.ok(!hasAttr(rootTag, 'data-chrome-compact') || attr(rootTag, 'data-chrome-compact') === 'false');
  assert.equal(hasAttr(rootTag, 'inert'), false);
  assert.match(html, /<header\b[^>]*class="[^"]*\bfield-image-viewer__toolbar\b/);
  assert.match(html, /data-slot-probe/, 'children slot is rendered');

  const live = elements(html, /\saria-live="polite"/);
  assert.ok(live.some(el => textOf(el).includes('品书图 3') && textOf(el).includes('3 / 9')),
    'one polite live region carries the title and the counter');

  const all = buttons(html);
  assert.ok(all.length >= 8, `expected the full desktop control set, got ${all.length} buttons`);
  for (const el of all) {
    const tag = firstTag(el);
    assert.ok(attr(tag, 'aria-label')?.trim(), `button needs aria-label: ${tag}`);
    assert.ok(attr(tag, 'title')?.trim(), `button needs a tooltip title: ${tag}`);
  }
  const titleOf = (label: RegExp) => attr(firstTag(button(html, label)), 'title') ?? '';
  assert.match(titleOf(/^退出图片阅览器$/), /Esc/);
  assert.match(titleOf(/^上一张图片$/), /←/);
  assert.match(titleOf(/^下一张图片$/), /→/);
  assert.match(titleOf(/^顺时针旋转图片 90°$/), /\bR\b/);
  assert.match(titleOf(/操作说明/), /\?/);
  assert.match(titleOf(/放大/), /\+/);
  assert.match(titleOf(/缩小/), /-|−/);
  assert.match(attr(firstTag(button(html, /^上一张图片$/)), 'class') ?? '', /\bfield-image-viewer__prev\b/);
  assert.match(attr(firstTag(button(html, /^下一张图片$/)), 'class') ?? '', /\bfield-image-viewer__next\b/);
  assert.equal(attr(firstTag(button(html, /操作说明/)), 'aria-expanded'), 'false');
  assert.equal(attr(firstTag(button(html, /更多/)), 'aria-haspopup'), 'menu');
  assert.equal(hasAttr(firstTag(button(html, /^顺时针旋转图片 90°$/)), 'disabled'), false);
  const reset = button(html, /重置缩放/);
  assert.match(textOf(reset), /100%/);
  assert.equal(hasAttr(firstTag(reset), 'disabled'), true, 'reset is disabled at fit');
});

test('V2: ViewerChrome adapts to touch, single image, bounds, hiding, zoom and loading', async () => {
  const Chrome = await loadDefault('/src/components/image-viewer/ViewerChrome.tsx');

  const touch = render(Chrome, chromeProps({ input: 'touch' }));
  assert.equal(findButton(touch, /放大/), undefined, 'no +/- buttons on touch');
  assert.equal(findButton(touch, /缩小/), undefined);
  assert.equal(findButton(touch, /操作说明/), undefined, 'touch moves help into the more menu');
  for (const label of [/^退出图片阅览器$/, /更多/, /^顺时针旋转图片 90°$/, /^上一张图片$/, /^下一张图片$/]) button(touch, label);

  const single = render(Chrome, chromeProps({ index: 0, total: 1, title: '摊位图 1' }));
  assert.ok(textOf(single).includes('摊位图 1'), 'single image keeps its title');
  assert.doesNotMatch(textOf(single), /\d+\s*\/\s*\d+/, 'single image shows no counter');
  assert.equal(findButton(single, /^上一张图片$/), undefined);
  assert.equal(findButton(single, /^下一张图片$/), undefined);

  const first = render(Chrome, chromeProps({ index: 0, total: 3 }));
  assert.equal(findButton(first, /^上一张图片$/), undefined);
  button(first, /^下一张图片$/);
  const last = render(Chrome, chromeProps({ index: 2, total: 3 }));
  button(last, /^上一张图片$/);
  assert.equal(findButton(last, /^下一张图片$/), undefined);

  const hiddenTag = firstTag(render(Chrome, chromeProps({ visible: false })));
  assert.equal(attr(hiddenTag, 'data-chrome-visible'), 'false');
  assert.equal(hasAttr(hiddenTag, 'inert'), true, 'hidden chrome is inert');

  const compact = render(Chrome, chromeProps({ compact: true }));
  const compactTag = firstTag(compact);
  assert.ok(hasAttr(compactTag, 'data-chrome-compact') && attr(compactTag, 'data-chrome-compact') !== 'false');
  const optional = elements(compact, /\sdata-chrome-optional(?:="[^"]*")?[\s/>]/).join('');
  assert.ok(optional.includes('上一张图片') && optional.includes('下一张图片'), 'arrows are optional chrome');
  assert.ok(!optional.includes('退出图片阅览器') && !optional.includes('操作说明'), 'close and help stay while zoomed');
  button(compact, /重置缩放/);

  const zoomed = button(render(Chrome, chromeProps({ zoomRatio: 1.5 })), /重置缩放/);
  assert.match(textOf(zoomed), /150%/);
  assert.equal(hasAttr(firstTag(zoomed), 'disabled'), false);

  const loading = render(Chrome, chromeProps({ canTransform: false }));
  for (const label of [/^顺时针旋转图片 90°$/, /放大/, /缩小/]) {
    assert.equal(hasAttr(firstTag(button(loading, label)), 'disabled'), true, `${label} disabled until measured`);
  }
  assert.equal(attr(firstTag(button(render(Chrome, chromeProps({ helpOpen: true })), /操作说明/)), 'aria-expanded'), 'true');
  assert.equal(attr(firstTag(render(Chrome, chromeProps({ edge: 'left' }))), 'data-edge'), 'left');
});

test('V2: ViewerThumbStrip - labelled thumbnails, current item, lazy images, optional chrome', async () => {
  const Strip = await loadDefault('/src/components/image-viewer/ViewerThumbStrip.tsx');
  const entries = [
    { id: 'a', label: '品书图 1', url: 'https://img.example.test/a.png' },
    { id: 'b', label: '品书图 2' },
    { id: 'c', label: '摊位图 1' },
  ];
  const html = render(Strip, { entries, selectedIndex: 1, onSelect: noop });
  const rootTag = firstTag(html);
  assert.match(rootTag, /^<nav\b/);
  assert.equal(attr(rootTag, 'aria-label'), '图片缩略图');
  assert.equal(hasAttr(rootTag, 'data-chrome-optional'), true, 'strip collapses while zoomed');
  const items = buttons(html);
  assert.equal(items.length, 3);
  items.forEach((el, index) => {
    const tag = firstTag(el);
    const label = attr(tag, 'aria-label') ?? '';
    assert.ok(label.includes(`第 ${index + 1} 张`) && label.includes(entries[index].label), `thumbnail label: ${label}`);
    assert.ok(attr(tag, 'title')?.trim());
  });
  const current = items.filter(el => attr(firstTag(el), 'aria-current') === 'true');
  assert.equal(current.length, 1);
  assert.equal(current[0], items[1]);
  const images = elements(html, /^<img\b/);
  assert.equal(images.length, 1, 'only entries with a url load an image; others show a placeholder');
  assert.equal(attr(images[0], 'src'), 'https://img.example.test/a.png');
  assert.equal(attr(images[0], 'alt'), '');
  assert.equal(attr(images[0], 'loading'), 'lazy');
  assert.equal(render(Strip, { entries: entries.slice(0, 1), selectedIndex: 0, onSelect: noop }), '');
  assert.equal(render(Strip, { entries: [], selectedIndex: -1, onSelect: noop }), '');
});

test('V2: ViewerHintBar renders the input-specific hint as a status line', async () => {
  const Hint = await loadDefault('/src/components/image-viewer/ViewerHintBar.tsx');
  assert.equal(render(Hint, { input: 'touch', multiple: true, visible: false }), '');
  const touch = render(Hint, { input: 'touch', multiple: true, visible: true });
  const mouse = render(Hint, { input: 'mouse', multiple: true, visible: true });
  for (const html of [touch, mouse]) {
    const tag = firstTag(html);
    assert.match(attr(tag, 'class') ?? '', /\bfield-image-viewer__hint\b/);
    assert.equal(attr(tag, 'role'), 'status');
  }
  const touchLines = viewerHintText('touch', { multiple: true });
  const mouseLines = viewerHintText('mouse', { multiple: true });
  for (const line of touchLines) assert.ok(textOf(touch).includes(line), `touch hint shows "${line}"`);
  for (const line of mouseLines) assert.ok(textOf(mouse).includes(line), `mouse hint shows "${line}"`);
  for (const line of mouseLines.filter(line => !touchLines.includes(line))) assert.ok(!textOf(touch).includes(line));
  const single = textOf(render(Hint, { input: 'touch', multiple: false, visible: true }));
  for (const line of viewerHintText('touch', { multiple: false })) assert.ok(single.includes(line));
  assert.doesNotMatch(single, /切换/);
});

test('V2: ViewerHelpPanel lists shortcuts for mouse and gestures for touch', async () => {
  const Help = await loadDefault('/src/components/image-viewer/ViewerHelpPanel.tsx');
  assert.equal(render(Help, { input: 'mouse', open: false, onClose: noop }), '');
  const mouse = render(Help, { input: 'mouse', open: true, onClose: noop });
  const tag = firstTag(mouse);
  assert.equal(attr(tag, 'role'), 'dialog');
  assert.match(attr(tag, 'aria-label') ?? '', /操作说明/);
  assert.match(mouse, /<kbd\b/);
  const mouseText = textOf(mouse);
  for (const item of viewerShortcutList()) {
    assert.ok(mouseText.includes(item.label), `shortcut "${item.label}"`);
    for (const key of item.keys) assert.ok(mouseText.includes(key), `key ${key}`);
  }
  for (const item of viewerGestureList('mouse')) assert.ok(mouseText.includes(item.label), `mouse gesture "${item.label}"`);
  button(mouse, /^关闭操作说明$/);
  for (const el of buttons(mouse)) assert.ok(attr(firstTag(el), 'aria-label')?.trim());

  const touchText = textOf(render(Help, { input: 'touch', open: true, onClose: noop }));
  for (const item of viewerGestureList('touch')) assert.ok(touchText.includes(item.label), `touch gesture "${item.label}"`);
  assert.doesNotMatch(touchText, /Ctrl|⌘/, 'touch help omits keyboard shortcuts');
  assert.match(textOf(render(Help, { input: 'mouse', open: true, onClose: noop, mac: true })), /⌘/);
});

// ============================================================================
// Gesture hook: additive zoomRatio / zoomBy (math unchanged)
// ============================================================================

test('V2: useFieldImageViewerGesture exposes zoomRatio and zoomBy within the existing limits', async (t: TestContext) => {
  type Hook = {
    surfaceRef: { current: unknown }; measured: boolean; zoomRatio?: number; zoomBy?: (multiplier: number) => void;
    resetZoom: () => void; rotateClockwise: () => void;
  };
  const { useFieldImageViewerGesture } = await server.ssrLoadModule('/src/components/useFieldImageViewerGesture.ts') as {
    useFieldImageViewerGesture: (options: Record<string, unknown>) => Hook;
  };
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = Object.assign(new EventTarget(), { document: doc, devicePixelRatio: 1, HTMLIFrameElement: class {} });
  class Surface extends EventTarget {
    clientWidth = 1200;
    clientHeight = 800;
    ownerDocument = doc;
    isConnected = true;
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; }
    closest() { return null; }
    setPointerCapture() {}
  }
  const surfaceEl = new Surface();
  const globals = {
    window: win, document: doc, Element: Surface,
    ResizeObserver: class { observe() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const reactRoot = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => reactRoot.unmount());
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  let hook!: Hook;
  function Probe() {
    // 600x1000 in 1200x800 fits at scale 0.8; the 200% CSS ceiling caps the ratio at 2.5, the floor is 0.8.
    hook = useFieldImageViewerGesture({
      open: true, imageKey: 'img-1', imageSize: { width: 600, height: 1000 },
      onTap: noop, onPrevious: noop, onNext: noop, onDismiss: noop,
    });
    hook.surfaceRef.current = surfaceEl;
    return null;
  }
  await act(async () => reactRoot.render(createElement(Probe)));
  assert.equal(hook.measured, true);
  assert.equal(typeof hook.zoomBy, 'function', 'zoomBy(multiplier) must be returned');
  assert.equal(typeof hook.zoomRatio, 'number', 'zoomRatio must be returned');
  const ratio = () => hook.zoomRatio ?? Number.NaN;
  assert.ok(Math.abs(ratio() - 1) < 1e-6, `fit is ratio 1, got ${ratio()}`);
  await act(async () => hook.zoomBy?.(VIEWER_ZOOM_STEP));
  assert.ok(Math.abs(ratio() - VIEWER_ZOOM_STEP) < 1e-6, `one step, got ${ratio()}`);
  await act(async () => hook.zoomBy?.(100));
  assert.ok(Math.abs(ratio() - 2.5) < 1e-6, `ceiling, got ${ratio()}`);
  await act(async () => hook.resetZoom());
  assert.ok(Math.abs(ratio() - 1) < 1e-6, `reset, got ${ratio()}`);
  await act(async () => hook.zoomBy?.(0.01));
  assert.ok(Math.abs(ratio() - 0.8) < 1e-6, `floor, got ${ratio()}`);
  await act(async () => hook.resetZoom());
  await act(async () => hook.zoomBy?.(1.5));
  await act(async () => hook.rotateClockwise());
  assert.ok(Math.abs(ratio() - 1.5) < 1e-6, `rotation keeps the ratio to fit, got ${ratio()}`);
});

// ============================================================================
// Wiring, module boundaries, line budgets, CSS
// ============================================================================

test('V2: FieldImageViewer keeps the dialog contract and delegates chrome to ./image-viewer', () => {
  const src = readSource('src/components/FieldImageViewer.tsx');
  assert.match(src, /export default function FieldImageViewer\b/);
  assert.match(src, /export type ImageViewerEntry\b/);
  assert.match(src, /<dialog\b[^>]*className="field-image-viewer"/);
  assert.match(src, /aria-modal(?:="true"|=\{true\})/);
  assert.match(src, /aria-label="图片阅览器"/);
  assert.match(src, /data-no-swipe/);
  assert.match(src, /\.showModal\(\)/);
  assert.match(src, /\brestoreTo\b/);
  assert.match(src, /createPortal\(/);
  const imports = [...src.matchAll(/^import\s[^;]*?from\s+['"](\.\/image-viewer\/[^'"]+)['"]/gm)].map(match => match[1]);
  assert.ok(imports.some(path => /\/ViewerChrome\.tsx$/.test(path)), 'statically imports ./image-viewer/ViewerChrome.tsx');
  assert.ok(imports.some(path => /\/useViewerChromeVisibility\.ts$/.test(path)), 'statically imports ./image-viewer/useViewerChromeVisibility.ts');
  assert.doesNotMatch(src, /\blazy\s*\(|import\(\s*['"]\.\/image-viewer\//, 'submodules ride in the viewer chunk');

  const combined = [src, ...viewerDirFiles(/\.tsx?$/).map(readSource)].join('\n');
  for (const fn of ['resolveViewerKeyAction', 'resolveBackdropTap', 'nextChromeVisibility', 'viewerThumbStripEnabled',
    'shouldShowFirstRunHint', 'markFirstRunHintSeen', 'formatViewerCounter', 'formatZoomPercent', 'zoomBy']) {
    assert.match(combined, new RegExp(`\\b${fn}\\(`), `viewer uses ${fn}()`);
  }
  for (const component of ['ViewerHintBar', 'ViewerHelpPanel', 'ViewerThumbStrip']) {
    assert.match(combined, new RegExp(`<${component}\\b`), `viewer renders <${component}>`);
  }
  assert.match(combined, /field-image-viewer__zoom-badge/, 'transient zoom badge');
});

test('V2: image-viewer submodules exist and are imported only by the viewer', () => {
  for (const name of ['ViewerChrome.tsx', 'ViewerThumbStrip.tsx', 'ViewerHintBar.tsx', 'ViewerHelpPanel.tsx', 'useViewerChromeVisibility.ts']) {
    assert.ok(existsSync(new URL(VIEWER_DIR + name, root)), `${VIEWER_DIR}${name} exists`);
  }
  const files = (readdirSync(new URL('src/', root), { recursive: true }) as string[]).map(file => file.replace(/\\/g, '/'));
  const offenders = files
    .filter(file => /\.(tsx?|css)$/.test(file) && file !== 'components/FieldImageViewer.tsx' && !file.startsWith('components/image-viewer/'))
    .filter(file => /from\s+['"][^'"]*\/image-viewer\/|import\(\s*['"][^'"]*\/image-viewer\//.test(readSource(`src/${file}`)));
  assert.deepEqual(offenders, [], 'only FieldImageViewer.tsx may import ./image-viewer/*');
});

test('V2: line budgets', () => {
  const viewer = countLines('src/components/FieldImageViewer.tsx');
  assert.ok(viewer <= 360, `FieldImageViewer.tsx has ${viewer} lines (max 360)`);
  const gesture = countLines('src/components/useFieldImageViewerGesture.ts');
  assert.ok(gesture <= 400, `useFieldImageViewerGesture.ts has ${gesture} lines (max 400)`);
  const lib = countLines('src/lib/image-viewer-chrome.ts');
  assert.ok(lib <= 240, `image-viewer-chrome.ts has ${lib} lines (max 240)`);
  const modules = viewerDirFiles(/\.(tsx?|css)$/);
  assert.ok(modules.length >= 5, `expected at least 5 image-viewer modules, found ${modules.length}`);
  for (const file of [...modules, 'src/components/field-image-viewer.css']) {
    const lines = countLines(file);
    assert.ok(lines <= 400, `${file} has ${lines} lines (max 400)`);
  }
});

test('V2: CSS - neutral OKLCH palette, safe areas, input branches, reduced motion keeps opacity only', () => {
  const css = ['src/components/field-image-viewer.css', ...viewerDirFiles(/\.css$/)].map(readSource).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
  assert.match(css, /env\(\s*safe-area-inset-/);
  assert.match(css, /@media[^{]*\((?:any-)?pointer:\s*coarse\)|@media[^{]*\(hover:\s*none\)/, 'touch branch');
  assert.match(css, /@media[^{]*\((?:hover:\s*hover|pointer:\s*fine)\)/, 'desktop branch');
  assert.ok(mediaBlocks(css, /pointer:\s*coarse|hover:\s*none/).some(block => block.trim()), 'touch branch has rules');
  assert.doesNotMatch(css, /:[^;{}]*#[0-9a-fA-F]{3,8}\b/, 'no hex colors');
  assert.doesNotMatch(css, /\brgba?\(/, 'no rgb()');
  assert.doesNotMatch(css, /\bhsla?\(/, 'no hsl()');
  assert.match(css, /oklch\(/);
  assert.doesNotMatch(css, /var\(--ui-(?:hue|surface|canvas|ink|accent)/, 'viewer palette is theme-independent');
  assert.match(css, /var\(--ui-(?:dur|ease)-/, 'uses global motion tokens');
  assert.match(css, /backdrop-filter:\s*blur\(/);
  assert.match(css, /\b44px\b/, '44px touch targets');
  for (const selector of [/\[data-chrome-visible/, /\[data-chrome-compact\]/, /\[data-chrome-optional\]/, /\[data-edge/]) {
    assert.match(css, selector, `CSS reacts to ${selector}`);
  }
  for (const name of ['island', 'hint', 'help', 'thumb', 'zoom-badge']) {
    assert.match(css, new RegExp(`\\.field-image-viewer__${name}`), `styles .field-image-viewer__${name}*`);
  }
  const reduced = mediaBlocks(css, /prefers-reduced-motion:\s*reduce/).join('\n');
  assert.match(reduced, /transition(?:-property)?\s*:[^;]*\bopacity\b/, 'reduced motion keeps opacity fades');
  assert.match(reduced, /(?:transform|translate)\s*:\s*none/, 'reduced motion removes movement');
});

test('V2: ViewerContextMenu omits rotate; touch replaces copy image with save to album + help', async () => {
  const Menu = await loadDefault('/src/components/image-viewer/ViewerContextMenu.tsx');
  const base = {
    menu: { imageId: 'img-1', x: 100, y: 100, anchor: 'button' },
    menuRef: { current: null },
    canCopyImage: true,
    canSaveImage: true,
    canCopyUrl: true,
    onCopyImage: noop,
    onSaveImage: noop,
    onCopyUrl: noop,
    onOpenHelp: noop,
    onDismiss: noop,
  };

  const mouseHtml = render(Menu, { ...base, input: 'mouse' });
  const mouseItems = elements(mouseHtml, /^<button\b[^>]*role="menuitem"/).map(textOf);
  assert.deepEqual(mouseItems, ['复制图片', '复制图片 URL']);

  const touchHtml = render(Menu, { ...base, input: 'touch' });
  const touchItems = elements(touchHtml, /^<button\b[^>]*role="menuitem"/).map(textOf);
  assert.deepEqual(touchItems, ['保存到手机相册', '复制图片 URL', '操作说明']);

  // Disabled state reflects canSaveImage / canCopyUrl while help remains enabled on touch.
  const disabledTouch = render(Menu, { ...base, input: 'touch', canSaveImage: false, canCopyUrl: false });
  const disabledButtons = elements(disabledTouch, /^<button\b[^>]*role="menuitem"/);
  assert.equal(hasAttr(firstTag(disabledButtons[0]), 'disabled'), true);
  assert.equal(hasAttr(firstTag(disabledButtons[1]), 'disabled'), true);
  assert.equal(hasAttr(firstTag(disabledButtons[2]), 'disabled'), false);
});

test('V2: CORS fetch fallback resolves HTTPS image bytes for desktop copy and mobile album save', async () => {
  const clip = await import('../src/lib/field-image-clipboard.ts' as string) as {
    buildImageSaveFilename: (label?: string, mimeType?: string) => string;
    fetchFieldImageBlobFromUrls: (
      urls: readonly (string | undefined)[],
      fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>,
    ) => Promise<Blob | null>;
    saveFieldImageToAlbum: (options: {
      blob?: Blob;
      label?: string;
      fetchBlob?: () => Promise<Blob | null>;
      capturePng?: () => Promise<Blob | null>;
      share?: (data: ShareData) => Promise<void>;
      canShare?: (data?: ShareData) => boolean;
      downloadBlob?: (blob: Blob, filename: string) => boolean;
    }) => Promise<{ ok: boolean; outcome?: string; reason?: string }>;
  };

  assert.equal(clip.buildImageSaveFilename('品书图 3', 'image/jpeg'), '品书图-3.jpg');
  assert.equal(clip.buildImageSaveFilename('A/B:C*?', 'image/webp'), 'A-B-C.webp');
  assert.equal(clip.buildImageSaveFilename('poster.png', 'image/png'), 'poster.png');
  assert.equal(clip.buildImageSaveFilename('', 'image/png'), 'sokubuy-image.png');

  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const jpegBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
  const fetched = await clip.fetchFieldImageBlobFromUrls(
    ['sokubuy-local://ignored', 'https://cdn.example.test/signed.jpg?token=1', 'https://cdn.example.test/signed.jpg?token=1'],
    async (url, init) => {
      calls.push({ url, init });
      return new Response(jpegBlob, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    },
  );
  assert.ok(fetched instanceof Blob);
  assert.equal(fetched.type, 'image/jpeg');
  assert.equal(calls.length, 1, 'dedupes URLs and skips local placeholders');
  assert.equal(calls[0].init?.mode, 'cors');
  assert.equal(calls[0].init?.credentials, 'omit');
  assert.equal(calls[0].init?.cache, 'no-store', 'bypasses non-CORS <img> cache entries');

  // Mobile save: prefers Web Share with files (iOS Photos), treats AbortError as quiet cancel, falls back to download.
  const sharedFiles: File[] = [];
  const shared = await clip.saveFieldImageToAlbum({
    blob: jpegBlob,
    label: '摊位图 1',
    canShare: data => Boolean(data?.files?.length),
    share: async data => { sharedFiles.push(...(data.files ?? [])); },
    downloadBlob: () => { throw new Error('should not download when share succeeded'); },
  });
  assert.deepEqual(shared, { ok: true, outcome: 'shared' });
  assert.equal(sharedFiles.length, 1);
  assert.equal(sharedFiles[0].name, '摊位图-1.jpg');
  assert.equal(sharedFiles[0].type, 'image/jpeg');

  const cancelled = await clip.saveFieldImageToAlbum({
    blob: jpegBlob,
    label: '摊位图 1',
    canShare: () => true,
    share: async () => { throw new DOMException('cancelled', 'AbortError'); },
    downloadBlob: () => { throw new Error('AbortError must not trigger fallback download'); },
  });
  assert.deepEqual(cancelled, { ok: true, outcome: 'cancelled' });

  const downloaded: Array<{ name: string; type: string }> = [];
  const fallback = await clip.saveFieldImageToAlbum({
    fetchBlob: async () => jpegBlob,
    label: '摊位图 2',
    canShare: () => true,
    share: async () => { throw new DOMException('expired activation', 'NotAllowedError'); },
    downloadBlob: (blob, filename) => { downloaded.push({ name: filename, type: blob.type }); return true; },
  });
  assert.deepEqual(fallback, { ok: true, outcome: 'downloaded' });
  assert.deepEqual(downloaded, [{ name: '摊位图-2.jpg', type: 'image/jpeg' }]);

  const unavailable = await clip.saveFieldImageToAlbum({
    fetchBlob: async () => null,
    capturePng: async () => null,
    downloadBlob: () => true,
  });
  assert.deepEqual(unavailable, { ok: false, reason: 'image-unavailable' });

  // Codex P2 regressions:
  // 1) Web Share must probe canShare({ files }) WITHOUT title, and fall back when canShare is absent.
  const canShareProbes: ShareData[] = [];
  let shareCalled = false;
  const noCanShareDownloads: string[] = [];
  const noCanShare = await clip.saveFieldImageToAlbum({
    blob: jpegBlob,
    label: '标题测试',
    share: async () => { shareCalled = true; },
    canShare: undefined,
    downloadBlob: (_blob, filename) => { noCanShareDownloads.push(filename); return true; },
  });
  assert.deepEqual(noCanShare, { ok: true, outcome: 'downloaded' });
  assert.equal(shareCalled, false, 'must not call share() without canShare({ files }) confirmation');
  assert.deepEqual(noCanShareDownloads, ['标题测试.jpg']);

  await clip.saveFieldImageToAlbum({
    blob: jpegBlob,
    label: '仅测文件分享',
    canShare: data => { if (data) canShareProbes.push(data); return false; },
    share: async () => { throw new Error('must not share when canShare returns false'); },
    downloadBlob: () => true,
  });
  assert.equal(canShareProbes.length, 1);
  assert.equal(canShareProbes[0].title, undefined, 'canShare probe must not include title');
  assert.equal(canShareProbes[0].files?.length, 1);

  // 2) Generic application/octet-stream JPEG bytes sniff to image/jpeg + .jpg instead of mismatched .png.
  const genericJpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])], { type: 'application/octet-stream' });
  const sniffedDownloads: Array<{ name: string; type: string }> = [];
  await clip.saveFieldImageToAlbum({
    blob: genericJpeg,
    label: '神秘二进制图',
    canShare: () => false,
    downloadBlob: (blob, filename) => { sniffedDownloads.push({ name: filename, type: blob.type }); return true; },
  });
  assert.deepEqual(sniffedDownloads, [{ name: '神秘二进制图.jpg', type: 'image/jpeg' }]);

  // 3) Menu freezes its input layout on open (hybrid mouse -> touch press keeps original action).
  const menuMod = await server.ssrLoadModule('/src/components/image-viewer/ViewerContextMenu.tsx') as {
    default: Loose;
    viewportPointToFrame: (frame: HTMLElement | null, turn: number, x: number, y: number) => { x: number; y: number };
  };
  const frozenMouseHtml = render(menuMod.default, {
    menu: { imageId: 'img-1', x: 100, y: 100, anchor: 'button', input: 'mouse' },
    menuRef: { current: null },
    input: 'touch',
    canCopyImage: true,
    canSaveImage: true,
    canCopyUrl: true,
    onCopyImage: noop,
    onSaveImage: noop,
    onCopyUrl: noop,
    onOpenHelp: noop,
    onDismiss: noop,
  });
  assert.deepEqual(elements(frozenMouseHtml, /^<button\b[^>]*role="menuitem"/).map(textOf), ['复制图片', '复制图片 URL']);

  // 4) Rotated orientation frame coordinate mapping maps screen (20, 780) back to local (780, 380) at turn=1.
  const fakeFrame = {
    clientWidth: 800,
    clientHeight: 400,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 800 }),
  } as unknown as HTMLElement;
  assert.deepEqual(menuMod.viewportPointToFrame(fakeFrame, 1, 20, 780), { x: 780, y: 380 });
});
