import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import type { EventMapRow, HallRow, MapReplacementPreview } from '../src/lib/event-maps.ts';
import type { EventMapHallConfiguration } from '../src/lib/map-management.ts';
import type { MultiDayConflict, NumberedEventDay } from '../src/lib/map-multiday.ts';
import { mapsDialogsZh } from '../src/i18n/maps-dialogs-zh.ts';
import { mapsDialogsJa } from '../src/i18n/maps-dialogs-ja.ts';
import { mapsDialogsEn } from '../src/i18n/maps-dialogs-en.ts';
import { mapsManageZh } from '../src/i18n/maps-manage-zh.ts';
import { mapsManageJa } from '../src/i18n/maps-manage-ja.ts';
import { mapsManageEn } from '../src/i18n/maps-manage-en.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const TEAM_ID = '00000000-0000-4000-8000-000000000101';
const EVENT_ID = '00000000-0000-4000-8000-000000000102';
const VENUE_ID = '00000000-0000-4000-8000-000000000201';
const HALL_UNIV: HallRow = { id: '00000000-0000-4000-8000-000000000301', name: '東123', venue_id: VENUE_ID };
const HALL_OVER: HallRow = { id: '00000000-0000-4000-8000-000000000302', name: '東456', venue_id: VENUE_ID };
const HALL_DRAFT: HallRow = { id: '00000000-0000-4000-8000-000000000303', name: '西12', venue_id: VENUE_ID };
const HALL_CLOSED: HallRow = { id: '00000000-0000-4000-8000-000000000304', name: '南12', venue_id: VENUE_ID };

const DAYS: readonly NumberedEventDay[] = [
  { date: '2026-12-30', number: 1 },
  { date: '2026-12-31', number: 2 },
];

function makeSampleTemplate(cells: MapTemplateFile['cells'] = [
  { id: 'c1', prefix: 'あ', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.1, y: 0.1, width: 0.08, height: 0.08 } },
  { id: 'c2', prefix: 'い', number: 12, split: 'single', geometry: { x: 0.2, y: 0.1, width: 0.08, height: 0.08 } },
  { id: 'c3', prefix: 'A', number: 5, split: 'double', splitDirection: 'vertical', geometry: { x: 0.3, y: 0.1, width: 0.08, height: 0.08 } },
  { id: 'c4', prefix: 'B', number: 18, split: 'single', geometry: { x: 0.4, y: 0.1, width: 0.08, height: 0.08 } },
  { id: 'c5', prefix: 'C', number: 9, split: 'single', geometry: { x: 0.5, y: 0.1, width: 0.08, height: 0.08 } },
]): CloudMapDraft {
  return {
    id: '00000000-0000-4000-8000-000000000401',
    teamId: TEAM_ID,
    revision: 2,
    scope: `team:${TEAM_ID}`,
    hallId: HALL_UNIV.id,
    venueId: VENUE_ID,
    savedAt: '2026-12-20T00:00:00.000Z',
    file: {
      format: MAP_TEMPLATE_FILE_FORMAT,
      name: '東123標準圖',
      numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
      cells,
    },
  };
}

