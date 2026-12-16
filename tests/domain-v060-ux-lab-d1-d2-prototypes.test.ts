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
 * 1. Route parsing (#ux-lab) & React.lazy isolation (must never pollute #lab)
 * ============================================================================ */

test('ux-lab route parser handles #ux-lab with query params and never collides with #lab or other routes', async () => {
  const routeMod = await server.ssrLoadModule('/src/lib/ux-lab-route.ts');

  assert.equal(routeMod.isUxLabHash('#ux-lab'), true);
  assert.equal(routeMod.isUxLabHash('#ux-lab?tab=d2&lang=ja'), true);
  assert.equal(routeMod.isUxLabHash('#ux-lab?scheme=c'), true);
  assert.equal(routeMod.isUxLabHash('#lab'), false);
  assert.equal(routeMod.isUxLabHash('#lab?ref=abc'), false);
  assert.equal(routeMod.isUxLabHash('#ux-lab-extra'), false);
  assert.equal(routeMod.isUxLabHash('#field'), false);
  assert.equal(routeMod.isUxLabHash('#portal=tok'), false);

  assert.deepEqual(routeMod.parseUxLabHash('#ux-lab'), {
    active: true,
    tab: 'd1',
    scheme: 'a',
    teamId: null,
  });
  assert.deepEqual(routeMod.parseUxLabHash('#ux-lab?tab=d2&scheme=b&team=team-bay-runners'), {
    active: true,
    tab: 'd2',
    scheme: 'b',
    teamId: 'team-bay-runners',
  });
  assert.deepEqual(routeMod.parseUxLabHash('#ux-lab?tab=invalid&scheme=z'), {
    active: true,
    tab: 'd1',
    scheme: 'a',
    teamId: null,
  });
  assert.equal(routeMod.parseUxLabHash('#lab').active, false);

  const formatted = routeMod.formatUxLabHash({ tab: 'd2', scheme: 'c', teamId: 'team-kanto-indie', lang: 'ja' });
  assert.ok(formatted.startsWith('#ux-lab?'));
  assert.equal(routeMod.isUxLabHash(formatted), true);
  const roundTripped = routeMod.parseUxLabHash(formatted);
  assert.equal(roundTripped.tab, 'd2');
  assert.equal(roundTripped.scheme, 'c');
  assert.equal(roundTripped.teamId, 'team-kanto-indie');
});

test('App.tsx lazily mounts UxLabPage for #ux-lab without polluting #lab, #field, #portal, or WorkspaceDirectory', () => {
  const appSrc = readSource('src/App.tsx');
  assert.match(
    appSrc,
    /const\s+UxLabPage\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/components\/ux-lab\/UxLabPage\.tsx['"]\s*\)\s*\)/,
    'App.tsx must lazily load UxLabPage via React.lazy',
  );
  assert.doesNotMatch(
    appSrc,
    /import\s+[\s\S]*from\s+['"]\.\/components\/ux-lab\//,
    'App.tsx must never statically import anything from src/components/ux-lab/',
  );
  assert.match(appSrc, /#ux-lab|isUxLabHash/, 'App.tsx must recognize #ux-lab');
  assert.match(appSrc, /const\s+RuleLab\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/components\/RuleLab\.tsx['"]\s*\)\s*\)/);
  assert.match(appSrc, /id:\s*['"]lab['"]\s+as\s+Page/, 'existing #lab navigation entry must stay intact');

  // Verify no core entry pulls ux-lab synchronously into its bundle
  const isolatedEntries = [
    'src/components/FieldPage.tsx',
    'src/components/LiveFieldPage.tsx',
    'src/components/EventFieldPage.tsx',
    'src/components/CustomerPortalPage.tsx',
    'src/components/CustomerPortalIntakePage.tsx',
    'src/components/PublicShowcasePages.tsx',
    'src/components/EnvironmentPage.tsx',
    'src/components/WorkspaceDirectory.tsx',
    'src/components/RuleLab.tsx',
  ];
  for (const rel of isolatedEntries) {
    const src = readSource(rel);
    assert.doesNotMatch(src, /ux-lab/, `${rel} must remain completely isolated from ux-lab`);
  }
});

/* ============================================================================
 * 2. D1 Pure Domain: filtering, year x month coupling, folders, personal top-10
 * ============================================================================ */

test('D1 fixtures represent realistic multi-year doujin events with no hardcoded edition field', async () => {
  const fixturesMod = await server.ssrLoadModule('/src/lib/ux-lab-fixtures.ts');
  const initial = fixturesMod.createUxLabInitialState();

  assert.ok(initial.events.length >= 14, 'dataset needs >= 14 events to exercise Personal Home Top-10 truncation');
  assert.ok(initial.teams.length >= 4, 'dataset needs >= 4 teams covering owner/manager/member/guest');

  const names = initial.events.map((e: { name: string }) => e.name).join(' ');
  assert.match(names, /コミケ|C104|C109/, 'dataset should include Comiket series events');
  assert.match(names, /コミティア/, 'dataset should include Comitia series events');
  assert.match(names, /ボーカロイドマスター|ボマス/, 'dataset should include Vocaloid Master events');

  for (const ev of initial.events) {
    assert.equal('edition' in ev, false, 'events must NOT have a hardcoded edition field');
    assert.equal('editionNumber' in ev, false, 'events must NOT have a hardcoded editionNumber field');
  }
});

test('D1 pure filtering enforces year x month coupling, multi-status filter, folder CRUD, and unfiled invariant', async () => {
  const domain = await server.ssrLoadModule('/src/lib/ux-lab-domain.ts');
  const fixtures = await server.ssrLoadModule('/src/lib/ux-lab-fixtures.ts');
  const { events, folders: initialFolders } = fixtures.createUxLabInitialState();

  // Years descending
  const years: number[] = domain.collectAvailableYears(events);
  assert.ok(years.length >= 3, 'fixture events should span at least 3 years');
  for (let i = 1; i < years.length; i++) {
    assert.ok(years[i - 1] > years[i], 'available years must be sorted descending');
  }

  // Year -> Month coupling
  const targetYear = years[0];
  const monthsForYear: number[] = domain.collectAvailableMonthsForYear(events, targetYear);
  assert.ok(monthsForYear.length >= 2);
  assert.deepEqual(domain.collectAvailableMonthsForYear(events, null), []);

  // Reconcile date filter clears month when year is cleared or month absent in target year
  assert.deepEqual(domain.reconcileDateFilter(events, { year: null, month: 8 }), { year: null, month: null });
  const absentMonth = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].find(m => !monthsForYear.includes(m));
  if (absentMonth !== undefined) {
    assert.deepEqual(domain.reconcileDateFilter(events, { year: targetYear, month: absentMonth }), {
      year: targetYear,
      month: null,
    });
  }
  assert.deepEqual(domain.reconcileDateFilter(events, { year: targetYear, month: monthsForYear[0] }), {
    year: targetYear,
    month: monthsForYear[0],
  });

  // Status + year + month filtering
  const filteredByYm = domain.filterD1Events(events, initialFolders, {
    year: targetYear,
    month: monthsForYear[0],
    statuses: [],
    query: '',
    folderId: null,
  });
  assert.ok(filteredByYm.length >= 1);
  for (const ev of filteredByYm) {
    const ym = domain.extractEventYearMonth(ev);
    assert.equal(ym.year, targetYear);
    assert.equal(ym.month, monthsForYear[0]);
  }

  const activeAndPrepared = domain.filterD1Events(events, initialFolders, {
    year: null,
    month: null,
    statuses: ['active', 'prepared'],
    query: '',
    folderId: null,
  });
  assert.ok(activeAndPrepared.length >= 2);
  assert.ok(activeAndPrepared.every((ev: { status: string }) => ev.status === 'active' || ev.status === 'prepared'));

  // Year/Month grouping sorted newest first
  const grouped = domain.groupEventsByYearMonth(events);
  assert.ok(grouped.length >= 4);
  for (let i = 1; i < grouped.length; i++) {
    const prevKey = grouped[i - 1].year * 100 + grouped[i - 1].month;
    const currKey = grouped[i].year * 100 + grouped[i].month;
    assert.ok(prevKey > currKey, 'year-month groups must be ordered newest first');
  }

  // Folder CRUD: create, duplicate rejection, rename, assign (exclusive in scope), remove, delete
  const teamId = events[0].teamId;
  const teamEvents = events.filter((e: { teamId: string }) => e.teamId === teamId);
  const teamFolders = initialFolders.filter((f: { scope: string; teamId?: string }) => f.scope === 'team' && f.teamId === teamId);

  const emptyErr = domain.createFolder(teamFolders, { scope: 'team', teamId, name: '   ' });
  assert.equal(emptyErr.ok, false);
  assert.equal(emptyErr.reason, 'empty_name');

  const createdRes = domain.createFolder(teamFolders, { scope: 'team', teamId, name: '夏コミ精選' });
  assert.equal(createdRes.ok, true);
  const createdId = createdRes.folder.id;

  const dupRes = domain.createFolder(createdRes.folders, { scope: 'team', teamId, name: '夏コミ精選' });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.reason, 'duplicate_name');

  const renamedRes = domain.renameFolder(createdRes.folders, createdId, '冬・夏コミ厳選');
  assert.equal(renamedRes.ok, true);
  assert.equal(
    renamedRes.folders.find((f: { id: string; name: string }) => f.id === createdId)?.name,
    '冬・夏コミ厳選',
  );

  // Assign two events into the folder
  const targetEventIds = teamEvents.slice(0, 2).map((e: { id: string }) => e.id);
  const assigned = domain.assignEventsToFolder(renamedRes.folders, createdId, targetEventIds);
  const inFolder = domain.filterD1Events(teamEvents, assigned, {
    year: null, month: null, statuses: [], query: '', folderId: createdId,
  });
  assert.deepEqual(
    inFolder.map((e: { id: string }) => e.id).sort(),
    [...targetEventIds].sort(),
  );

  // Remove one event from folder -> moves to unfiled
  const removed = domain.removeEventsFromFolder(assigned, createdId, [targetEventIds[0]]);
  const unfiled = domain.filterD1Events(teamEvents, removed, {
    year: null, month: null, statuses: [], query: '', folderId: '__unfiled__',
  });
  assert.ok(unfiled.some((e: { id: string }) => e.id === targetEventIds[0]));
  assert.equal(domain.countUnfiledEvents(teamEvents, removed), unfiled.length);

  // Deleting folder preserves all events (returns them to unfiled, never deletes events)
  const afterDelete = domain.deleteFolder(removed, createdId);
  assert.equal(afterDelete.some((f: { id: string }) => f.id === createdId), false);
  const stillAllEvents = domain.filterD1Events(teamEvents, afterDelete, {
    year: null, month: null, statuses: [], query: '', folderId: null,
  });
  assert.equal(stillAllEvents.length, teamEvents.length);
});

test('Personal Home strictly truncates to latest 10 events by joinedOrder and exposes hasMore + hiddenCount', async () => {
  const domain = await server.ssrLoadModule('/src/lib/ux-lab-domain.ts');
  const fixtures = await server.ssrLoadModule('/src/lib/ux-lab-fixtures.ts');
  const { events } = fixtures.createUxLabInitialState();

  assert.equal(domain.PERSONAL_HOME_RECENT_LIMIT, 10);
  const slice = domain.selectPersonalHomeRecentEvents(events);
  assert.equal(slice.visible.length, 10, 'Personal Home must cap visible cards at exactly 10');
  assert.equal(slice.totalCount, events.length);
  assert.equal(slice.hasMore, true);
  assert.equal(slice.hiddenCount, events.length - 10);

  for (let i = 1; i < slice.visible.length; i++) {
    assert.ok(
      slice.visible[i - 1].joinedOrder > slice.visible[i].joinedOrder,
      'Personal Home recent events must be strictly ordered by joinedOrder descending',
    );
  }

  // Smaller list should not report hasMore
  const smallSlice = domain.selectPersonalHomeRecentEvents(events.slice(0, 4));
  assert.equal(smallSlice.visible.length, 4);
  assert.equal(smallSlice.hasMore, false);
  assert.equal(smallSlice.hiddenCount, 0);
});

/* ============================================================================
 * 3. D2 Pure Domain: multi-team role grouping, 9-photo limit, dual 16:9 + 9:16 crop
 * ============================================================================ */

test('D2 multi-team role grouping covers all 4 roles and enforces 9-photo gallery cap and safe reorder', async () => {
  const domain = await server.ssrLoadModule('/src/lib/ux-lab-domain.ts');
  const fixtures = await server.ssrLoadModule('/src/lib/ux-lab-fixtures.ts');
  const { teams } = fixtures.createUxLabInitialState();

  assert.deepEqual(domain.TEAM_ROLE_ORDER, ['owner', 'manager', 'member', 'guest']);
  const grouped = domain.groupTeamsByRole(teams);
  assert.equal(grouped.all.length, teams.length);
  assert.ok(grouped.owner.length >= 1, 'must have owner team');
  assert.ok(grouped.manager.length >= 1, 'must have manager team');
  assert.ok(grouped.member.length >= 1, 'must have member team');
  assert.ok(grouped.guest.length >= 1, 'must have guest team');
  assert.equal(
    grouped.owner.length + grouped.manager.length + grouped.member.length + grouped.guest.length,
    grouped.all.length,
  );

  // Gallery 9-image limit invariant
  assert.equal(domain.TEAM_GALLERY_MAX_ITEMS, 9);
  let gallery = [...teams[0].gallery];
  let idx = 1;
  while (gallery.length < 9) {
    const res = domain.addTeamGalleryItem(gallery, {
      id: `extra-${idx++}`,
      titleZh: `展示图 ${idx}`,
      titleJa: `ギャラリー ${idx}`,
      captionZh: '现场实拍',
      captionJa: '現地写真',
      palette: 'pine',
      motif: 'grid',
    });
    assert.equal(res.ok, true);
    gallery = res.items;
  }
  assert.equal(domain.validateTeamGallery(gallery).valid, true);
  assert.equal(domain.validateTeamGallery(gallery).remaining, 0);

  // 10th image MUST be rejected
  const overflow = domain.addTeamGalleryItem(gallery, {
    id: 'extra-overflow',
    titleZh: '超限图',
    titleJa: '上限超過',
    captionZh: '应被拒绝',
    captionJa: '拒否されるべき',
    palette: 'sky',
    motif: 'grid',
  });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.reason, 'max_exceeded');
  assert.equal(overflow.items.length, 9);

  // Reorder and remove work deterministically
  const firstId = gallery[0].id;
  const secondId = gallery[1].id;
  const reordered = domain.reorderTeamGalleryItem(gallery, 0, 1);
  assert.equal(reordered[0].id, secondId);
  assert.equal(reordered[1].id, firstId);
  const removed = domain.removeTeamGalleryItem(reordered, firstId);
  assert.equal(removed.length, 8);
  assert.equal(removed.some((item: { id: string }) => item.id === firstId), false);
});

test('D2 dual-aspect banner crop engine preserves exact 16:9 and 9:16 ratios inside [0, 1] normalized bounds', async () => {
  const crop = await server.ssrLoadModule('/src/lib/ux-lab-crop.ts');

  assert.ok(Math.abs(crop.LANDSCAPE_ASPECT - 16 / 9) < 1e-9);
  assert.ok(Math.abs(crop.PORTRAIT_ASPECT - 9 / 16) < 1e-9);

  const sizes = [
    { width: 1920, height: 1080 },
    { width: 1600, height: 1200 },
    { width: 1080, height: 1920 },
    { width: 1200, height: 1200 },
  ];

  for (const image of sizes) {
    const dual = crop.createDefaultDualBannerCrop(image);
    for (const [label, rect, targetAspect] of [
      ['landscape', dual.landscape, crop.LANDSCAPE_ASPECT],
      ['portrait', dual.portrait, crop.PORTRAIT_ASPECT],
    ] as const) {
      assert.ok(rect.x >= -1e-6 && rect.y >= -1e-6, `${label} x/y must be >= 0`);
      assert.ok(rect.x + rect.width <= 1 + 1e-6, `${label} x+w must be <= 1`);
      assert.ok(rect.y + rect.height <= 1 + 1e-6, `${label} y+h must be <= 1`);
      const pixelAspect = (rect.width * image.width) / (rect.height * image.height);
      assert.ok(
        Math.abs(pixelAspect - targetAspect) < 1e-3,
        `${label} aspect mismatch for ${image.width}x${image.height}: got ${pixelAspect}, expected ${targetAspect}`,
      );

      // Moving way out of bounds must clamp cleanly inside [0, 1]
      const movedFar = crop.moveNormCrop(image, rect, 5, -5, targetAspect);
      assert.ok(movedFar.x >= 0 && movedFar.y >= 0);
      assert.ok(movedFar.x + movedFar.width <= 1 + 1e-6);
      assert.ok(movedFar.y + movedFar.height <= 1 + 1e-6);

      // Scaling down and back up preserves exact aspect ratio
      const zoomed = crop.scaleNormCropCentered(image, rect, 0.6, targetAspect);
      assert.ok(zoomed.width < rect.width + 1e-6);
      const zoomedAspect = (zoomed.width * image.width) / (zoomed.height * image.height);
      assert.ok(Math.abs(zoomedAspect - targetAspect) < 1e-3);

      // CSS projection emits finite percentage strings
      const css = crop.cropToCssImageTransform(zoomed);
      assert.match(css.widthPct, /^\d+(\.\d+)?%$/);
      assert.match(css.heightPct, /^\d+(\.\d+)?%$/);
      assert.match(css.leftPct, /^-?\d+(\.\d+)?%$/);
      assert.match(css.topPct, /^-?\d+(\.\d+)?%$/);
    }
  }

  // Panoramic source (4000x1000) shrunk to 20% portrait crop has width 0.028125 (< 0.05);
  // CSS projection must preserve exact width instead of clamping at 5%.
  const pano = { width: 4000, height: 1000 };
  const panoPortraitMin = crop.createDefaultNormCrop(pano, crop.PORTRAIT_ASPECT, 0.2);
  assert.ok(panoPortraitMin.width < 0.05 && panoPortraitMin.width > 0.02);
  const panoCss = crop.cropToCssImageTransform(panoPortraitMin);
  assert.ok(Number.parseFloat(panoCss.widthPct) > 3500, `expected > 3500% widthPct for narrow panoramic crop, got ${panoCss.widthPct}`);
});

/* ============================================================================
 * 4. Bilingual zh-CN / ja completeness, SSR render, and <= 350 lines guard
 * ============================================================================ */

test('UX Lab i18n catalogs have zero empty strings in zh-CN & ja and UxLabPage renders cleanly in both locales', async () => {
  const i18nMod = await server.ssrLoadModule('/src/components/ux-lab/i18n.ts');
  const zhKeys = Object.keys(i18nMod.UX_LAB_MESSAGES_ZH);
  const jaKeys = Object.keys(i18nMod.UX_LAB_MESSAGES_JA);

  assert.ok(zhKeys.length >= 40, 'expected comprehensive UX Lab message catalog');
  assert.deepEqual([...jaKeys].sort(), [...zhKeys].sort(), 'ja catalog must cover every zh-CN key');

  for (const locale of ['zh-CN', 'ja'] as const) {
    const t = i18nMod.getUxLabTranslator(locale);
    for (const key of zhKeys) {
      const text = t(key);
      assert.equal(typeof text, 'string');
      assert.ok(text.trim().length > 0, `empty translation for ${locale}:${key}`);
    }
  }

  const pageMod = await server.ssrLoadModule('/src/components/ux-lab/UxLabPage.tsx');
  const UxLabPage = pageMod.default;
  assert.equal(typeof UxLabPage, 'function');

  for (const locale of ['zh-CN', 'ja'] as const) {
    setLocale(locale);
    const htmlD1 = renderToStaticMarkup(createElement(UxLabPage, { initialTab: 'd1', initialScheme: 'a' }));
    const htmlD2 = renderToStaticMarkup(createElement(UxLabPage, { initialTab: 'd2' }));
    for (const html of [htmlD1, htmlD2]) {
      assert.ok(html.length > 400, `expected substantial SSR markup for ${locale}`);
      assert.equal(html.includes('undefined'), false, `SSR output for ${locale} leaked "undefined"`);
      assert.equal(html.includes('NaN'), false, `SSR output for ${locale} leaked "NaN"`);
    }
  }
});

test('all newly added ux-lab modules stay strictly <= 350 lines and use OKLCH --ui-* tokens in CSS', () => {
  const uxLabDir = new URL('src/components/ux-lab/', root);
  assert.ok(existsSync(uxLabDir), 'src/components/ux-lab/ directory must exist');

  const uxLabFiles = readdirSync(uxLabDir)
    .filter(file => /\.(ts|tsx|css)$/.test(file))
    .map(file => join('src/components/ux-lab', file).replace(/\\/g, '/'));
  assert.ok(uxLabFiles.length >= 8, 'expected modular component slices under src/components/ux-lab/');

  const libFiles = [
    'src/lib/ux-lab-route.ts',
    'src/lib/ux-lab-domain.ts',
    'src/lib/ux-lab-crop.ts',
    'src/lib/ux-lab-fixtures.ts',
  ];

  for (const rel of [...libFiles, ...uxLabFiles]) {
    assert.ok(existsSync(new URL(rel, root)), `expected module ${rel} to exist`);
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (strict limit <= 350)`);
  }

  const cssFiles = uxLabFiles.filter(f => f.endsWith('.css'));
  assert.ok(cssFiles.length >= 1, 'expected at least one scoped ux-lab stylesheet');
  for (const cssFile of cssFiles) {
    const css = readSource(cssFile);
    assert.doesNotMatch(
      css,
      /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
      `${cssFile} must strictly use OKLCH --ui-* tokens with zero hardcoded hex/rgb/hsl colors`,
    );
  }

  // Regression guards for P2 blind-review fixes: focus-trap recapture & lost-pointer-capture cleanup
  const uxSheetSrc = readSource('src/components/ux-lab/UxSheet.tsx');
  assert.match(uxSheetSrc, /select:not\(:disabled\),\s*textarea:not\(:disabled\)/);
  assert.match(uxSheetSrc, /getClientRects\(\)\.length\s*>\s*0/);
  assert.match(uxSheetSrc, /!panel\.contains\(document\.activeElement\)/);

  const dualCropSrc = readSource('src/components/ux-lab/D2DualCropPreview.tsx');
  assert.match(dualCropSrc, /onLostPointerCapture=\{endDrag\}/);
  assert.match(dualCropSrc, /if\s*\(\s*dragRef\.current\s*\)\s*return;/);
  assert.match(dualCropSrc, /event\.buttons\s*&\s*1/);
});
