import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { generateBoothUnits, type EventMapSnapshot } from '../src/domain/index.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import {
  FIELD_MAP_HIT_PAD_MAX_PX,
  FIELD_MAP_HIT_PAD_MIN_PX,
  FIELD_MAP_HIT_TARGET_MIN_PX,
  fieldMapTaskedBoothPadPx,
  hitTestFieldMapBooth,
} from '../src/lib/field-map-hit-test.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function makeTestMap(): EventMapSnapshot {
  const units = generateBoothUnits([
    { id: 'u1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.2, width: 0.04, height: 0.04 } },
    { id: 'u2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.14, y: 0.2, width: 0.04, height: 0.04 } },
    { id: 'u3', prefix: 'A', number: 3, split: 'single', geometry: { x: 0.5, y: 0.5, width: 0.04, height: 0.04 } },
    { id: 'u4a', prefix: 'B', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.7, y: 0.7, width: 0.08, height: 0.04 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  return {
    id: 'refine-map-1',
    eventId: 'ev-1',
    hallId: 'hall-1',
    templateId: 'tpl-1',
    templateVersionId: 'ver-1',
    name: '东1厅',
    createdAt: '2027-01-01T00:00:00Z',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
  };
}

test('fieldMapTaskedBoothPadPx scales modestly at low zoom and clamps between min and max px', () => {
  // Very small booth on screen (6x6px) -> desired (28-6)/2 = 11 -> capped at MAX (11px)
  assert.equal(fieldMapTaskedBoothPadPx(6, 6), FIELD_MAP_HIT_PAD_MAX_PX);
  // Tiny booth (2x2px) -> still strictly capped at MAX (11px), never huge
  assert.equal(fieldMapTaskedBoothPadPx(2, 2), FIELD_MAP_HIT_PAD_MAX_PX);
  // Medium booth (16x16px) -> (28-16)/2 = 6px -> 28px total tap box
  assert.equal(fieldMapTaskedBoothPadPx(16, 16), (FIELD_MAP_HIT_TARGET_MIN_PX - 16) / 2);
  // Large zoomed-in booth (48x48px) -> minimum 4px edge forgiveness
  assert.equal(fieldMapTaskedBoothPadPx(48, 48), FIELD_MAP_HIT_PAD_MIN_PX);
});

test('hitTestFieldMapBooth expands tasked booths modestly at low zoom without hijacking exact or distant taps', () => {
  const map = makeTestMap();
  const canvas = { width: 1000, height: 1000 };
  // scale = 0.25 -> 1000 * 0.25 = 250px total map width; 0.04 booth = 10px x 10px -> padPx = 9px
  const scale = 0.25;
  const tasked = new Set(['A-01', 'A-02', 'B-01ab']);
  const joinedHalves = map.units.filter(u => u.prefix === 'B');
  const joinedBooth: FieldJoinedBooth = {
    id: 'joined-b1',
    code: 'B-01ab',
    halves: [joinedHalves[0], joinedHalves[1]],
    area: { x: 0.7, y: 0.7, width: 0.08, height: 0.04 },
  };
  const joinedByHalf = new Map<string, FieldJoinedBooth>(
    joinedBooth.halves.map(h => [h.id, joinedBooth]),
  );

  const base = {
    map,
    canvas,
    scale,
    joinedByHalf,
    selectable: (code: string) => tasked.has(code),
    expandForTasked: true,
    isTasked: (code: string) => tasked.has(code),
  };

  // 1. Exact hit on A-02 wins even when right next to A-01's expanded edge
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.145, y: 0.22 } }), 'A-02');

  // 2. Slight miss 6px left of A-01 (left edge = 0.1 * 250 = 25px; tap at 19px = 0.076) hits A-01
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.076, y: 0.22 } }), 'A-01');

  // 3. Tap 14px left of A-01 (11px = 0.044) exceeds 9px pad -> must NOT mis-trigger A-01
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.044, y: 0.22 } }), undefined);

  // 4. Non-tasked booth A-03 is never hit (exact or padded)
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.52, y: 0.52 } }), undefined);

  // 5. Joined booth B-01ab expands cleanly around combined bounding box (top edge y=0.7 -> 175px; tap at 169px = 0.676)
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.74, y: 0.676 } }), 'B-01ab');

  // 6. Managed mode (`expandForTasked: false`) stays strictly exact
  assert.equal(hitTestFieldMapBooth({ ...base, expandForTasked: false, point: { x: 0.076, y: 0.22 } }), undefined);
});

