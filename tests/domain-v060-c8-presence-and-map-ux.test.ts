import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { setLocale } from '../src/i18n/index.ts';
import * as presence from '../src/lib/field-teammate-presence.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const near = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: expected ${expected}, got ${actual}`);

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  setLocale('zh-CN');
  await server.close();
});

/* ============================================================================
 * 1. Pure domain: 80% -> minOpacity smooth decay, close-zoom 10% cap, +N stack
 * ============================================================================ */

test('presence constants pin the agreed defaults and ranges', () => {
  assert.equal(presence.PRESENCE_INITIAL_OPACITY, 0.8);
  assert.equal(presence.PRESENCE_DEFAULT_DECAY_SECONDS, 30);
  assert.equal(presence.PRESENCE_DECAY_SECONDS_MIN, 15);
  assert.equal(presence.PRESENCE_DECAY_SECONDS_MAX, 180);
  assert.equal(presence.PRESENCE_DEFAULT_MIN_OPACITY, 0.15);
  assert.equal(presence.PRESENCE_MIN_OPACITY_FLOOR, 0);
  assert.equal(presence.PRESENCE_MIN_OPACITY_CEILING, 0.5);
  assert.equal(presence.PRESENCE_CLOSE_ZOOM_OPACITY, 0.1);
  assert.ok(presence.PRESENCE_CLOSE_ZOOM_THRESHOLD > 1, 'close-zoom threshold must be above 1x overview');

  assert.equal(presence.clampDecaySeconds(5), 15);
  assert.equal(presence.clampDecaySeconds(999), 180);
  assert.equal(presence.clampDecaySeconds(Number.NaN), 30);
  assert.equal(presence.clampMinOpacity(-0.2), 0);
  assert.equal(presence.clampMinOpacity(0.9), 0.5);
  assert.equal(presence.clampMinOpacity(Number.NaN), 0.15);
});

test('decay starts at 80%, eases smoothly and settles on minOpacity at decaySeconds (0s / 15s / 30s / 180s)', () => {
  const decay = presence.presenceDecayOpacity;
  // Defaults: 30 s decay, 15 % floor.
  near(decay(0), 0.8, '0s');
  near(decay(15), (0.8 + 0.15) / 2, '15s is the eased midpoint');
  near(decay(30), 0.15, '30s');
  near(decay(180), 0.15, '180s stays on the floor');
  near(decay(-5), 0.8, 'negative elapsed clamps to fresh');
  near(decay(Number.POSITIVE_INFINITY), 0.15, 'unknown very old age is fully faded');
  near(decay(Number.NaN), 0.15, 'invalid age is never shown as fresh');

  // Smooth (ease-in-out): flat near both ends, monotonically non-increasing.
  let previous = Number.POSITIVE_INFINITY;
  for (let s = 0; s <= 40; s += 0.5) {
    const value = decay(s);
    assert.ok(value <= previous + 1e-12, `opacity must never rise (t=${s})`);
    assert.ok(value >= 0.15 - 1e-12 && value <= 0.8 + 1e-12);
    previous = value;
  }
  const earlyDrop = 0.8 - decay(1);
  const middleDrop = decay(14.5) - decay(15.5);
  assert.ok(earlyDrop < middleDrop, 'ease-in: first second drops less than the middle second');

  for (const minOpacity of [0, 0.1, 0.25, 0.5]) {
    for (const decaySeconds of [15, 30, 180]) {
      const opts = { decaySeconds, minOpacity };
      near(decay(0, opts), 0.8, `fresh @min=${minOpacity} decay=${decaySeconds}`);
      near(decay(decaySeconds, opts), minOpacity, `settled @min=${minOpacity} decay=${decaySeconds}`);
      near(decay(180, opts), minOpacity, `180s @min=${minOpacity} decay=${decaySeconds}`);
      near(decay(decaySeconds / 2, opts), (0.8 + minOpacity) / 2, `midpoint @min=${minOpacity} decay=${decaySeconds}`);
    }
  }
  // 15 s decay is fully settled at 15 s; 180 s decay is still well above the floor at 15 s.
  near(decay(15, { decaySeconds: 15, minOpacity: 0 }), 0, '15s decay window');
  assert.ok(decay(15, { decaySeconds: 180, minOpacity: 0 }) > 0.75);
  // Out-of-range options are clamped, never extrapolated.
  near(decay(1000, { decaySeconds: 1, minOpacity: 0.9 }), 0.5, 'clamped floor');
  near(decay(15, { decaySeconds: 1, minOpacity: 0 }), 0, 'clamped 15 s minimum window');

  // Freshness is the inverse eased progress (1 -> 0), used by the breathing ring.
  near(presence.presenceFreshness(0), 1, 'fresh');
  near(presence.presenceFreshness(30), 0, 'stale');
  near(presence.presenceFreshness(15), 0.5, 'half');
});

