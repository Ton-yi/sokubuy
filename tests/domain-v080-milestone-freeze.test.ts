import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const V070_BASELINE_MIGRATION = '20261222150000_v060_team_customer_presets_and_isolation.sql';
const V080_LATEST_MIGRATION = '20270101030000_copilot_reply_index.sql';
const EXPECTED_V080_MIGRATION_COUNT = 17;

test('v0.8.0 release manifest, lockfile, release-log, handoff, and roadmap are frozen in sync', () => {
  const manifest = JSON.parse(read('package.json')) as { name?: string; version?: string };
  const lock = JSON.parse(read('package-lock.json')) as {
    name?: string;
    version?: string;
    packages?: Record<string, { name?: string; version?: string }>;
  };

  assert.equal(manifest.name, 'stallrun', 'internal package name stallrun must remain untouched');
  assert.equal(lock.name, 'stallrun', 'lockfile package name stallrun must remain untouched');
  assert.deepEqual(
    [manifest.version, lock.version, lock.packages?.['']?.version],
    ['0.8.0', '0.8.0', '0.8.0'],
    'package.json and package-lock.json must stay frozen at 0.8.0',
  );

  const releaseLog = read('docs/release-log.md');
  assert.match(
    releaseLog,
    /\| 应用版本 \| 变更 \|\r?\n\|[- |]+\|\r?\n\| v0\.8\.0 \| \S/,
    'docs/release-log.md top entry must be v0.8.0',
  );
  const topRow = releaseLog
    .replace(/\r\n/g, '\n')
    .split('\n')
    .find(line => line.startsWith('| v0.8.0 |')) ?? '';
  for (const keyword of ['AI 地图工坊', '模板市场', 'MoreMenu', 'Copilot', '20 图', '寻品书', '#p/', 'DESIGN.md', '10s 十字定位']) {
    assert.ok(topRow.includes(keyword), `docs/release-log.md v0.8.0 row missing keyword: ${keyword}`);
  }

  const handoff = read('docs/handoff.md');
  assert.match(handoff, /当前 `0\.8\.0`/);
  assert.match(handoff, /v0\.8\.0/);
  assert.ok(handoff.includes(V080_LATEST_MIGRATION), `docs/handoff.md must record ${V080_LATEST_MIGRATION}`);
  assert.ok(handoff.includes('17 份'), 'docs/handoff.md must record the 17 post-v0.7.0 migrations');

  const migrations = readdirSync(join(root, 'supabase/migrations'))
    .filter(name => name.endsWith('.sql'))
    .sort();
  const v070Index = migrations.indexOf(V070_BASELINE_MIGRATION);
  const v080Index = migrations.indexOf(V080_LATEST_MIGRATION);
  assert.ok(v070Index >= 0, `baseline migration ${V070_BASELINE_MIGRATION} missing`);
  assert.ok(v080Index > v070Index, `v0.8.0 latest migration ${V080_LATEST_MIGRATION} missing`);
  const v080Migrations = migrations.slice(v070Index + 1, v080Index + 1);
  assert.equal(
    v080Migrations.length,
    EXPECTED_V080_MIGRATION_COUNT,
    `expected ${EXPECTED_V080_MIGRATION_COUNT} v0.8.0 migrations after v0.7.0, got ${v080Migrations.length}`,
  );
  assert.equal(v080Migrations.at(-1), V080_LATEST_MIGRATION);
  for (const migration of v080Migrations) {
    assert.ok(handoff.includes(migration), `docs/handoff.md missing v0.8.0 migration: ${migration}`);
  }

  const roadmap = read('docs/roadmap.md');
  assert.match(roadmap, /\*\*v0\.8\.0\*\*/);
  assert.match(roadmap, /v0\.9\.0 \/ v0\.9\+/);
});

test('v0.8.0 public #promo and #roadmap render v0.8.0 milestone and v0.9/v0.9+ plans cleanly across zh-CN, ja, and en', async t => {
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
  const PromoHubPage = (await server.ssrLoadModule('/src/components/promo/PromoHubPage.tsx')).default;
  const showcaseMod = await server.ssrLoadModule('/src/components/PublicShowcasePages.tsx');

  assert.deepEqual(showcaseMod.ROADMAP_CHRONICLE_KEYS, ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8']);

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      const promoHtml = renderToStaticMarkup(createElement(PromoHubPage, {
        appVersion: '0.8.0',
        onNavigate() {},
      }));
      assert.equal(promoHtml.includes('undefined'), false, `#promo (${locale}) rendered undefined`);
      assert.ok(promoHtml.includes('v0.8.0'), `#promo (${locale}) missing v0.8.0 version label`);

      const roadmapHtml = renderToStaticMarkup(createElement(showcaseMod.default, {
        section: 'roadmap',
        appVersion: '0.8.0',
        onNavigate() {},
      }));
      assert.equal(roadmapHtml.includes('undefined'), false, `#roadmap (${locale}) rendered undefined`);
      assert.ok(roadmapHtml.includes('v0.8.0'), `#roadmap (${locale}) missing v0.8.0 badge/heading`);
      assert.ok(roadmapHtml.includes('v0.9'), `#roadmap (${locale}) missing v0.9 near-term plan`);
      assert.ok(roadmapHtml.includes('v0.9+'), `#roadmap (${locale}) missing v0.9+ long-term plan`);
      if (locale === 'zh-CN') {
        assert.equal(roadmapHtml.includes('口令'), false, 'zh-CN #roadmap must use 暗号/合言葉 rather than 口令');
      }

      const expandedHtml = renderToStaticMarkup(createElement(showcaseMod.RoadmapSection, {
        appVersion: '0.8.0',
        onNavigate() {},
        initialExpandedKeys: showcaseMod.ROADMAP_CHRONICLE_KEYS,
      }));
      const v08PanelMatch = expandedHtml.match(
        /<div id="roadmap-chronicle-v0\.8"[^>]*>[\s\S]*?<\/ol><\/div>/,
      );
      assert.ok(v08PanelMatch, `#roadmap (${locale}) missing v0.8 chronicle panel`);
      const v08PanelHtml = v08PanelMatch[0];
      assert.ok(v08PanelHtml.includes('.zip'), `#roadmap (${locale}) v0.8 chronicle panel missing .zip`);
      assert.ok(v08PanelHtml.includes('Copilot'), `#roadmap (${locale}) v0.8 chronicle panel missing Copilot`);
      assert.ok(v08PanelHtml.includes('DESIGN.md'), `#roadmap (${locale}) v0.8 chronicle panel missing DESIGN.md`);
      assert.ok(v08PanelHtml.includes('#p/'), `#roadmap (${locale}) v0.8 chronicle panel missing #p/`);
      assert.ok(v08PanelHtml.includes('MoreMenu'), `#roadmap (${locale}) v0.8 chronicle panel missing MoreMenu`);
      assert.ok(v08PanelHtml.includes('@container'), `#roadmap (${locale}) v0.8 chronicle panel missing @container`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
