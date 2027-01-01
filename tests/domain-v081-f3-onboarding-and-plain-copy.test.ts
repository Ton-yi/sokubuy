import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { workspaceV081F3Zh } from '../src/i18n/workspace-v081-f3-zh.ts';
import { workspaceV081F3Ja } from '../src/i18n/workspace-v081-f3-ja.ts';
import { workspaceV081F3En } from '../src/i18n/workspace-v081-f3-en.ts';
import { mapsV081F3Zh } from '../src/i18n/maps-v081-f3-zh.ts';
import { mapsV081F3Ja } from '../src/i18n/maps-v081-f3-ja.ts';
import { mapsV081F3En } from '../src/i18n/maps-v081-f3-en.ts';
import { tasksV081F3Zh } from '../src/i18n/tasks-v081-f3-zh.ts';
import { tasksV081F3Ja } from '../src/i18n/tasks-v081-f3-ja.ts';
import { tasksV081F3En } from '../src/i18n/tasks-v081-f3-en.ts';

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

test('Wave F3: trilingual i18n parity and forbidden word rule (暗号, never 口令/合言葉)', () => {
  for (const [zh, ja, en] of [
    [workspaceV081F3Zh, workspaceV081F3Ja, workspaceV081F3En],
    [mapsV081F3Zh, mapsV081F3Ja, mapsV081F3En],
    [tasksV081F3Zh, tasksV081F3Ja, tasksV081F3En],
  ] as const) {
    const keys = Object.keys(zh).sort();
    assert.deepEqual(Object.keys(ja).sort(), keys);
    assert.deepEqual(Object.keys(en).sort(), keys);
    for (const val of Object.values(zh)) {
      assert.doesNotMatch(val, /口令|合言葉/);
    }
  }
});