test('close zoom smoothly forces markers down to 10% so booth numbers stay readable', () => {
  const resolve = presence.resolvePresenceOpacity;
  const threshold = presence.PRESENCE_CLOSE_ZOOM_THRESHOLD;
  const base = { elapsedSeconds: 0, decaySeconds: 30, minOpacity: 0.15 };

  near(resolve({ ...base, zoom: 1 }), 0.8, 'overview keeps fresh 80%');
  near(resolve({ ...base, zoom: threshold }), 0.1, 'at the close threshold');
  near(resolve({ ...base, zoom: threshold * 2 }), 0.1, 'beyond the close threshold');
  assert.equal(presence.isCloseZoom(threshold), true);
  assert.equal(presence.isCloseZoom(1), false);

  // Already-decayed markers below 10% are never brightened by zooming in.
  near(resolve({ elapsedSeconds: 180, decaySeconds: 30, minOpacity: 0, zoom: threshold }), 0, 'never brighten');
  near(resolve({ elapsedSeconds: 180, decaySeconds: 30, minOpacity: 0.15, zoom: threshold }), 0.1, 'floor capped to 10%');
  near(resolve({ elapsedSeconds: 180, decaySeconds: 30, minOpacity: 0.05, zoom: threshold }), 0.05, 'a 5% floor stays at 5%');

  // The blend band below the threshold is smooth and monotonic (no popping).
  const blend = presence.closeZoomBlend;
  assert.equal(blend(1), 0);
  assert.equal(blend(presence.PRESENCE_CLOSE_ZOOM_BLEND_START), 0);
  assert.equal(blend(threshold), 1);
  let last = -1;
  for (let z = 1; z <= threshold + 0.5; z += 0.05) {
    const value = blend(z);
    assert.ok(value >= last - 1e-12 && value >= 0 && value <= 1, `blend monotonic at ${z.toFixed(2)}`);
    last = value;
  }
  const midZoom = (presence.PRESENCE_CLOSE_ZOOM_BLEND_START + threshold) / 2;
  const mid = resolve({ ...base, zoom: midZoom });
  assert.ok(mid < 0.8 && mid > 0.1, `mid-band zoom (${midZoom}) must sit between 80% and 10%, got ${mid}`);
});

test('marker size specs, low-saturation outline swatches (default none) and overlap fan-out', () => {
  assert.deepEqual([...presence.PRESENCE_MARKER_SIZES], ['compact', 'standard']);
  const compact = presence.presenceMarkerSpec('compact');
  const standard = presence.presenceMarkerSpec('standard');
  assert.ok(compact.avatar < standard.avatar, 'compact avatar must be smaller');
  assert.ok(compact.avatar >= 16 && standard.avatar <= 32);

  assert.equal(presence.PRESENCE_DEFAULT_OUTLINE, 'none');
  const tones = presence.PRESENCE_OUTLINE_TONES;
  assert.equal(tones[0], 'none');
  assert.ok(tones.length - 1 >= 6 && tones.length - 1 <= 8, 'six to eight colored swatches besides none');
  assert.equal(presence.presenceOutlineColor('none'), null);
  for (const tone of tones.slice(1)) {
    const color = presence.presenceOutlineColor(tone);
    assert.match(String(color), /^oklch\(\s*0?\.\d+\s+0?\.(0\d+|1[0-2]\d*)\s+\d+(\.\d+)?\s*\)$/, `${tone} must be a low-chroma oklch swatch`);
  }

  // Same-booth overlap fans out symmetrically around the booth anchor.
  assert.deepEqual(presence.presenceOverlapOffset(0, 1, 20), { x: 0, y: 0 });
  const two = [0, 1].map(i => presence.presenceOverlapOffset(i, 2, 20));
  near(two[0].x, -two[1].x, 'two markers are mirrored');
  assert.ok(two[1].x > 0);
  const groups = presence.groupPresenceByBooth([
    { id: 'u1', boothId: 'A-01' }, { id: 'u2', boothId: 'A-01' }, { id: 'u3', boothId: 'B-02' },
  ]);
  assert.deepEqual(groups.get('A-01')?.map(item => item.id), ['u1', 'u2']);
  assert.equal(groups.get('B-02')?.length, 1);
});