function makeMatrixFixtures() {
  const draft = makeSampleTemplate();
  const venue = { id: VENUE_ID, name: '東京ビッグサイト' };
  const halls = [HALL_UNIV, HALL_OVER, HALL_DRAFT, HALL_CLOSED];

  const configurations: EventMapHallConfiguration[] = [
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_UNIV, eventDay: '2026-12-30', configurationRevision: 1, publishedMapId: 'map-u1', updatedAt: '2026-12-20T00:00:00Z' },
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_UNIV, eventDay: '2026-12-31', configurationRevision: 1, publishedMapId: 'map-u2', updatedAt: '2026-12-20T00:00:00Z' },
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_OVER, eventDay: '2026-12-30', configurationRevision: 1, publishedMapId: 'map-o1', updatedAt: '2026-12-20T00:00:00Z' },
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_OVER, eventDay: '2026-12-31', configurationRevision: 1, publishedMapId: 'map-o2', updatedAt: '2026-12-20T00:00:00Z' },
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_DRAFT, eventDay: '2026-12-30', configurationRevision: 1, draft, updatedAt: '2026-12-20T00:00:00Z' },
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_DRAFT, eventDay: '2026-12-31', configurationRevision: 1, updatedAt: '2026-12-20T00:00:00Z' },
    // HALL_CLOSED is associated ONLY on Day 2 -> Day 1 must classify as 'closed'
    { teamId: TEAM_ID, eventId: EVENT_ID, venue, hall: HALL_CLOSED, eventDay: '2026-12-31', configurationRevision: 1, publishedMapId: 'map-c2', updatedAt: '2026-12-20T00:00:00Z' },
  ];

  const publishedMaps: EventMapRow[] = [
    { id: 'map-u1', name: '東123', event_day: '2026-12-30', published_booth_count: 120, template_version_id: 'ver-u', hall: { id: HALL_UNIV.id, name: HALL_UNIV.name, venue }, template: { version: 1 } },
    { id: 'map-u2', name: '東123', event_day: '2026-12-31', published_booth_count: 120, template_version_id: 'ver-u', hall: { id: HALL_UNIV.id, name: HALL_UNIV.name, venue }, template: { version: 1 } },
    { id: 'map-o1', name: '東456 D1', event_day: '2026-12-30', published_booth_count: 90, template_version_id: 'ver-o1', hall: { id: HALL_OVER.id, name: HALL_OVER.name, venue }, template: { version: 1 } },
    { id: 'map-o2', name: '東456 D2', event_day: '2026-12-31', published_booth_count: 88, template_version_id: 'ver-o2', hall: { id: HALL_OVER.id, name: HALL_OVER.name, venue }, template: { version: 2 } },
    { id: 'map-c2', name: '南12 D2', event_day: '2026-12-31', published_booth_count: 60, template_version_id: 'ver-c2', hall: { id: HALL_CLOSED.id, name: HALL_CLOSED.name, venue }, template: { version: 1 } },
  ];

  const contentHashes = new Map<string, string>([
    ['map-u1', 'hash-univ'],
    ['map-u2', 'hash-univ'],
    ['map-o1', 'hash-over-d1'],
    ['map-o2', 'hash-over-d2'],
    ['map-c2', 'hash-closed-d2'],
  ]);

  return { halls, days: DAYS, configurations, publishedMaps, contentHashes };
}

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
  await server.close();
});

// ============================================================================
// 1. Pure helpers: map-matrix-view.ts
// ============================================================================

