import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { setLocale } from '../src/i18n/index.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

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
 * 1. Route defaults, lazy-loading isolation, strict <= 400 lines & OKLCH tokens
 * ============================================================================ */

test('#ux-lab lands on nextgen suite by default while keeping parseUxLabHash backward-compatible', async () => {
  const routeMod = await server.ssrLoadModule('/src/lib/ux-lab-route.ts');

  // Legacy parseUxLabHash invariant preserved 100%
  assert.deepEqual(routeMod.parseUxLabHash('#ux-lab'), {
    active: true,
    tab: 'd1',
    scheme: 'a',
    teamId: null,
  });

  // Landing resolver defaults bare #ux-lab to nextgen, honors explicit ?tab=d1|d2|presence
  assert.equal(routeMod.resolveUxLabLandingTab('#ux-lab'), 'nextgen');
  assert.equal(routeMod.resolveUxLabLandingTab('#ux-lab?studio=field'), 'nextgen');
  assert.equal(routeMod.resolveUxLabLandingTab('#ux-lab?tab=d1'), 'd1');
  assert.equal(routeMod.resolveUxLabLandingTab('#ux-lab?tab=d2'), 'd2');
  assert.equal(routeMod.resolveUxLabLandingTab('#ux-lab?tab=presence'), 'presence');
  assert.equal(routeMod.parseUxLabStudio('#ux-lab'), 'command');
  assert.equal(routeMod.parseUxLabStudio('#ux-lab?studio=tasks'), 'tasks');
  assert.equal(routeMod.parseUxLabStudio('#ux-lab?studio=field'), 'field');
  assert.equal(routeMod.parseUxLabStudio('#ux-lab?studio=unknown'), 'command');
});

