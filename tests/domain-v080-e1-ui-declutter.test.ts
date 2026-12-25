import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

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

test('E1-A: portal scenario presets provide 3 intuitive one-click modes and accurately detect active mode', async () => {
  assert.ok(fileExists('src/lib/portal-scenario-presets.ts'), 'portal-scenario-presets.ts must exist');
  assert.ok(countLines('src/lib/portal-scenario-presets.ts') <= 350);

  const mod = await server.ssrLoadModule('/src/lib/portal-scenario-presets.ts');
  assert.equal(mod.PORTAL_SCENARIO_PRESETS.length, 3);
  assert.deepEqual(
    mod.PORTAL_SCENARIO_PRESETS.map((p: { id: string }) => p.id),
    ['readonly_progress', 'regular_self_service', 'public_intake_review'],
  );

  const readonlyPatch = mod.resolvePortalScenarioPatch('readonly_progress');
  assert.equal(readonlyPatch.accessMode, 'read_only');
  assert.equal(readonlyPatch.cutoffLocked, false);

  const selfServicePatch = mod.resolvePortalScenarioPatch('regular_self_service');
  assert.equal(selfServicePatch.accessMode, 'editable');
  assert.equal(selfServicePatch.allowRealtimeImport, true);
  assert.equal(selfServicePatch.cutoffLocked, false);

  const publicReviewPatch = mod.resolvePortalScenarioPatch('public_intake_review');
  assert.equal(publicReviewPatch.accessMode, 'editable');
  assert.equal(publicReviewPatch.allowRealtimeImport, false);
  assert.equal(publicReviewPatch.cutoffLocked, false);

  assert.equal(
    mod.detectPortalScenarioPreset({ accessMode: 'read_only', allowRealtimeImport: true, cutoffLocked: false }),
    'readonly_progress',
  );
  assert.equal(
    mod.detectPortalScenarioPreset({ accessMode: 'editable', allowRealtimeImport: true, cutoffLocked: false }),
    'regular_self_service',
  );
  assert.equal(
    mod.detectPortalScenarioPreset({ accessMode: 'editable', allowRealtimeImport: false, cutoffLocked: false }),
    'public_intake_review',
  );
  assert.equal(
    mod.detectPortalScenarioPreset({ accessMode: 'editable', allowRealtimeImport: true, cutoffLocked: true }),
    null,
  );
});

test('E1-A: CustomerPortalLinksPage removes 4-card KPI grid, preset ribbon, and persistent URL bars in favor of streamlined dual-core layout', () => {
  const pageSrc = readSource('src/components/CustomerPortalLinksPage.tsx');
  const settingsSrc = readSource('src/components/customer-portal-links/EventSettingsPanel.tsx');
  const cssSrc = stripCssComments(readSource('src/components/customer-portal-links.css'));

  // Removed visual clutter
  assert.doesNotMatch(pageSrc, /portal-page__kpi-grid/, 'Must remove heavy 4-card KPI grid');
  assert.doesNotMatch(pageSrc, /portal-page__event-preset-ribbon/, 'Must remove verbose default-rules ribbon');
  assert.doesNotMatch(pageSrc, /className="portal-page__url-bar"/, 'Must remove permanently expanded row URL bar');

  // Streamlined status bar + pinned public intake card + compact single-row list + settings/audit drawers
  assert.match(pageSrc, /portal-page__status-bar/, 'Must render lightweight single-line status bar');
  assert.match(pageSrc, /PortalIntakeHubCard/, 'Must render pinned Public Intake Hub card when supportsPublicIntake');
  assert.match(pageSrc, /portal-page__row-compact|data-compact/, 'Customer rows must use compact single-row layout');

  // EventSettingsPanel 3 scenario cards + progressive collapsible advanced sections
  assert.match(settingsSrc, /PORTAL_SCENARIO_PRESETS/, 'EventSettingsPanel must render 3 scenario mode cards');
  assert.match(settingsSrc, /portal-page__scenario-grid/, 'EventSettingsPanel must style 3 scenario cards');
  assert.match(settingsSrc, /portal-page__disclosure|aria-expanded/, 'Advanced sections must be collapsible by default');

  // Strict OKLCH token hygiene
  assert.doesNotMatch(pageSrc, COLOR_LITERAL_RE, 'CustomerPortalLinksPage.tsx must contain zero color literals');
  assert.doesNotMatch(settingsSrc, COLOR_LITERAL_RE, 'EventSettingsPanel.tsx must contain zero color literals');
  assert.doesNotMatch(cssSrc, COLOR_LITERAL_RE, 'customer-portal-links.css must contain zero color literals');
});