test('Wave F3: EventReadinessStrip computes real 4-step readiness, collapses at 4/4, compacts for veterans, and renders in zh-CN/ja/en', async () => {
  assert.ok(existsSync('src/components/workspace/EventReadinessStrip.tsx'), 'Expected EventReadinessStrip.tsx');
  assert.ok(existsSync('src/components/workspace/event-readiness-strip.css'), 'Expected event-readiness-strip.css');

  const cssStripped = readFileSync('src/components/workspace/event-readiness-strip.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssStripped, /#[0-9a-fA-F]{3,8}\b/, 'event-readiness-strip.css must use OKLCH/--ui-* only');
  assert.doesNotMatch(cssStripped, /\brgba?\s*\(/i, 'event-readiness-strip.css must not use rgb()');
  assert.doesNotMatch(cssStripped, /\bhsla?\s*\(/i, 'event-readiness-strip.css must not use hsl()');

  const mod = await server.ssrLoadModule('/src/components/workspace/EventReadinessStrip.tsx');
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');

  const fresh = mod.evaluateEventReadiness({ hallsCount: 0, mapsCount: 0, tasksCount: 0, hasCompletedHistory: false });
  assert.equal(fresh.completedCount, 1);
  assert.equal(fresh.totalCount, 4);
  assert.equal(fresh.allReady, false);
  assert.equal(fresh.defaultCompact, false);

  const ready = mod.evaluateEventReadiness({ hallsCount: 1, mapsCount: 1, tasksCount: 3, hasCompletedHistory: false });
  assert.equal(ready.completedCount, 4);
  assert.equal(ready.allReady, true);

  const vet = mod.evaluateEventReadiness({ hallsCount: 1, mapsCount: 0, tasksCount: 0, hasCompletedHistory: true });
  assert.equal(vet.completedCount, 2);
  assert.equal(vet.defaultCompact, true);

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(mod.default, {
        hallsCount: 1,
        mapsCount: 0,
        tasksCount: 0,
        canManageEvent: true,
        onOpenMaps: () => {},
        onOpenTasks: () => {},
        onOpenMembers: () => {},
      }));
      assert.ok(html.includes('2/4'), `Expected 2/4 progress in ${locale}`);
      assert.doesNotMatch(html, /\bundefined\b|\bNaN\b/);

      const doneHtml = renderToStaticMarkup(createElement(mod.default, {
        hallsCount: 1,
        mapsCount: 1,
        tasksCount: 5,
        canManageEvent: true,
      }));
      assert.equal(doneHtml, '', `EventReadinessStrip should collapse to empty once 4/4 (${locale})`);

      const vetHtml = renderToStaticMarkup(createElement(mod.default, {
        hallsCount: 1,
        mapsCount: 0,
        tasksCount: 0,
        hasCompletedHistory: true,
        canManageEvent: true,
        onOpenMaps: () => {},
      }));
      assert.ok(vetHtml.includes('is-compact'), `Veteran team should default to 1-line compact summary (${locale})`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('Wave F3: plain-language decision points, 4 actionable empty states, single-day hiding, and prefilled template naming', () => {
  const dailySrc = readFileSync('src/components/command-tower/DailyOverviewPanel.tsx', 'utf8');
  const tabsSrc = readFileSync('src/components/ActivityMapTemplateTabs.tsx', 'utf8');
  const saveModeSrc = readFileSync('src/components/TeamLibrarySaveModePanel.tsx', 'utf8');
  const applyPrefsSrc = readFileSync('src/components/map-workbench/MapApplyPreferencesPanel.tsx', 'utf8');
  const aiModalSrc = readFileSync('src/components/map-workbench/MapAiStudioModal.tsx', 'utf8');
  const genDlgSrc = readFileSync('src/components/customer-portal-links/GenerateDialog.tsx', 'utf8');
  const portalPageSrc = readFileSync('src/components/CustomerPortalLinksPage.tsx', 'utf8');
  const taskPageSrc = readFileSync('src/components/TaskManagementPage.tsx', 'utf8');
  const editorToolsSrc = readFileSync('src/components/map-workbench/mapEditorTools.ts', 'utf8');
  const mapMgmtSrc = readFileSync('src/components/MapManagement.tsx', 'utf8');
  const workbenchSrc = readFileSync('src/components/MapDraftWorkbench.tsx', 'utf8');

  // Single-day event hides date switcher
  assert.match(dailySrc, /numberedDays\.length\s*>\s*1/);
  assert.match(dailySrc, /EventReadinessStrip/);

  // Plain-language decision descriptions
  assert.match(tabsSrc, /plainScopeEventDesc/);
  assert.match(tabsSrc, /plainScopeLibraryDesc/);
  assert.match(saveModeSrc, /plainSaveModeOverwriteDesc/);
  // v0.9.0 decouples booth separator into O(1) activity preference; apply/AI panels no longer bind separator toggles
  assert.doesNotMatch(applyPrefsSrc, /plainBoothFormatAutoMatchNote/);
  assert.doesNotMatch(aiModalSrc, /plainBoothFormatHeading/);
  assert.match(genDlgSrc, /plainPortalModePublicDesc/);
  assert.match(genDlgSrc, /plainPortalModeCustomerDesc/);

  // 4 actionable empty states
  assert.match(tabsSrc, /emptyActivityMapValue/);
  assert.match(portalPageSrc, /emptyPortalValue/);
  assert.match(taskPageSrc, /emptyTasksValue/);
  assert.match(mapMgmtSrc, /emptyHallTemplateValue/);

  // Prefilled series + hall name & cross-step prompt
  assert.match(editorToolsSrc, /suggestPrefilledTemplateName/);
  assert.match(workbenchSrc, /crossStepApplyPrompt/);

  // Strict line caps preserved
  assert.ok(dailySrc.split('\n').length <= 400, `DailyOverviewPanel.tsx exceeds 400 lines (${dailySrc.split('\n').length})`);
  assert.ok(aiModalSrc.split('\n').length <= 400, `MapAiStudioModal.tsx exceeds 400 lines (${aiModalSrc.split('\n').length})`);
  assert.ok(mapMgmtSrc.split('\n').length < 2000, `MapManagement.tsx exceeds 2000 lines (${mapMgmtSrc.split('\n').length})`);
  assert.ok(workbenchSrc.split('\n').length < 1200, `MapDraftWorkbench.tsx exceeds 1200 lines (${workbenchSrc.split('\n').length})`);
});