test('UxLabPage lazily imports NextgenLabShell and every file in nextgen/ obeys <= 400 lines and OKLCH CSS', () => {
  const uxLabPageSrc = readSource('src/components/ux-lab/UxLabPage.tsx');
  assert.match(
    uxLabPageSrc,
    /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/nextgen\/NextgenLabShell\.tsx['"]\s*\)\s*\)/,
    'UxLabPage must lazy-load NextgenLabShell so legacy tabs and formal routes pay zero sync JS cost',
  );
  assert.ok(countLines('src/components/ux-lab/UxLabPage.tsx') <= 350, 'UxLabPage.tsx must stay <= 350 lines');

  const nextgenDir = new URL('src/components/ux-lab/nextgen/', root);
  assert.ok(existsSync(nextgenDir), 'src/components/ux-lab/nextgen/ must exist');

  const requiredFiles = [
    'NextgenLabShell.tsx',
    'CommandTowerStudio.tsx',
    'EventStudioNext.tsx',
    'MapMatrixStudio.tsx',
    'TaskHubStudio.tsx',
    'AiAutofillPanelNext.tsx',
    'LiveFieldStudio.tsx',
    'SettlementHandoffStudio.tsx',
    'nextgen-lab.css',
    'nextgen-studios-a.css',
    'nextgen-studios-b.css',
  ];
  for (const name of requiredFiles) {
    assert.ok(existsSync(new URL(name, nextgenDir)), `expected nextgen studio file ${name}`);
  }

  const allFiles = readdirSync(nextgenDir)
    .filter(f => /\.(ts|tsx|css)$/.test(f))
    .map(f => join('src/components/ux-lab/nextgen', f).replace(/\\/g, '/'));

  for (const rel of allFiles) {
    const lines = countLines(rel);
    assert.ok(lines <= 400, `${rel} has ${lines} lines (strict modular cap <= 400 lines)`);
    if (rel.endsWith('.css')) {
      const css = readSource(rel);
      assert.doesNotMatch(
        css,
        /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
        `${rel} must use OKLCH --ui-* tokens / oklch() only (zero hardcoded hex/rgb/hsl)`,
      );
    }
  }
});

/* ============================================================================
 * 2. Pure domain verification across all 6 Next-Gen Studios
 * ============================================================================ */

test('Next-Gen pure domain covers Studios 1-6 including 11-item multi-client booth & relative deferral', async () => {
  const fixtures = await server.ssrLoadModule('/src/components/ux-lab/nextgen/nextgen-fixtures.ts');
  const model = await server.ssrLoadModule('/src/components/ux-lab/nextgen/nextgen-model.ts');

  // Studio 1: Hall heat & cross-hall dispatch broadcast
  const halls = fixtures.createInitialHallHeats();
  const summary = model.summarizeHallProgress(halls);
  assert.ok(summary.total >= 100 && summary.done > 0 && summary.pct > 0 && summary.pct <= 100);
  assert.equal(model.createHallBroadcast('east-123', '   ', 2), null);
  const bc = model.createHallBroadcast('east-123', '东A-12a 请求支援', 2);
  assert.ok(bc && bc.targetHallId === 'east-123' && bc.recipients === 2);
  const alerts = fixtures.createInitialCommandAlerts();
  const acked = model.acknowledgeCommandAlert(alerts, alerts[0].id);
  assert.equal(acked[0].acknowledged, true);
  assert.equal(acked[1].acknowledged, false);

  // Studio 2: Custom Slug normalization & URL preview
  assert.equal(model.normalizeEventSlug(' Kanto C109!! Winter '), 'kanto-c109-winter');
  assert.equal(model.buildEventShortUrl('Kanto_C109'), 'https://s.bbeday.cc/e/kanto-c109');

  // Studio 3: Booth delimiter preview & per-day override matrix toggle
  const cells = fixtures.createInitialMapBoothCells();
  assert.equal(model.formatBoothCodePreview(cells[0], '東', '-'), '東A-12a');
  assert.equal(model.formatBoothCodePreview(cells[0], '東', '/'), '東A/12a');
  const matrix = fixtures.createInitialHallDayMatrix();
  const toggled = model.toggleDayHallOverride(matrix, 'east-456', 'd2', 'C109-E456-D2');
  assert.equal(toggled.find((r: { hallId: string }) => r.hallId === 'east-456')?.dayOverrides.d2, 'C109-E456-D2');
  const toggledBack = model.toggleDayHallOverride(toggled, 'east-456', 'd2', 'C109-E456-D2');
  assert.equal(toggledBack.find((r: { hallId: string }) => r.hallId === 'east-456')?.dayOverrides.d2, null);

  // Studio 4: Task Hub filters, single-day/single-hall auto-simplify, AI multi-client allocation totals
  assert.equal(model.shouldSimplifyDayHallSelectors(1, 1), true);
  assert.equal(model.shouldSimplifyDayHallSelectors(2, 1), false);
  const tasks = fixtures.createInitialTaskCards();
  assert.equal(model.filterTaskHubCards(tasks, { query: '蒼月', hallId: 'ALL', priority: 'ALL' }).length, 1);
  const aiItems = fixtures.createInitialAiCropItems();
  const aiTotals = model.computeAiAllocationSummary(aiItems);
  assert.equal(aiTotals.selectedCount, 5);
  assert.ok(aiTotals.totalCopies >= 12 && aiTotals.totalJpy > 25000);

  // Studio 5: High-density 11-item multi-client booth + relative deferral clamp + state actions
  const booths = fixtures.createInitialFieldBooths();
  const denseBooth = booths[0];
  assert.ok(denseBooth.items.length >= 10, 'Studio 5 showcase booth must carry >= 10 distinct items');
  const beforeStats = model.computeBoothFieldStats(denseBooth);
  assert.equal(beforeStats.totalItems, 11);
  assert.ok(beforeStats.requestedCopies >= 20, '11-item multi-client booth should aggregate >= 20 total copies');

  const boughtItem = model.applyFieldItemAction(denseBooth.items[2], 'bought');
  assert.equal(boughtItem.state, 'bought');
  assert.ok(boughtItem.splits.every((s: { requested: number; fulfilled: number }) => s.fulfilled === s.requested));

  // Partial action must never invent hardcoded client allocations (preserves splits until operator confirms)
  const partialItem = model.applyFieldItemAction(denseBooth.items[2], 'partial');
  assert.deepEqual(partialItem.splits, denseBooth.items[2].splits);
  const soldoutItem = model.applyFieldItemAction(denseBooth.items[2], 'soldout');
  assert.equal(soldoutItem.state, 'soldout');
  assert.ok(soldoutItem.splits.every((s: { fulfilled: number }) => s.fulfilled === 0));

  const relOk = model.computeNextgenRelativeClock({ nowClock: '10:35', offsetMinutes: 20 });
  assert.equal(relOk.targetClock, '10:55');
  assert.equal(relOk.clamped, false);
  const relClamp = model.computeNextgenRelativeClock({ nowClock: '16:10', offsetMinutes: 60, maxClock: '16:30' });
  assert.equal(relClamp.targetClock, '16:30');
  assert.equal(relClamp.clamped, true);

  // Studio 6: Settlement handoff linked to live field booths
  const summaries = model.buildClientSettlementSummaries(booths, new Set(['c-tanaka']));
  assert.equal(summaries.length, 4);
  const tanaka = summaries.find((s: { client: { id: string } }) => s.client.id === 'c-tanaka');
  assert.ok(tanaka && tanaka.verified === true && tanaka.fulfilledQty > 0 && tanaka.totalJpy > 0);
});

/* ============================================================================
 * 3. SSR smoke test for NextgenLabShell across all 6 studios and 3 locales
 * ============================================================================ */

test('NextgenLabShell renders all 6 studios cleanly across zh-CN, ja, and en with zero undefined/NaN', async () => {
  const i18nMod = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: NextgenLabShell } = await server.ssrLoadModule('/src/components/ux-lab/nextgen/NextgenLabShell.tsx');
  const { NEXTGEN_STUDIO_ORDER } = await server.ssrLoadModule('/src/components/ux-lab/nextgen/nextgen-model.ts');
  const expectedRailLabel: Record<'zh-CN' | 'ja' | 'en', string> = {
    'zh-CN': '六个体验站',
    ja: '6つのスタジオ',
    en: 'Six studios',
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18nMod.setLocale(locale);
      for (const studio of NEXTGEN_STUDIO_ORDER) {
        const html = renderToStaticMarkup(createElement(NextgenLabShell, { initialStudio: studio, onToast() {} }));
        assert.ok(html.length > 500, `studio ${studio} (${locale}) should render rich prototype markup`);
        assert.ok(html.includes(expectedRailLabel[locale]), `studio ${studio} (${locale}) must localize rail label to ${expectedRailLabel[locale]}`);
        assert.equal(html.includes('undefined'), false, `studio ${studio} (${locale}) leaked "undefined"`);
        assert.equal(html.includes('NaN'), false, `studio ${studio} (${locale}) leaked "NaN"`);
      }
    }
  } finally {
    i18nMod.setLocale('zh-CN');
  }
});