test('hitTestFieldMapBooth respects diagonal split triangle geometry so empty opposing half does not trigger tasked half', () => {
  const units = generateBoothUnits([
    { id: 'diag1', prefix: 'D', number: 1, split: 'double', splitDirection: 'diagonal', geometry: { x: 0.2, y: 0.2, width: 0.1, height: 0.1 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const diagMap: EventMapSnapshot = {
    id: 'diag-map',
    eventId: 'ev-1',
    hallId: 'hall-1',
    templateId: 'tpl-1',
    templateVersionId: 'ver-1',
    name: '东1厅',
    createdAt: '2027-01-01T00:00:00Z',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
  };
  // High zoom: 1000 * 1.0 = 1000px map -> cell is 100x100px, padPx = 4px
  const tasked = new Set([units[0].code]); // only half 'a' (bottom-left triangle) has tasks
  const base = {
    map: diagMap,
    canvas: { width: 1000, height: 1000 },
    scale: 1,
    joinedByHalf: new Map(),
    selectable: (code: string) => tasked.has(code),
    expandForTasked: true,
    isTasked: (code: string) => tasked.has(code),
  };

  // Tapping deep inside the empty opposing triangle (top-right corner: x=0.29, y=0.21 -> ~56px away from diagonal seam!) MUST NOT hit half 'a'
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.29, y: 0.21 } }), undefined);
  // Tapping inside half 'a' (bottom-left: x=0.22, y=0.28) hits half 'a'
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.22, y: 0.28 } }), units[0].code);
  // Tapping 2px outside half 'a' across the diagonal seam (midpoint 0.25,0.25 + (0.001, -0.001) -> ~1.4px <= 4px) hits half 'a'
  assert.equal(hitTestFieldMapBooth({ ...base, point: { x: 0.251, y: 0.249 } }), units[0].code);
});

test('low-tier map drawer omits products and notes while preserving middle/high and locate animation wiring', () => {
  const liveFieldTsx = read('src/components/LiveFieldPage.tsx');
  const viewportTsx = read('src/components/FieldMapViewport.tsx');
  const sheetCss = read('src/components/field-detail-sheet.css');
  const mapCss = read('src/components/field-map-viewport.css');

  // FieldRouteNoteBar only mounts at middle, never at low
  assert.match(liveFieldTsx, /effectiveMapSheetLevel === 'middle' && \(\s*<FieldRouteNoteBar/);
  assert.doesNotMatch(liveFieldTsx, /effectiveMapSheetLevel === 'low' \|\| effectiveMapSheetLevel === 'middle'/);

  // Low-tier CSS hides everything except .booth-purchase in .field-detail-sections
  assert.match(sheetCss, /\.field-sheet\[data-map-level="low"\]\s+\.field-detail-sections\s*>\s*:not\(\.booth-purchase\)\s*\{\s*display:\s*none;/);

  // Todo double-tap (locateTask), detail booth locate, and direct map booth tap pass animateLocate = true
  const mapActionsTsx = read('src/components/live-field/fieldMapActions.tsx');
  assert.match(liveFieldTsx, /focusMapBooth\(row\.eventMapId,\s*row\.boothCode,\s*row\.joinedBoothCodes,\s*tab !== 'map',\s*false,\s*undefined,\s*true\)/);
  assert.match(liveFieldTsx, /focusMapBooth\(targetMapId,\s*row\.boothCode,\s*row\.joinedBoothCodes,\s*false,\s*true,\s*undefined,\s*true\)/);
  assert.match(mapActionsTsx, /focusMapBooth\(booth\.mapId,\s*booth\.code,\s*booth\.aliases,\s*false,\s*false,\s*undefined,\s*true\)/);
  assert.match(mapActionsTsx, /focusMapBooth\(stop\.mapId,\s*stop\.boothCode,\s*undefined,\s*false,\s*false,\s*undefined,\s*true\)/);

  // Locate single-click triggers focusEffect in FieldMapViewport and uses hitTestFieldMapBooth
  assert.match(viewportTsx, /hitTestFieldMapBooth\(/);
  assert.match(viewportTsx, /focusEffect=\{activeFocusEffect\}/);
  assert.match(viewportTsx, /triggerFocusEffect\(/);

  // 10s crosshair fade-out CSS exists and never uses infinite after beacon
  assert.match(mapCss, /field-map-focus-crosshair/);
  assert.match(mapCss, /\b10s\b/);
  const beaconSection = mapCss.slice(mapCss.indexOf('field-map-target-beacon'));
  assert.doesNotMatch(beaconSection, /\binfinite\b/);
});

test('FieldMapCanvas renders 4-edge full-map translucent crosshair and converging beacon for focusEffect', async () => {
  const map = makeTestMap();
  const server = await createServer({
    root: process.cwd(),
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { default: FieldMapCanvas } = await server.ssrLoadModule('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');
    const html = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 1,
      open() {},
      focusEffect: {
        key: 'refine-map-1:A-01:loc:1',
        code: 'A-01',
        area: { x: 0.1, y: 0.2, width: 0.04, height: 0.04 },
        point: { x: 0.12, y: 0.22 },
      },
    }));

    assert.match(html, /class="field-map-focus-crosshair"/, 'must render full-map 4-edge crosshair group');
    assert.match(html, /class="field-map-target-beacon"/, 'must render converging beacon group');
    // 4 outer bands + 1 booth lock frame (5 rects inside crosshair) and 8 border extension lines
    const crosshairMatch = html.match(/<g[^>]*class="field-map-focus-crosshair"[^>]*>[\s\S]*?<\/g>/);
    assert.ok(crosshairMatch, 'crosshair group markup must be present');
    const lineCount = (crosshairMatch[0].match(/<line\b/g) ?? []).length;
    assert.ok(lineCount >= 4, `expected at least 4 edge extension lines, got ${lineCount}`);
  } finally {
    await server.close();
  }
});
