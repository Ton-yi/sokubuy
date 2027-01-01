import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { parseMapTemplateFile, validateMapTemplateFile } from '../src/domain/map-template-file.ts';
import { inspectCloudRaster, readTemplateImport } from '../src/lib/map-template-package.ts';
import { readZipArchive } from '../src/lib/zip-container.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const lineCount = (rel: string) => read(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const CLOUDFLARE_WORKERS_SAFE_MAX_BYTES = 24 * 1024 * 1024; // 25,165,824 bytes (< 25 MiB hard cap)

const EXPECTED_C109_HALLS = [
  { slug: 'east123', booths: 4374, prefixCount: 37, first: 'ア', last: 'ユ' },
  { slug: 'east123-day3', booths: 4270, prefixCount: 36, first: 'ア', last: 'ユ' },
  { slug: 'east7', booths: 2002, prefixCount: 23, first: 'A', last: 'W' },
  { slug: 'east7-day3', booths: 1930, prefixCount: 21, first: 'A', last: 'W' },
  { slug: 'west12', booths: 2952, prefixCount: 34, first: 'あ', last: 'め' },
  { slug: 'west12-day2', booths: 2848, prefixCount: 33, first: 'あ', last: 'め' },
  { slug: 'south12', booths: 1770, prefixCount: 20, first: 'a', last: 't' },
  { slug: 'corp', booths: 127, prefixCount: 1, first: '企', last: '企' },
] as const;

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

test('C109 all 8 public map packages and plain JSONs pass real Sokubuy parsers with zero AI初稿 residue', async () => {
  const mapsDir = join(root, 'public/downloads/maps/c109');
  assert.ok(existsSync(mapsDir), 'public/downloads/maps/c109 must exist');

  for (const spec of EXPECTED_C109_HALLS) {
    const pkgFileName = `c109-${spec.slug}.map-template-package.json`;
    const plainFileName = `c109-${spec.slug}.map-template.json`;
    const pkgPath = join(mapsDir, pkgFileName);
    const plainPath = join(mapsDir, plainFileName);

    assert.ok(existsSync(pkgPath), `Missing ${pkgFileName}`);
    assert.ok(existsSync(plainPath), `Missing ${plainFileName}`);

    const pkgRaw = readFileSync(pkgPath, 'utf8');
    const plainRaw = readFileSync(plainPath, 'utf8');

    assert.equal(pkgRaw.includes('AI初稿'), false, `${pkgFileName} contains residual AI初稿`);
    assert.equal(plainRaw.includes('AI初稿'), false, `${plainFileName} contains residual AI初稿`);

    // 1. Validate plain map-template.json with real domain parser
    const parsedPlain = parseMapTemplateFile(plainRaw);
    const plainBooths = parsedPlain.cells.reduce((sum, cell) => sum + (cell.split === 'double' ? 2 : 1), 0);
    assert.equal(plainBooths, spec.booths, `${plainFileName} booth count mismatch`);

    const prefixes = [...new Set(parsedPlain.cells.map(c => c.prefix))];
    assert.equal(prefixes.length, spec.prefixCount, `${plainFileName} prefix count mismatch`);
    assert.equal(prefixes[0], spec.first, `${plainFileName} first prefix mismatch`);
    assert.equal(prefixes[prefixes.length - 1], spec.last, `${plainFileName} last prefix mismatch`);

    // 2. Validate package map-template-package.json + embedded raster dimensions
    const pkgDoc = JSON.parse(pkgRaw) as {
      format: string;
      template: Parameters<typeof validateMapTemplateFile>[0];
      image: { type: string; base64: string };
    };
    assert.equal(pkgDoc.format, 'stallrun.map-template-package.v1');
    validateMapTemplateFile(pkgDoc.template);

    const pkgFile = new File([pkgRaw], pkgFileName, { type: 'application/json' });
    const imported = await readTemplateImport(pkgFile, false);
    assert.equal(imported.template.cells.length, parsedPlain.cells.length, `${pkgFileName} cell count mismatch`);
    assert.equal(imported.template.name, parsedPlain.name, `${pkgFileName} name mismatch`);

    const rasterBytes = Buffer.from(pkgDoc.image.base64, 'base64');
    const raster = await inspectCloudRaster(
      new Blob([rasterBytes], { type: pkgDoc.image.type }),
      pkgDoc.template.background?.name ?? `${spec.slug}.png`,
      pkgDoc.image.type,
    );
    assert.equal(raster.width, pkgDoc.template.background?.width, `${pkgFileName} raster width mismatch`);
    assert.equal(raster.height, pkgDoc.template.background?.height, `${pkgFileName} raster height mismatch`);
  }

  // 3. Validate all-halls ZIP archive round-trip
  const zipPath = join(mapsDir, 'c109-tokyo-bigsight-all-halls.zip');
  assert.ok(existsSync(zipPath), 'Missing c109-tokyo-bigsight-all-halls.zip');
  const zipBytes = new Uint8Array(readFileSync(zipPath));
  const entries = await readZipArchive(zipBytes, {
    maxEntries: 16,
    maxEntryBytes: 5 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
  });
  assert.equal(entries.size, EXPECTED_C109_HALLS.length + 1, 'ZIP should contain 8 hall packages + README.md');
  const readmeEntry = entries.get('README.md');
  assert.ok(readmeEntry, 'ZIP missing README.md');
  const readmeText = new TextDecoder('utf-8').decode(readmeEntry.data);
  assert.match(readmeText, /简体中文/);
  assert.match(readmeText, /日本語/);
  assert.match(readmeText, /English/);
  for (const spec of EXPECTED_C109_HALLS) {
    assert.ok(entries.has(`c109-${spec.slug}.map-template-package.json`), `ZIP missing c109-${spec.slug}`);
  }
});