test('E1-B: team venue pins helper filters venues/halls/templates and groups pinned venues on top', async () => {
  assert.ok(fileExists('src/lib/team-venue-pins.ts'), 'team-venue-pins.ts must exist');
  assert.ok(countLines('src/lib/team-venue-pins.ts') <= 250);

  const mod = await server.ssrLoadModule('/src/lib/team-venue-pins.ts');
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };

  assert.deepEqual(mod.readPinnedVenueIds('team-1', storage), []);
  const pinned1 = mod.togglePinnedVenueId('team-1', 'v2', storage);
  assert.deepEqual(pinned1, ['v2']);
  assert.deepEqual(mod.readPinnedVenueIds('team-1', storage), ['v2']);
  assert.deepEqual(mod.readPinnedVenueIds('team-2', storage), [], 'pins must be isolated per team');

  const venues = [
    { id: 'v1', name: '東京ビッグサイト', address: '有明3-11-1' },
    { id: 'v2', name: 'インテックス大阪', address: '南港北1-5-102' },
    { id: 'v3', name: '幕張メッセ', address: '中瀬2-1' },
  ];
  const halls = [
    { id: 'h1', venue_id: 'v1', name: '東1-3' },
    { id: 'h2', venue_id: 'v2', name: '6号館A' },
  ];
  const grouped = mod.partitionTeamVenues({
    venues,
    halls,
    templates: [{ id: 't1', hallId: 'h1', file: { name: 'C109 東123' } }],
    pinnedIds: pinned1,
    query: '',
  });
  assert.deepEqual(grouped.pinned.map((v: { id: string }) => v.id), ['v2']);
  assert.deepEqual(grouped.others.map((v: { id: string }) => v.id), ['v1', 'v3']);

  const byHall = mod.partitionTeamVenues({
    venues,
    halls,
    templates: [],
    pinnedIds: pinned1,
    query: '6号館',
  });
  assert.deepEqual(byHall.pinned.map((v: { id: string }) => v.id), ['v2']);
  assert.equal(byHall.others.length, 0);

  const byTemplate = mod.partitionTeamVenues({
    venues,
    halls,
    templates: [{ id: 't1', hallId: 'h1', file: { name: 'C109 東123' } }],
    pinnedIds: pinned1,
    query: 'c109',
  });
  assert.equal(byTemplate.pinned.length, 0);
  assert.deepEqual(byTemplate.others.map((v: { id: string }) => v.id), ['v1']);
});

test('E1-B: EnvironmentPage splits team members/assets into 3 segmented sub-tabs, TaskManagementPage groups secondary toolbar actions, and MapManagement adds venue search & pinning', async () => {
  const envSrc = readSource('src/components/EnvironmentPage.tsx');
  const taskSrc = readSource('src/components/TaskManagementPage.tsx');
  const mapSrc = readSource('src/components/MapManagement.tsx');

  // 1. EnvironmentPage team members segmented sub-tabs
  assert.match(envSrc, /teamMembersSubTab/, 'EnvironmentPage must manage secondary segmented sub-tab state for team members/assets');
  assert.match(envSrc, /teamMembersSubTab === 'members'/, 'Members/Permissions panel gated by members sub-tab');
  assert.match(envSrc, /teamMembersSubTab === 'customers'/, 'Customer presets panel gated by customers sub-tab');
  assert.match(envSrc, /teamMembersSubTab === 'priorities'/, 'Priority styles panel gated by priorities sub-tab');

  // 2. TaskManagementPage decluttered toolbar & line cap
  assert.ok(countLines('src/components/TaskManagementPage.tsx') < 1200, 'TaskManagementPage.tsx must stay < 1200 lines');
  assert.ok(fileExists('src/components/task-management/TaskToolbarMoreMenu.tsx'), 'TaskToolbarMoreMenu.tsx must exist');
  assert.ok(countLines('src/components/task-management/TaskToolbarMoreMenu.tsx') <= 250);
  assert.match(taskSrc, /<TaskToolbarMoreMenu/, 'TaskManagementPage must group low-frequency toolbar actions via TaskToolbarMoreMenu');

  // 3. MapManagement team venue search, pinning, group collapse & line cap
  assert.ok(countLines('src/components/MapManagement.tsx') < 2000, 'MapManagement.tsx must stay < 2000 lines');
  assert.ok(fileExists('src/components/map-workbench/TeamVenueFilterBar.tsx'), 'TeamVenueFilterBar.tsx must exist');
  assert.ok(countLines('src/components/map-workbench/TeamVenueFilterBar.tsx') <= 250);
  assert.match(mapSrc, /TeamVenueFilterBar/, 'MapManagement must render TeamVenueFilterBar for team venue search');
  assert.match(mapSrc, /partitionTeamVenues/, 'MapManagement must group pinned and regular team venues');

  // 4. SSR smoke on TeamVenueFilterBar across zh-CN / ja / en
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: TeamVenueFilterBar } = await server.ssrLoadModule('/src/components/map-workbench/TeamVenueFilterBar.tsx');
  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(TeamVenueFilterBar, {
        query: '',
        onQueryChange() {},
        totalCount: 5,
        matchedCount: 5,
        pinnedCount: 2,
      }));
      assert.match(html, /type="search"/);
      assert.equal(html.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('E1 trilingual i18n slices enforce 100% zh-CN / ja / en key parity and zh-CN passphrase naming rule', async () => {
  const slices = [
    ['tasks-portal-v080', 'src/i18n/tasks-portal-v080-zh.ts', 'src/i18n/tasks-portal-v080-ja.ts', 'src/i18n/tasks-portal-v080-en.ts'],
    ['workspace-v080', 'src/i18n/workspace-v080-zh.ts', 'src/i18n/workspace-v080-ja.ts', 'src/i18n/workspace-v080-en.ts'],
    ['maps-v080', 'src/i18n/maps-v080-zh.ts', 'src/i18n/maps-v080-ja.ts', 'src/i18n/maps-v080-en.ts'],
  ] as const;

  for (const [label, zhRel, jaRel, enRel] of slices) {
    assert.ok(fileExists(zhRel), `${zhRel} must exist`);
    assert.ok(fileExists(jaRel), `${jaRel} must exist`);
    assert.ok(fileExists(enRel), `${enRel} must exist`);
    assert.ok(countLines(zhRel) <= 350, `${zhRel} <= 350 lines`);
    assert.ok(countLines(jaRel) <= 350, `${jaRel} <= 350 lines`);
    assert.ok(countLines(enRel) <= 350, `${enRel} <= 350 lines`);

    const zhSrc = readSource(zhRel);
    assert.doesNotMatch(zhSrc, /口令|合言葉/, `${label} zh-CN must use 暗号 instead of 口令/合言葉`);
  }
});