test('B3-1: buildActivityCrossDayMatrix classifies universal, override, draft, empty, and closed cells accurately', async () => {
  const mod = await server.ssrLoadModule('/src/lib/map-matrix-view.ts');
  assert.equal(typeof mod.buildActivityCrossDayMatrix, 'function', 'map-matrix-view.ts must export buildActivityCrossDayMatrix');

  const fixtures = makeMatrixFixtures();
  const matrix = mod.buildActivityCrossDayMatrix(fixtures);

  assert.equal(matrix.rows.length, 4);
  assert.equal(matrix.openSlots, 7, 'openSlots must count all non-closed hall x day slots (7 of 8)');
  assert.equal(matrix.overrideCount, 2, 'overrideCount must count diverged override cells (2)');

  const rowByHall = new Map<string, { cells: Array<{ day: string; scope: string }> }>(
    matrix.rows.map((r: { hallId: string; cells: Array<{ day: string; scope: string }> }) => [r.hallId, r]),
  );

  assert.deepEqual(
    rowByHall.get(HALL_UNIV.id)?.cells.map(c => c.scope),
    ['universal', 'universal'],
    'same content hash across multi-day maps must classify as universal',
  );
  assert.deepEqual(
    rowByHall.get(HALL_OVER.id)?.cells.map(c => c.scope),
    ['override', 'override'],
    'diverged content hashes across multi-day maps must classify as override',
  );
  assert.deepEqual(
    rowByHall.get(HALL_DRAFT.id)?.cells.map(c => c.scope),
    ['draft', 'empty'],
    'draft-only day -> draft, associated day with neither map nor draft -> empty',
  );
  assert.deepEqual(
    rowByHall.get(HALL_CLOSED.id)?.cells.map(c => c.scope),
    ['closed', 'universal'],
    'unassociated day for hall associated elsewhere -> closed',
  );

  // Legacy hall with publishedMaps only (no configurations) must classify unassociated days as 'closed'
  // and must fall back to EventMapRow.template_content_hash when contentHashes omits map IDs.
  const venue = { id: VENUE_ID, name: '東京ビッグサイト' };
  const legacyMatrix = mod.buildActivityCrossDayMatrix({
    halls: [HALL_CLOSED, HALL_UNIV],
    days: DAYS,
    configurations: [],
    publishedMaps: [
      { id: 'legacy-c2', name: '南12 D2', event_day: '2026-12-31', published_booth_count: 60, template_version_id: 'ver-lc2', template_content_hash: 'h-lc2', hall: { id: HALL_CLOSED.id, name: HALL_CLOSED.name, venue }, template: { version: 1 } },
      { id: 'legacy-u1', name: '東123 D1', event_day: '2026-12-30', published_booth_count: 120, template_version_id: 'ver-lu1', template_content_hash: 'h-shared', hall: { id: HALL_UNIV.id, name: HALL_UNIV.name, venue }, template: { version: 1 } },
      { id: 'legacy-u2', name: '東123 D2', event_day: '2026-12-31', published_booth_count: 120, template_version_id: 'ver-lu2', template_content_hash: 'h-shared', hall: { id: HALL_UNIV.id, name: HALL_UNIV.name, venue }, template: { version: 2 } },
    ],
    contentHashes: new Map(),
  });
  const legacyByHall = new Map<string, { cells: Array<{ scope: string }> }>(
    legacyMatrix.rows.map((r: { hallId: string; cells: Array<{ scope: string }> }) => [r.hallId, r]),
  );
  assert.deepEqual(
    legacyByHall.get(HALL_CLOSED.id)?.cells.map(c => c.scope),
    ['closed', 'universal'],
    'legacy hall published on Day 2 without configurations must mark Day 1 as closed',
  );
  assert.deepEqual(
    legacyByHall.get(HALL_UNIV.id)?.cells.map(c => c.scope),
    ['universal', 'universal'],
    'matching EventMapRow.template_content_hash must classify multi-day maps as universal even when contentHashes misses',
  );
});

test('B3-2: buildBoothSeparatorPreviewSamples extracts 1..4 distinct real previews with exact split tokens and empty fallback', async () => {
  const mod = await server.ssrLoadModule('/src/lib/map-matrix-view.ts');
  assert.equal(typeof mod.buildBoothSeparatorPreviewSamples, 'function', 'map-matrix-view.ts must export buildBoothSeparatorPreviewSamples');

  const tpl = makeSampleTemplate();

  const hyphenSamples = mod.buildBoothSeparatorPreviewSamples(tpl, true);
  assert.equal(hyphenSamples.length, 4, 'default maxSamples should return up to 4 distinct booth samples');
  assert.equal(new Set(hyphenSamples.map((s: { full: string }) => s.full)).size, 4, 'samples must be distinct');
  for (const s of hyphenSamples) {
    assert.equal(s.separator, '-');
    assert.equal(`${s.prefixAndBlock}${s.separator}${s.numberAndSuffix}`, s.full);
    assert.ok(s.prefixAndBlock.length > 0 && s.numberAndSuffix.length > 0);
  }

  const compactSamples = mod.buildBoothSeparatorPreviewSamples(tpl, false);
  assert.equal(compactSamples.length, 4);
  for (const s of compactSamples) {
    assert.equal(s.separator, '');
    assert.equal(`${s.prefixAndBlock}${s.separator}${s.numberAndSuffix}`, s.full);
    assert.equal(s.full.includes('-'), false);
  }

  // Respects explicit maxSamples
  const twoSamples = mod.buildBoothSeparatorPreviewSamples(tpl, true, 2);
  assert.equal(twoSamples.length, 2);

  // Graceful fallback when template has zero cells
  const emptyTpl = makeSampleTemplate([]);
  const fallbackHyphen = mod.buildBoothSeparatorPreviewSamples(emptyTpl, true);
  assert.ok(fallbackHyphen.length >= 1 && fallbackHyphen.length <= 4, 'empty template must return graceful fallback sample(s)');
  assert.equal(fallbackHyphen[0].separator, '-');
  assert.equal(
    `${fallbackHyphen[0].prefixAndBlock}${fallbackHyphen[0].separator}${fallbackHyphen[0].numberAndSuffix}`,
    fallbackHyphen[0].full,
  );
});

