import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const latestV060Migration = '20261222150000_v060_team_customer_presets_and_isolation.sql';

test('v0.6.0 release manifest, lockfile, and release documentation are preserved across releases', () => {
  const manifest = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(manifest.version, lock.version);
  assert.equal(manifest.version, lock.packages[''].version);
  assert.match(manifest.version, /^0\.[6-9]\.\d+$/);

  const releaseLog = read('docs/release-log.md');
  assert.match(releaseLog, /\| v0\.6\.0 \| \S/);

  for (const docPath of ['docs/handoff.md', 'docs/implementation-status.md']) {
    const doc = read(docPath);
    assert.match(doc, /v0\.6\.0/);
    assert.ok(doc.includes(latestV060Migration), `${docPath} must record ${latestV060Migration}`);
  }
});

test('v0.6.0 entry-bundle isolation prevents workspace/field-deep i18n and heavy lazy chunks from leaking into index', () => {
  const reb = read('src/components/RouteErrorBoundary.tsx');
  assert.doesNotMatch(reb, /i18n\/workspace/, 'RouteErrorBoundary must not statically pull workspace i18n into entry');

  const hoverPreview = read('src/components/FieldThumbnailHoverPreview.tsx');
  assert.doesNotMatch(hoverPreview, /i18n\/field-deep/, 'FieldThumbnailHoverPreview must not statically pull field-deep i18n into entry');

  const app = read('src/App.tsx');
  for (const lazyMod of ['PublicShowcasePages', 'UxLabPage', 'TranslationGlossaryPage', 'EnvironmentPage', 'FieldPage', 'EventFieldPage', 'CustomerPortalPage']) {
    assert.match(app, new RegExp(`const\\s+${lazyMod}\\s*=\\s*lazy\\(`), `App.tsx must keep ${lazyMod} lazy`);
  }

  const taskMgmt = read('src/components/TaskManagementPage.tsx');
  assert.match(taskMgmt, /const\s+DesktopReconciliation\s*=\s*lazy\(/);
  assert.match(taskMgmt, /const\s+ExcelIoModals\s*=\s*lazy\(/);
});

test('v0.6.0+ #roadmap preserves all milestones and future plans cleanly across zh-CN, ja, and en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(async () => {
    await server.close();
  });

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const showcaseMod = await server.ssrLoadModule('/src/components/PublicShowcasePages.tsx');

  assert.equal(showcaseMod.ROADMAP_CHRONICLE_KEYS.length, 8, 'expected 8 roadmap chronicle keys (v0.1..v0.8)');

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(showcaseMod.RoadmapSection, {
        appVersion: '0.8.0',
        onNavigate() {},
        initialExpandedKeys: showcaseMod.ROADMAP_CHRONICLE_KEYS,
      }));
      assert.equal(html.includes('undefined'), false, `Roadmap (${locale}) rendered undefined`);
      for (const marker of ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8.0', 'v0.9', 'Gallery View', 'Realtime', '2-Opt', '.xlsx', '33,000+', 'Copilot', 'DESIGN.md']) {
        assert.ok(html.includes(marker), `Roadmap (${locale}) missing expected milestone marker: ${marker}`);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