test('avatar stack keeps at most maxVisible slots and folds the rest into +N (freshest first)', () => {
  const people = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, secondsAgo: 80 - i * 10 }));
  const stack = presence.stackPresenceAvatars(people, 4);
  assert.equal(stack.total, 8);
  assert.equal(stack.visible.length, 3, 'three avatars + one +N chip occupy the four slots');
  assert.equal(stack.overflowCount, 5);
  assert.deepEqual(stack.visible.map(item => item.id), ['m7', 'm6', 'm5'], 'freshest teammates are shown first');

  const exact = presence.stackPresenceAvatars(people.slice(0, 4), 4);
  assert.equal(exact.visible.length, 4);
  assert.equal(exact.overflowCount, 0);

  const two = presence.stackPresenceAvatars(people.slice(0, 2), 4);
  assert.equal(two.visible.length, 2);
  assert.equal(two.overflowCount, 0);

  const none = presence.stackPresenceAvatars([], 4);
  assert.deepEqual(none, { visible: [], overflowCount: 0, total: 0 });

  const single = presence.stackPresenceAvatars(people, 1);
  assert.equal(single.visible.length, 0);
  assert.equal(single.overflowCount, 8, 'maxVisible=1 collapses everyone into the +N chip');
  assert.equal(presence.stackPresenceAvatars(people, 0).overflowCount, 8, 'maxVisible is clamped to >= 1');
  assert.equal(presence.stackPresenceAvatars(people, Number.POSITIVE_INFINITY).visible.length, 8, 'Infinity shows everyone');
  assert.equal(people[0].id, 'm0', 'input array must not be mutated');
});

/* ============================================================================
 * 2. #ux-lab presence tab: route, SSR, four marker schemes, controls, map panel
 * ============================================================================ */

test('#ux-lab?tab=presence round-trips through the route parser without breaking d1/d2', async () => {
  const route = await server.ssrLoadModule('/src/lib/ux-lab-route.ts');
  assert.equal(route.parseUxLabHash('#ux-lab?tab=presence').tab, 'presence');
  assert.equal(route.parseUxLabHash('#ux-lab?tab=d2').tab, 'd2');
  assert.equal(route.parseUxLabHash('#ux-lab?tab=bogus').tab, 'd1');
  const formatted = route.formatUxLabHash({ tab: 'presence' });
  assert.equal(formatted, '#ux-lab?tab=presence');
});