test('B3-3: validateDroppedTemplateFile validates .zip and .json case-insensitively and rejects unsupported extensions', async () => {
  const mod = await server.ssrLoadModule('/src/lib/map-matrix-view.ts');
  assert.equal(typeof mod.validateDroppedTemplateFile, 'function', 'map-matrix-view.ts must export validateDroppedTemplateFile');

  assert.deepEqual(mod.validateDroppedTemplateFile({ name: 'c109-bigsight.zip' }), { valid: true, format: 'zip' });
  assert.deepEqual(mod.validateDroppedTemplateFile({ name: 'EAST_123.ZIP' }), { valid: true, format: 'zip' });
  assert.deepEqual(mod.validateDroppedTemplateFile({ name: 'east123.json' }), { valid: true, format: 'json' });
  assert.deepEqual(mod.validateDroppedTemplateFile({ name: 'HallMap.JSON' }), { valid: true, format: 'json' });

  for (const bad of ['floor.png', 'notes.txt', 'booths.xlsx', 'noextension', '']) {
    assert.equal(mod.validateDroppedTemplateFile({ name: bad }).valid, false, `${bad || '<empty>'} must be rejected`);
  }
});

// ============================================================================
// 2. Trilingual SSR: Matrix, DropZone, ReplacementStatusCard, ApplyPreferencesPanel
// ============================================================================