test('all static assets under public/ (and dist/ when built) stay strictly < 24 MiB and #promo stays 100% lazy', () => {
  const promoDir = join(root, 'public/promo');
  for (const lang of ['zh', 'ja', 'en'] as const) {
    const mp4 = join(promoDir, `sokubuy-v070-promo-${lang}.mp4`);
    const poster = join(promoDir, `promo-poster-${lang}.jpg`);
    assert.ok(existsSync(mp4), `Missing promo MP4: public/promo/sokubuy-v070-promo-${lang}.mp4`);
    assert.ok(existsSync(poster), `Missing promo poster: public/promo/promo-poster-${lang}.jpg`);
    assert.ok(statSync(mp4).size > 1_000_000, `Promo MP4 ${lang} unexpectedly small`);
  }

  for (const baseDir of [join(root, 'public'), join(root, 'dist')]) {
    for (const file of walkFiles(baseDir)) {
      const size = statSync(file).size;
      assert.ok(
        size < CLOUDFLARE_WORKERS_SAFE_MAX_BYTES,
        `Asset exceeds 24 MiB Workers ceiling (${(size / (1024 * 1024)).toFixed(2)} MiB): ${relative(root, file)}`,
      );
    }
  }

  // Assert zero main-entry sync JS bloat when dist/ is built
  const distAssets = join(root, 'dist/assets');
  if (existsSync(distAssets)) {
    const entryJs = readdirSync(distAssets).find(name => /^index-[^.]+\.js$/.test(name));
    assert.ok(entryJs, 'Expected built entry bundle dist/assets/index-*.js');
    const entrySize = statSync(join(distAssets, entryJs)).size;
    assert.ok(entrySize < 235 * 1024, `Main entry JS bloated to ${(entrySize / 1024).toFixed(1)} KiB (limit < 235 KiB)`);
  }

  // Lazy-loading & zero sync entry bloat guard
  const appSource = read('src/App.tsx');
  assert.match(appSource, /const\s+PromoHubPage\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/components\/promo\/PromoHubPage\.tsx['"]\s*\)\s*\)/);
  assert.doesNotMatch(appSource, /^import\s+.*components\/promo\//m, 'App.tsx must never statically import PromoHubPage');

  const i18nCore = read('src/i18n/index.ts');
  assert.doesNotMatch(i18nCore, /promo-i18n|c109-maps-catalog/, 'src/i18n/index.ts must not import promo corpus');

  // Module size & OKLCH token hygiene for src/components/promo/
  const promoSrcDir = join(root, 'src/components/promo');
  assert.ok(existsSync(promoSrcDir), 'src/components/promo must exist');
  for (const entry of readdirSync(promoSrcDir)) {
    const rel = `src/components/promo/${entry}`;
    if (/\.[tj]sx?$/.test(entry)) {
      const lines = lineCount(rel);
      assert.ok(lines <= 420, `${rel} has ${lines} lines (limit <= 420)`);
    }
    if (entry.endsWith('.css')) {
      const css = read(rel);
      assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${rel} must only use --ui-* OKLCH tokens`);
      assert.match(css, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/, `${rel} must respect prefers-reduced-motion`);
    }
  }
});

test('RESERVED_ROUTE_SLUGS stays untouched, isStandaloneHashRoute covers #promo, and #promo/#overview/#roadmap render cleanly in zh-CN, ja, and en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(async () => {
    await server.close();
  });

  const cleanRoutes = await server.ssrLoadModule('/src/lib/clean-routes.ts');
  assert.equal(cleanRoutes.RESERVED_ROUTE_SLUGS.has('promo'), false, 'RESERVED_ROUTE_SLUGS must NOT be modified to include promo');
  assert.equal(cleanRoutes.isStandaloneHashRoute('#promo'), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute('#promo?lang=ja'), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute('#promo?lang=en'), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute('#environment'), false);

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const PromoHubPage = (await server.ssrLoadModule('/src/components/promo/PromoHubPage.tsx')).default;
  const PublicShowcaseMod = await server.ssrLoadModule('/src/components/PublicShowcasePages.tsx');
  const LoginPage = (await server.ssrLoadModule('/src/components/LoginPage.tsx')).default;

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      const promoHtml = renderToStaticMarkup(createElement(PromoHubPage, {
        appVersion: '0.8.0',
        onNavigate() {},
      }));
      assert.equal(promoHtml.includes('undefined'), false, `PromoHubPage (${locale}) rendered undefined`);
      assert.ok(promoHtml.length > 2000, `PromoHubPage (${locale}) unexpectedly short`);
      assert.ok(promoHtml.includes('c109-tokyo-bigsight-all-halls.zip'), `PromoHubPage (${locale}) missing ZIP download`);
      assert.ok(promoHtml.includes('4,374'), `PromoHubPage (${locale}) missing east123 booth count`);
      assert.ok(promoHtml.includes('127'), `PromoHubPage (${locale}) missing corp booth count`);
      assert.ok(promoHtml.includes('sokubuy-v070-promo-'), `PromoHubPage (${locale}) missing promo video source`);
      if (locale === 'zh-CN') {
        assert.equal(promoHtml.includes('口令'), false, 'Chinese #promo copy must not use 口令');
      }

      for (const section of ['overview', 'roadmap'] as const) {
        const showcaseHtml = renderToStaticMarkup(createElement(PublicShowcaseMod.default, {
          section,
          appVersion: '0.8.0',
          onNavigate() {},
        }));
        assert.equal(showcaseHtml.includes('undefined'), false, `Showcase ${section} (${locale}) rendered undefined`);
        assert.ok(showcaseHtml.includes('showcase-top-tabs'), `Showcase ${section} (${locale}) missing #promo top nav bar`);
      }

      const loginHtml = renderToStaticMarkup(createElement(LoginPage, {
        client: null,
        loading: false,
        restoreError: '',
        notice: '',
        invitation: null,
        onRetry() {},
        onDemo() {},
      }));
      assert.ok(loginHtml.includes('href="#promo"'), `LoginPage (${locale}) missing direct #promo link`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('v0.7.0 release manifest, lockfile, and docs baseline are preserved across releases', () => {
  const manifest = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(manifest.version, lock.version);
  assert.equal(manifest.version, lock.packages[''].version);
  assert.match(manifest.version, /^0\.[7-9]\.\d+$/);

  const releaseLog = read('docs/release-log.md');
  assert.match(releaseLog, /\| v0\.7\.0 \| \S/);

  for (const docPath of ['docs/handoff.md', 'docs/roadmap.md']) {
    const doc = read(docPath);
    assert.match(doc, /v0\.7\.0/);
  }
});

test('default task thumbnail is catalog and every rehearsal booth ships multi-image catalog, product, and booth artwork', async () => {
  const { defaultFieldPreferences } = await import('../src/lib/field-preferences.ts');
  const { createRehearsalSupabaseClient } = await import('../src/lib/rehearsal-field-client.ts');
  const { loadCloudDemandTasks } = await import('../src/lib/cloud-demand.ts');

  const prefs = defaultFieldPreferences();
  assert.equal(prefs.normal.thumbnail, 'catalog');
  assert.equal(prefs.deferred.thumbnail, 'catalog');

  const store = new Map<string, string>();
  const storage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem: key => store.get(key) ?? null,
    key: idx => [...store.keys()][idx] ?? null,
    removeItem: key => { store.delete(key); },
    setItem: (key, value) => { store.set(String(key), String(value)); },
  };
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const tasks = await loadCloudDemandTasks(
    sandbox.client,
    sandbox.teamId,
    sandbox.eventId,
    new AbortController().signal,
    sandbox.userId,
  );
  assert.ok(tasks.length >= 17, `Expected >= 17 seeded rehearsal tasks, got ${tasks.length}`);

  const boothCatalogFirst = new Map<string, string>();
  const boothPhotoByBooth = new Map<string, string>();
  for (const task of tasks) {
    const catalog = task.catalogImages ?? [];
    assert.ok(catalog.length >= 2, `${task.boothCode} (${task.boothName}) must have >= 2 catalogImages, got ${catalog.length}`);
    const catalogUrls = new Set(catalog.map(img => img.url));
    assert.equal(catalogUrls.size, catalog.length, `${task.boothCode} catalogImages must have distinct URLs`);

    assert.ok(task.boothPhoto?.url, `${task.boothCode} (${task.boothName}) must include a boothPhoto`);

    if (task.itemName.trim().length > 0) {
      const products = task.productImages ?? [];
      assert.ok(products.length >= 2, `${task.boothCode} (${task.itemName}) must have >= 2 productImages, got ${products.length}`);
      const productUrls = new Set(products.map(img => img.url));
      assert.equal(productUrls.size, products.length, `${task.boothCode} productImages must have distinct URLs`);
      for (const url of productUrls) {
        assert.equal(catalogUrls.has(url), false, `${task.boothCode} productImages must be distinct from catalogImages`);
      }
    } else {
      assert.equal((task.productImages ?? []).length, 0, `${task.boothCode} productless task should keep empty productImages`);
    }

    const prevCatalog = boothCatalogFirst.get(task.eventBoothId);
    if (prevCatalog) assert.equal(prevCatalog, catalog[0]!.url);
    else boothCatalogFirst.set(task.eventBoothId, catalog[0]!.url);

    const prevBoothPhoto = boothPhotoByBooth.get(task.eventBoothId);
    if (prevBoothPhoto) assert.equal(prevBoothPhoto, task.boothPhoto.url);
    else boothPhotoByBooth.set(task.eventBoothId, task.boothPhoto.url);
  }

  assert.equal(new Set(boothCatalogFirst.values()).size, boothCatalogFirst.size, 'Distinct rehearsal booths must not borrow another booth catalog image');
  assert.equal(new Set(boothPhotoByBooth.values()).size, boothPhotoByBooth.size, 'Distinct rehearsal booths must have unique boothPhoto artwork');
});

test('ja/en field compact button labels stay concise to avoid mobile button overflow', async () => {
  const { fieldDeepBoothJa } = await import('../src/i18n/field-deep-booth-ja.ts');
  const { fieldDeepBoothEn } = await import('../src/i18n/field-deep-booth-en.ts');
  const { fieldDeepCardJa } = await import('../src/i18n/field-deep-card-ja.ts');
  const { fieldDeepCardEn } = await import('../src/i18n/field-deep-card-en.ts');
  const { fieldDeepSettingsJa } = await import('../src/i18n/field-deep-settings-ja.ts');
  const { fieldDeepSettingsEn } = await import('../src/i18n/field-deep-settings-en.ts');
  const { fieldDeepEnumsJa } = await import('../src/i18n/field-deep-enums-ja.ts');
  const { fieldDeepEnumsEn } = await import('../src/i18n/field-deep-enums-en.ts');
  const { fieldDeepRouteJa } = await import('../src/i18n/field-deep-route-ja.ts');
  const { fieldPanelsJa } = await import('../src/i18n/field-panels-ja.ts');
  const { fieldPanelsEn } = await import('../src/i18n/field-panels-en.ts');

  const visualWidth = (s: string) => [...s].reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) > 0x2e80 ? 2 : 1), 0);

  // Booth purchase confirm button sits inside a narrow 76-84px mobile grid track.
  for (const outcome of [fieldDeepBoothJa.boothOutcomePurchased, fieldDeepBoothJa.boothOutcomePartial, fieldDeepBoothJa.boothOutcomeUnavailable]) {
    const rendered = fieldDeepBoothJa.boothConfirmOutcome.replace('{outcome}', outcome);
    assert.ok(visualWidth(rendered) <= 8, `JA boothConfirmOutcome too wide: "${rendered}"`);
  }
  assert.equal(fieldDeepBoothJa.boothConfirmOutcome.replace('{outcome}', fieldDeepBoothJa.boothOutcomePurchased), '購入済み');
  for (const outcome of [fieldDeepBoothEn.boothOutcomePurchased, fieldDeepBoothEn.boothOutcomePartial, fieldDeepBoothEn.boothOutcomeUnavailable]) {
    const rendered = fieldDeepBoothEn.boothConfirmOutcome.replace('{outcome}', outcome);
    assert.ok(visualWidth(rendered) <= 9, `EN boothConfirmOutcome too wide: "${rendered}"`);
  }

  // Swipe rail compact action buttons (3-up in ~220px rail).
  const compactKeys = [
    'cardCompactDetail', 'cardCompactFocusPrice', 'cardCompactFocusNote', 'cardCompactViewCurrentImage',
    'cardCompactCatalogImages', 'cardCompactBoothPhoto', 'cardCompactOpenBoothUrl', 'cardCompactCamera',
    'cardCompactEditPartial', 'cardCompactEditUnavailable', 'cardCompactCompletePartial',
    'cardCompactCompleteUnavailable', 'cardCompactCompleteCancelled', 'cardCompactLocate', 'cardCompactShare',
    'cardMarkDone', 'cardUndoDone',
  ] as const;
  for (const key of compactKeys) {
    assert.ok(visualWidth(fieldDeepCardJa[key]) <= 8, `JA ${key} too wide: "${fieldDeepCardJa[key]}"`);
    assert.ok(visualWidth(fieldDeepCardEn[key]) <= 10, `EN ${key} too wide: "${fieldDeepCardEn[key]}"`);
  }

  // Tight multi-column segmented controls & filter status chips.
  for (const key of ['setPrefixTemplate', 'setPrefixShow', 'setPrefixHide', 'setSwipeModeIcons', 'setSwipeModeDefer', 'setSwipeModeNone'] as const) {
    assert.ok(visualWidth(fieldDeepSettingsJa[key]) <= 10, `JA ${key} too wide: "${fieldDeepSettingsJa[key]}"`);
    assert.ok(visualWidth(fieldDeepSettingsEn[key]) <= 10, `EN ${key} too wide: "${fieldDeepSettingsEn[key]}"`);
  }
  for (const key of ['enumCornerBottomLeft', 'enumCornerBottomRight', 'enumCornerTopLeft', 'enumCornerTopRight'] as const) {
    assert.ok(visualWidth(fieldDeepEnumsJa[key]) <= 6, `JA ${key} too wide: "${fieldDeepEnumsJa[key]}"`);
    assert.ok(visualWidth(fieldDeepEnumsEn[key]) <= 8, `EN ${key} too wide: "${fieldDeepEnumsEn[key]}"`);
  }
  assert.ok(visualWidth(fieldDeepRouteJa.routeEdVisSharedOption) <= 12, `JA routeEdVisSharedOption too wide: "${fieldDeepRouteJa.routeEdVisSharedOption}"`);
  assert.ok(visualWidth(fieldPanelsJa.filterStatusCancelled) <= 8, `JA filterStatusCancelled too wide: "${fieldPanelsJa.filterStatusCancelled}"`);
  assert.ok(visualWidth(fieldPanelsJa.purchaseOutcomeFull) <= 8, `JA purchaseOutcomeFull too wide: "${fieldPanelsJa.purchaseOutcomeFull}"`);
  assert.ok(visualWidth(fieldPanelsEn.purchaseOutcomeFull) <= 8, `EN purchaseOutcomeFull too wide: "${fieldPanelsEn.purchaseOutcomeFull}"`);
});