test('presence tab renders 4 marker schemes over a dense booth canvas with live controls and map avatar stacks', async () => {
  const pageMod = await server.ssrLoadModule('/src/components/ux-lab/UxLabPage.tsx');
  const UxLabPage = pageMod.default;
  for (const locale of ['zh-CN', 'ja'] as const) {
    setLocale(locale);
    const html = renderToStaticMarkup(createElement(UxLabPage, { initialTab: 'presence' }));
    assert.equal(html.includes('undefined'), false, `${locale} leaked undefined`);
    assert.equal(html.includes('NaN'), false, `${locale} leaked NaN`);
    assert.match(html, /data-presence-lab=""/);
    for (const scheme of ['a', 'b', 'c', 'd']) {
      assert.match(html, new RegExp(`data-presence-scheme="${scheme}"`), `scheme ${scheme} must render (${locale})`);
    }
    // Dense booth canvas with purchased / todo tones and a same-booth overlap.
    const booths = html.match(/data-booth-state="/g) ?? [];
    assert.ok(booths.length >= 4 * 60, `expected >= 60 booths per canvas, got ${booths.length}`);
    assert.match(html, /data-booth-state="bought"/);
    assert.match(html, /data-booth-state="todo"/);
    assert.match(html, /data-presence-overlap="[2-9]"/);
    // Live controls: zoom, decay seconds, min opacity, time scrubber.
    for (const control of ['zoom', 'decay', 'min-opacity', 'elapsed']) {
      assert.match(html, new RegExp(`<input[^>]*type="range"[^>]*data-presence-control="${control}"`), `${control} slider (${locale})`);
    }
    assert.match(html, /data-presence-control="zoom"[^>]*min="0\.6"/);
    assert.match(html, /data-presence-control="decay"[^>]*min="15"[^>]*max="180"|data-presence-control="decay"[^>]*max="180"[^>]*min="15"/);
    assert.match(html, /data-presence-control="min-opacity"[^>]*max="50"|max="50"[^>]*data-presence-control="min-opacity"/);
    assert.match(html, /data-presence-action="zoom-toggle"/);
    assert.match(html, /data-presence-action="play"/);
    assert.match(html, /data-presence-size="compact"/);
    assert.match(html, /data-presence-size="standard"/);
    assert.match(html, /data-presence-outline="none"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-presence-outline="none"/, 'no outline is the default');
    assert.match(html, /data-presence-view="compare"/);
    assert.match(html, /data-presence-view="single"/);
    // Fresh markers at t=0 render at 80% opacity in overview zoom.
    assert.match(html, /opacity:0\.8\b/);
    // Map & route picker panel with avatar stacks and a +N chip that discloses all teammates.
    assert.match(html, /data-presence-map-row="/);
    assert.match(html, /data-presence-overflow="5"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-presence-overflow="5"/);
    assert.match(html, /\+5/);
    assert.match(html, /data-presence-map-empty=""/);
  }
});

test('UX lab top bar exposes the third presence tab and catalogs stay in zh/ja parity', async () => {
  setLocale('zh-CN');
  const pageMod = await server.ssrLoadModule('/src/components/ux-lab/UxLabPage.tsx');
  const html = renderToStaticMarkup(createElement(pageMod.default, { initialTab: 'd1' }));
  const tabs = html.match(/class="ux-lab-tab"/g) ?? [];
  assert.equal(tabs.length, 3, 'D1, D2 and the presence tab');
  const i18nMod = await server.ssrLoadModule('/src/components/ux-lab/i18n.ts');
  const zh = Object.keys(i18nMod.UX_LAB_MESSAGES_ZH).filter(key => key.startsWith('presence.'));
  const ja = Object.keys(i18nMod.UX_LAB_MESSAGES_JA).filter(key => key.startsWith('presence.'));
  assert.ok(zh.length >= 30, 'presence catalog should be comprehensive');
  assert.deepEqual([...ja].sort(), [...zh].sort());
  assert.ok(Object.keys(i18nMod.UX_LAB_MESSAGES_ZH).includes('lab.tab.presence'));
});

test('presence lab files stay modular (<= 350 lines), use OKLCH-only CSS and never leak into the main app bundle', () => {
  const required = [
    'src/lib/field-teammate-presence.ts',
    'src/lib/ux-lab-presence-fixtures.ts',
    'src/components/ux-lab/PresenceWorkbench.tsx',
    'src/components/ux-lab/PresenceControls.tsx',
    'src/components/ux-lab/PresenceCanvas.tsx',
    'src/components/ux-lab/PresenceMarker.tsx',
    'src/components/ux-lab/PresenceMapListPanel.tsx',
    'src/components/ux-lab/i18n-presence-zh.ts',
    'src/components/ux-lab/i18n-presence-ja.ts',
  ];
  for (const rel of required) {
    assert.ok(existsSync(new URL(rel, root)), `${rel} must exist`);
    assert.ok(countLines(rel) <= 350, `${rel} has ${countLines(rel)} lines (<= 350)`);
  }
  const presenceCss = readdirSync(new URL('src/components/ux-lab/', root)).filter(f => /^ux-lab-presence.*\.css$/.test(f));
  assert.ok(presenceCss.length >= 1, 'presence lab needs its own stylesheet');
  for (const file of presenceCss) {
    const rel = `src/components/ux-lab/${file}`;
    assert.ok(countLines(rel) <= 350, `${rel} has ${countLines(rel)} lines (<= 350)`);
    assert.doesNotMatch(readSource(rel), /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${rel} must be OKLCH-only`);
  }
  // The pure domain module is framework-free so production field code can reuse it later.
  const domainSrc = readSource('src/lib/field-teammate-presence.ts');
  assert.doesNotMatch(domainSrc, /from\s+['"]react|ux-lab|\.css['"]/);
  // Only the lazily-loaded ux-lab chunk may import the lab components.
  const appSrc = readSource('src/App.tsx');
  assert.doesNotMatch(appSrc, /Presence(Workbench|Canvas|Marker|Controls|MapListPanel)/);
  for (const entry of ['src/App.tsx', 'src/main.tsx']) {
    assert.doesNotMatch(readSource(entry), /import\s+[^;]*from\s+['"][^'"]*components\/ux-lab\//, `${entry} must not statically import ux-lab`);
  }
  assert.match(appSrc, /const\s+UxLabPage\s*=\s*lazy\(/);
});

/* ============================================================================
 * 3. Track B regression: map template management keeps behaviour and gains a
 *    reserved Wave 6 action slot; activity create panel wiring is intact.
 * ============================================================================ */

test('MapManagement keeps existing library markup and exposes a reserved Wave 6 action slot', async () => {
  const { default: MapManagement } = await server.ssrLoadModule('/src/components/MapManagement.tsx');
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const venue = { id: id(20), name: '東京ビッグサイト', address: '東京都江東区有明3-11-1', description: null, created_at: '2026-11-10T01:00:00.000Z' };
  const hall = { id: id(21), venue_id: venue.id, name: '東１２３' };
  const template = {
    id: id(22), revision: 4, scope: 'team:templates', hallId: hall.id,
    file: { format: 'stallrun.map-template.v1', name: '東１２３ 基本', numbering: { format: 'hyphenated', numberWidth: 2 },
      cells: [{ id: 'a', prefix: 'A', number: 1, split: 'double', geometry: { x: 0, y: 0, width: 0.1, height: 0.1 } }] },
  };
  setLocale('zh-CN');
  const base = { teamName: '测试团', canEdit: true, onEditTemplate() {}, onDeleteTemplate: async () => {},
    onCreateVenue: async () => venue, onCreateHall: async () => hall, onCreateTemplate() {} };
  const html = renderToStaticMarkup(createElement(MapManagement, { ...base, venues: [venue], halls: [hall], templates: [template] }));
  assert.match(html, /class="map-management-link is-edit"/);
  assert.match(html, /aria-label="从团队删除地图模板 東１２３ 基本"/);
  assert.match(html, /map-ux-actions/, 'map cards expose the reserved action-bar slot for Wave 6');

  const sources = ['MapManagement.tsx', 'ActivityMapTemplateTabs.tsx'].map(f => readSource(`src/components/${f}`)).join('\n');
  assert.match(sources, /map-ux-actions/);
});

test('ActivityCreatePanel keeps its schedule / venue wiring while gaining the refined venue step', () => {
  const src = readSource('src/components/ActivityCreatePanel.tsx');
  for (const wiring of ['onDatesChange', 'onHoursChange', 'onLocationsChange', 'onSubmit', 'onCancel', 'evaluateActivityCreateWizard']) {
    assert.match(src, new RegExp(wiring), `${wiring} wiring must remain`);
  }
});