test('B3-4: MapCrossDayMatrix, MapTemplateDropZone, MapReplacementStatusCard, and MapApplyPreferencesPanel SSR across zh-CN/ja/en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const matrixMod = await server.ssrLoadModule('/src/lib/map-matrix-view.ts');
  const { default: MapCrossDayMatrix } = await server.ssrLoadModule('/src/components/map-workbench/MapCrossDayMatrix.tsx');
  const { default: MapTemplateDropZone } = await server.ssrLoadModule('/src/components/map-workbench/MapTemplateDropZone.tsx');
  const { default: MapReplacementStatusCard } = await server.ssrLoadModule('/src/components/map-workbench/MapReplacementStatusCard.tsx');
  const { default: MapApplyPreferencesPanel } = await server.ssrLoadModule('/src/components/map-workbench/MapApplyPreferencesPanel.tsx');

  const fixtures = makeMatrixFixtures();
  const matrix = matrixMod.buildActivityCrossDayMatrix(fixtures);
  const template = makeSampleTemplate();

  const clearPreview: MapReplacementPreview = {
    template_version_id: 'ver-1',
    blocked: [],
    matched_count: 18,
    booth_count: 24,
  };
  const blockedPreview: MapReplacementPreview = {
    template_version_id: 'ver-1',
    blocked: ['A-01a', 'B-12b'],
    matched_count: 16,
    booth_count: 24,
  };
  const multiConflicts: MultiDayConflict[] = [
    { day: '2026-12-30', dayNumber: 1, mapId: 'map-o1', blocked: ['C-03a'] },
    { day: '2026-12-31', dayNumber: 2, mapId: 'map-o2', blocked: ['D-09b'] },
  ];

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      // 1) MapCrossDayMatrix renders collapsible details + all 5 data-scope states
      const matrixHtml = renderToStaticMarkup(createElement(MapCrossDayMatrix, {
        matrix,
        days: DAYS,
        activeHallId: HALL_UNIV.id,
        activeDay: '2026-12-30',
        defaultOpen: true,
        onSelectCell() {},
      }));
      assert.match(matrixHtml, /<details\b/, `MapCrossDayMatrix (${locale}) must render collapsible <details>`);
      for (const scope of ['universal', 'override', 'draft', 'empty', 'closed']) {
        assert.ok(
          matrixHtml.includes(`data-scope="${scope}"`),
          `MapCrossDayMatrix (${locale}) must render data-scope="${scope}"`,
        );
      }
      assert.ok(matrixHtml.includes('東123') && matrixHtml.includes('南12'), `MapCrossDayMatrix (${locale}) missing hall labels`);
      assert.equal(matrixHtml.includes('undefined'), false, `MapCrossDayMatrix (${locale}) leaked undefined`);

      // 2) MapTemplateDropZone renders data-phase states & .zip,.json input
      for (const phase of ['idle', 'over', 'parsing', 'rejected'] as const) {
        const dropHtml = renderToStaticMarkup(createElement(MapTemplateDropZone, {
          phase,
          disabled: false,
          onSelectFile() {},
        }));
        assert.ok(dropHtml.includes(`data-phase="${phase}"`), `MapTemplateDropZone (${locale}) missing data-phase="${phase}"`);
        assert.match(dropHtml, /<input\b[^>]*type="file"/, `MapTemplateDropZone (${locale}) missing file input`);
        assert.match(dropHtml, /accept="[^"]*\.zip[^"]*\.json|accept="[^"]*\.json[^"]*\.zip/, `MapTemplateDropZone (${locale}) file input must accept .zip,.json`);
        assert.equal(dropHtml.includes('undefined'), false, `MapTemplateDropZone (${locale}/${phase}) leaked undefined`);
      }

      // 3) MapReplacementStatusCard: clear (version guard + clear match copy), single-day blocked, multi-day blocked
      const clearHtml = renderToStaticMarkup(createElement(MapReplacementStatusCard, {
        preview: clearPreview,
      }));
      assert.ok(clearHtml.includes('18') && clearHtml.includes('24'), `MapReplacementStatusCard clear (${locale}) missing matched/total counts 18 & 24`);
      assert.equal(clearHtml.includes('18 / 24'), false, `MapReplacementStatusCard clear (${locale}) must not display ambiguous 18 / 24 fraction`);
      const guardPattern = locale === 'ja' ? /保持|旧版|公開済/ : locale === 'en' ? /preserved|kept|version/i : /保留|原发布版本|旧版/;
      assert.match(clearHtml, guardPattern, `MapReplacementStatusCard clear (${locale}) missing version-preservation guard copy`);
      assert.equal(clearHtml.includes('undefined'), false, `MapReplacementStatusCard clear (${locale}) leaked undefined`);

      const blockedHtml = renderToStaticMarkup(createElement(MapReplacementStatusCard, {
        preview: blockedPreview,
      }));
      assert.match(blockedHtml, /role="alert"/, `MapReplacementStatusCard single blocked (${locale}) must have role="alert"`);
      assert.ok(blockedHtml.includes('A-01a') && blockedHtml.includes('B-12b'), `MapReplacementStatusCard single blocked (${locale}) missing blocked booth chips`);
      assert.equal(blockedHtml.includes('undefined'), false);

      const multiHtml = renderToStaticMarkup(createElement(MapReplacementStatusCard, {
        multiDayConflicts: multiConflicts,
      }));
      assert.match(multiHtml, /role="alert"/, `MapReplacementStatusCard multiDayConflicts (${locale}) must have role="alert"`);
      assert.ok(multiHtml.includes('C-03a') && multiHtml.includes('D-09b'), `MapReplacementStatusCard multiDayConflicts (${locale}) missing blocked booth chips`);
      assert.equal(multiHtml.includes('undefined'), false);

      // 4) MapApplyPreferencesPanel renders multi-sample separator preview strip with highlighted separator token
      const prefsHyphenHtml = renderToStaticMarkup(createElement(MapApplyPreferencesPanel, {
        template,
        hall: HALL_UNIV,
        selectedDays: DAYS,
        uniformName: '東123',
        onUniformNameChange() {},
        uniformHyphenated: true,
        onUniformHyphenatedChange() {},
        perDayOverrides: {},
        onPerDayOverridesChange() {},
      }));
      assert.match(
        prefsHyphenHtml,
        /map-apply-sep-preview|map-sep-preview|sep-preview-strip/,
        `MapApplyPreferencesPanel (${locale}) must render multi-sample separator preview strip`,
      );
      assert.ok(
        prefsHyphenHtml.includes('あ') && prefsHyphenHtml.includes('い') && prefsHyphenHtml.includes('05a'),
        `MapApplyPreferencesPanel (${locale}) must preview multiple distinct booth samples from template.file.cells`,
      );
      assert.match(
        prefsHyphenHtml,
        /<(?:span|mark|i|em)\b[^>]*class="[^"]*(?:sep-token|sep-highlight|separator)[^"]*"[^>]*>-<\/(?:span|mark|i|em)>/,
        `MapApplyPreferencesPanel (${locale}) must highlight '-' separator token when uniformHyphenated=true`,
      );
      assert.equal(prefsHyphenHtml.includes('undefined'), false);

      const prefsCompactHtml = renderToStaticMarkup(createElement(MapApplyPreferencesPanel, {
        template,
        hall: HALL_UNIV,
        selectedDays: DAYS,
        uniformName: '東123',
        onUniformNameChange() {},
        uniformHyphenated: false,
        onUniformHyphenatedChange() {},
        perDayOverrides: {},
        onPerDayOverridesChange() {},
      }));
      assert.doesNotMatch(
        prefsCompactHtml,
        /<(?:span|mark|i|em)\b[^>]*class="[^"]*(?:sep-token|sep-highlight|separator)[^"]*"[^>]*>-<\/(?:span|mark|i|em)>/,
        `MapApplyPreferencesPanel (${locale}) must not highlight '-' token when uniformHyphenated=false`,
      );
      assert.equal(prefsCompactHtml.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

// ============================================================================
// 3. Line caps, OKLCH CSS tokens, and trilingual i18n / terminology guards
// ============================================================================

test('B3-5: Map Matrix line caps, OKLCH-only CSS, i18n parity, and zh-CN passphrase terminology guard', () => {
  assert.ok(countLines('src/components/MapManagement.tsx') < 2000, 'MapManagement.tsx must stay < 2000 lines');
  assert.ok(countLines('src/components/MapDraftWorkbench.tsx') < 1200, 'MapDraftWorkbench.tsx must stay < 1200 lines');

  const newFiles = [
    'src/lib/map-matrix-view.ts',
    'src/components/map-workbench/MapCrossDayMatrix.tsx',
    'src/components/map-workbench/MapTemplateDropZone.tsx',
    'src/components/map-workbench/MapReplacementStatusCard.tsx',
    'src/components/map-workbench/map-matrix-upgrade.css',
  ];
  for (const rel of newFiles) {
    assert.ok(fileExists(rel), `${rel} must exist`);
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
  }

  const upgradeCss = stripCssComments(readSource('src/components/map-workbench/map-matrix-upgrade.css'));
  assert.doesNotMatch(
    upgradeCss,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'map-matrix-upgrade.css must use OKLCH / --ui-* tokens only (zero hardcoded hex/rgb/hsl)',
  );

  for (const rel of [
    'src/i18n/maps-dialogs-zh.ts',
    'src/i18n/maps-dialogs-ja.ts',
    'src/i18n/maps-dialogs-en.ts',
    'src/i18n/maps-manage-zh.ts',
    'src/i18n/maps-manage-ja.ts',
    'src/i18n/maps-manage-en.ts',
  ]) {
    assert.ok(countLines(rel) <= 350, `${rel} must stay <= 350 lines`);
  }

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
  for (const [name, zhObj, jaObj, enObj] of [
    ['maps-dialogs', mapsDialogsZh, mapsDialogsJa, mapsDialogsEn],
    ['maps-manage', mapsManageZh, mapsManageJa, mapsManageEn],
  ] as const) {
    const zhKeys = Object.keys(zhObj).sort();
    const jaKeys = Object.keys(jaObj).sort();
    const enKeys = Object.keys(enObj).sort();
    assert.deepEqual(jaKeys, zhKeys, `${name} ja keys must match zh keys`);
    assert.deepEqual(enKeys, zhKeys, `${name} en keys must match zh keys`);
    for (const key of zhKeys) {
      const zh = (zhObj as Record<string, string>)[key];
      const ja = (jaObj as Record<string, string>)[key];
      const en = (enObj as Record<string, string>)[key];
      assert.ok(typeof zh === 'string' && zh.trim().length > 0, `${name} zh.${key} must be non-empty`);
      assert.ok(typeof ja === 'string' && ja.trim().length > 0, `${name} ja.${key} must be non-empty`);
      assert.ok(typeof en === 'string' && en.trim().length > 0, `${name} en.${key} must be non-empty`);
      assert.equal(zh.includes('口令'), false, `${name} zh.${key} must never use 口令 (use 暗号)`);
      assert.equal(zh.includes('合言葉'), false, `${name} zh.${key} must never use 合言葉 (use 暗号)`);
      assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `${name} ja.${key} placeholders must match zh`);
      assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `${name} en.${key} placeholders must match zh`);
    }
  }
});
