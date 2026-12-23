import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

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
  await server.close();
});

/* ============================================================================
 * 1. Route defaults, lazy-loading isolation, <= 400 lines, OKLCH & user-feedback guards
 * ============================================================================ */

test('#ux-lab lands on nextgen suite by default while keeping parseUxLabHash backward-compatible', async () => {
  const routeMod = await server.ssrLoadModule('/src/lib/ux-lab-route.ts');

  assert.deepEqual(routeMod.parseUxLabHash('#ux-lab'), {
    active: true,
    tab: 'd1',
    scheme: 'a',
    teamId: null,
  });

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

test('UxLabPage lazily imports NextgenLabShell, files stay <= 400 lines, OKLCH only, and feedback invariants hold', () => {
  const uxLabPageSrc = readSource('src/components/ux-lab/UxLabPage.tsx');
  assert.match(
    uxLabPageSrc,
    /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/nextgen\/NextgenLabShell\.tsx['"]\s*\)\s*\)/,
    'UxLabPage must lazy-load NextgenLabShell so legacy tabs and formal routes pay zero sync JS cost',
  );
  assert.ok(countLines('src/components/ux-lab/UxLabPage.tsx') <= 350, 'UxLabPage.tsx must stay <= 350 lines');

  const nextgenDir = new URL('src/components/ux-lab/nextgen/', root);
  assert.ok(existsSync(nextgenDir), 'src/components/ux-lab/nextgen/ must exist');

  const allFiles = readdirSync(nextgenDir)
    .filter(f => /\.(ts|tsx|css)$/.test(f))
    .map(f => join('src/components/ux-lab/nextgen', f).replace(/\\/g, '/'));

  for (const rel of allFiles) {
    const src = readSource(rel);
    const lines = countLines(rel);
    assert.ok(lines <= 400, `${rel} has ${lines} lines (strict modular cap <= 400 lines)`);
    assert.equal(src.includes('合言叶'), false, `${rel} must use 暗号 instead of 合言叶 in Chinese copy`);
    if (rel.endsWith('.css')) {
      assert.doesNotMatch(
        src,
        /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
        `${rel} must use OKLCH --ui-* tokens / oklch() only (zero hardcoded hex/rgb/hsl)`,
      );
    }
  }

  // User feedback structural guards:
  // 1) MapMatrixStudio removes unnecessary a|b half-space split slider
  const mapSrc = readSource('src/components/ux-lab/nextgen/MapMatrixStudio.tsx');
  assert.equal(mapSrc.includes('nx-map-handle'), false, 'MapMatrixStudio must remove unnecessary a|b split drag handle');
  assert.equal(mapSrc.includes('调整 a|b'), false, 'MapMatrixStudio must remove a|b split adjustment UI');

  // 2) EventStudioNext removes bloated multi-card priority style matrix
  const eventSrc = readSource('src/components/ux-lab/nextgen/EventStudioNext.tsx');
  assert.equal(eventSrc.includes('nx-wiz-prio-card'), false, 'EventStudioNext must keep priority config concise (no multi-card style matrix)');

  // 3) TaskHubStudio removes per-row AI补录 buttons, keeps quiet left-link/right-image AI capsule,
  //    and uses click-to-expand filter popovers (including Customer list) like real TaskManagementPage
  const taskSrc = readSource('src/components/ux-lab/nextgen/TaskHubStudio.tsx');
  const taskControlsPath = 'src/components/ux-lab/nextgen/TaskHubControls.tsx';
  const taskAllSrc = taskSrc + (existsSync(new URL(taskControlsPath, root)) ? '\n' + readSource(taskControlsPath) : '');
  assert.equal(taskAllSrc.includes('AI 补录'), false, 'TaskHubStudio rows must NOT include per-row AI补录 buttons');
  assert.match(taskSrc, /products/, 'TaskHubStudio must support real production product summary view mode');
  assert.equal(taskAllSrc.includes('nx-tsk-scan'), false, 'AI QuickBar should stay understated (no loud nx-tsk-scan hero CTA)');
  assert.match(taskAllSrc, /Link2/, 'AI QuickBar must keep the left Link icon slot');
  assert.match(taskAllSrc, /ImagePlus/, 'AI QuickBar must keep the right Image upload icon slot');
  assert.match(taskAllSrc, /aria-haspopup="listbox"|role="listbox"/, 'Customer/filter lists must expand on click via popover');

  // 4) LiveFieldStudio builds directly on real #field UX: booth-level 全/少/无 switch, 4-col goods table,
  //    3-col purchase summary card, and zero live per-client split allocation
  const fieldSrc = readSource('src/components/ux-lab/nextgen/LiveFieldStudio.tsx');
  const fieldSectionsPath = 'src/components/ux-lab/nextgen/LiveFieldSections.tsx';
  const fieldAllSrc = fieldSrc + (existsSync(new URL(fieldSectionsPath, root)) ? '\n' + readSource(fieldSectionsPath) : '');
  assert.equal(fieldAllSrc.includes('nx-fld-splits'), false, 'LiveFieldStudio must NOT allocate per-client splits on the field floor');
  assert.match(fieldAllSrc, /deriveBoothThreeState|NEXT_THREE_STATE/, 'LiveFieldStudio must use the proven booth-level 全 / 少 / 无 3-state cycle');
  assert.match(fieldAllSrc, /nx-fld-goods-table/, 'LiveFieldStudio must preserve real #field 4-column goods table UX');
  assert.match(fieldAllSrc, /nx-fld-summary/, 'LiveFieldStudio must preserve real #field 3-column purchase operation card (note / amount / confirm)');

  // 5) SettlementHandoffStudio provides customizable long-image options (oshinagaki thumbnails, FX, notes, layout)
  const stlSrc = readSource('src/components/ux-lab/nextgen/SettlementHandoffStudio.tsx');
  assert.match(stlSrc, /includeOshinagaki/, 'SettlementHandoffStudio must allow toggling oshinagaki images on the summary card');
  assert.match(stlSrc, /showFxSummary/, 'SettlementHandoffStudio must allow toggling FX/fee summary on the summary card');
});

/* ============================================================================
 * 2. Pure domain verification across all 6 Next-Gen Studios
 * ============================================================================ */

test('Next-Gen pure domain covers Studios 1-6 including 全/少/无 3-state cycle & post-event pending allocation', async () => {
  const fixtures = await server.ssrLoadModule('/src/components/ux-lab/nextgen/nextgen-fixtures.ts');
  const model = await server.ssrLoadModule('/src/components/ux-lab/nextgen/nextgen-model.ts');

  // Studio 1: Hall heat & broadcast
  const halls = fixtures.createInitialHallHeats();
  const summary = model.summarizeHallProgress(halls);
  assert.ok(summary.total >= 100 && summary.done > 0 && summary.pct > 0 && summary.pct <= 100);
  assert.equal(model.createHallBroadcast('east-123', '   ', 2), null);
  const bc = model.createHallBroadcast('east-123', '东A-12a 请求支援', 2);
  assert.ok(bc && bc.targetHallId === 'east-123' && bc.recipients === 2);

  // Studio 2: Custom Slug normalization & single concise priorityMode
  const wizard = fixtures.createInitialEventWizard();
  assert.equal(wizard.priorityMode, 'three_tier');
  assert.equal(model.normalizeEventSlug(' Kanto C109!! Winter '), 'kanto-c109-winter');
  assert.equal(model.buildEventShortUrl('Kanto_C109'), 'https://s.bbeday.cc/e/kanto-c109');

  // Studio 3: Booth delimiter preview & day-override toggle
  const cells = fixtures.createInitialMapBoothCells();
  assert.equal(model.formatBoothCodePreview(cells[0], '東', '-'), '東A-12a');
  const matrix = fixtures.createInitialHallDayMatrix();
  const toggled = model.toggleDayHallOverride(matrix, 'east-456', 'd2', 'C109-E456-D2');
  assert.equal(toggled.find((r: { hallId: string }) => r.hallId === 'east-456')?.dayOverrides.d2, 'C109-E456-D2');

  // Studio 4: Task Hub filters & AI multi-client allocation
  assert.equal(model.shouldSimplifyDayHallSelectors(1, 1), true);
  const tasks = fixtures.createInitialTaskCards();
  assert.equal(model.filterTaskHubCards(tasks, { query: '蒼月', hallId: 'ALL', priority: 'ALL' }).length, 1);
  assert.ok(tasks[0].products.length >= 4);

  // Studio 5: High-density 11-item booth + 全/少/无 3-state click cycle + zero invented client splits
  const booths = fixtures.createInitialFieldBooths();
  const denseBooth = booths[0];
  assert.equal(denseBooth.items.length, 11);

  const pendingMulti = denseBooth.items[2]; // requestedQty: 3
  const step1 = model.cycleFieldItemOutcome(pendingMulti); // pending -> 全 (bought)
  assert.equal(step1.state, 'bought');
  assert.equal(step1.boughtQty, 3);
  const step2 = model.cycleFieldItemOutcome(step1); // 全 -> 无 (soldout)
  assert.equal(step2.state, 'soldout');
  assert.equal(step2.boughtQty, 0);
  const step3 = model.cycleFieldItemOutcome(step2); // 无 -> 少 (partial)
  assert.equal(step3.state, 'partial');
  assert.equal(step3.boughtQty, 2);
  assert.ok(step3.splits.every((s: { fulfilled: number }) => s.fulfilled === 0), 'field floor partial must never invent client splits');
  const step4 = model.cycleFieldItemOutcome(step3); // 少 -> 全 (bought)
  assert.equal(step4.state, 'bought');

  // Single-copy item skips 'partial' in 3-state cycle
  const singleCopy = denseBooth.items[8]; // requestedQty: 1, soldout
  const singleNext = model.cycleFieldItemOutcome(singleCopy);
  assert.equal(singleNext.state, 'bought');

  // Explicit quantity stepper & unit price override + booth-level 全/少/无 derivation
  const stepped = model.setFieldItemBoughtQty(pendingMulti, 1);
  assert.equal(stepped.state, 'partial');
  assert.equal(stepped.boughtQty, 1);
  const repriced = model.setFieldItemUnitPrice(pendingMulti, 1800);
  assert.equal(repriced.unitPriceJpy, 1800);
  assert.equal(repriced.referencePriceJpy, pendingMulti.unitPriceJpy);
  const repricedBooth = { ...denseBooth, items: [model.applyFieldItemAction(repriced, 'bought')] };
  const repricedStats = model.computeBoothFieldStats(repricedBooth);
  assert.equal(repricedStats.expectedJpy, pendingMulti.requestedQty * pendingMulti.unitPriceJpy);
  assert.equal(repricedStats.subtotalJpy, pendingMulti.requestedQty * 1800);
  assert.equal(model.deriveBoothThreeState([step1, step1]), 'bought');
  assert.equal(model.deriveBoothThreeState([step1, stepped]), 'partial');
  assert.equal(model.deriveBoothThreeState([step2, step2]), 'soldout');
  assert.ok(model.computeBoothFieldStats(denseBooth).expectedJpy > 0);

  // Relative deferral clock clamp
  const relOk = model.computeNextgenRelativeClock({ nowClock: '10:35', offsetMinutes: 20 });
  assert.equal(relOk.targetClock, '10:55');
  const relClamp = model.computeNextgenRelativeClock({ nowClock: '16:10', offsetMinutes: 60, maxClock: '16:30' });
  assert.equal(relClamp.targetClock, '16:30');
  assert.equal(relClamp.clamped, true);

  // Studio 6: Settlement detects unallocated partial item (i-05: bought 1/2) as pendingAllocQty
  const summaries = model.buildClientSettlementSummaries(booths, new Set(['c-tanaka']));
  const tanaka = summaries.find((s: { client: { id: string } }) => s.client.id === 'c-tanaka');
  assert.ok(tanaka && tanaka.verified === true && tanaka.pendingAllocQty >= 1);
});

/* ============================================================================
 * 3. Real Vite-module trilingual SSR smoke across all 6 studios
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
        assert.equal(html.includes('合言叶'), false, `studio ${studio} (${locale}) must not render 合言叶`);
      }
    }
  } finally {
    i18nMod.setLocale('zh-CN');
  }
});
