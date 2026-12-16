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

  const libDir = new URL('src/lib/', root);
  const libFiles = readdirSync(libDir)
    .filter(file => /^ux-lab-.*\.ts$/.test(file))
    .map(file => join('src/lib', file).replace(/\\/g, '/'));
  for (const requiredLib of [
    'src/lib/ux-lab-route.ts',
    'src/lib/ux-lab-domain.ts',
    'src/lib/ux-lab-crop.ts',
    'src/lib/ux-lab-fixtures.ts',
    'src/lib/ux-lab-folder-meta.ts',
    'src/lib/ux-lab-notes.ts',
    'src/lib/ux-lab-sheet-gesture.ts',
  ]) {
    assert.ok(libFiles.includes(requiredLib), `expected pure domain module ${requiredLib} to exist`);
  }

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

/* ============================================================================
 * 5. Refinement invariants: Personal Notes, 9 tones x 9 icons, Scheme C timeline,
 *    underline no-scrollbar tabs, full-width 3x3 gallery, and sheet swipe physics
 * ============================================================================ */

test('Personal notes enforce 1000-char limit, 9-image cap, and smart direct_link vs modal resolution', async () => {
  const notes = await server.ssrLoadModule('/src/lib/ux-lab-notes.ts');

  assert.equal(notes.PERSONAL_NOTE_MAX_CHARS, 1000);
  assert.equal(notes.PERSONAL_NOTE_MAX_IMAGES, 9);

  // Character limit: 1000 ok, 1001 rejected
  assert.equal(notes.validatePersonalNote({ markdown: 'あ'.repeat(1000), images: [] }).ok, true);
  const tooLong = notes.validatePersonalNote({ markdown: 'あ'.repeat(1001), images: [] });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.error, 'text_too_long');

  // Image cap: up to 9 ok, 10th rejected
  const mkImg = (i: number) => ({ id: `img-${i}`, palette: 'pine' as const, motif: 'grid' as const });
  const nineImages = Array.from({ length: 9 }, (_, i) => mkImg(i + 1));
  assert.equal(notes.validatePersonalNote({ markdown: 'ok', images: nineImages }).ok, true);
  const tenImages = notes.validatePersonalNote({ markdown: 'ok', images: [...nineImages, mkImg(10)] });
  assert.equal(tenImages.ok, false);
  assert.equal(tenImages.error, 'too_many_images');

  const addedRes = notes.addPersonalNoteImages(nineImages.slice(0, 7), [mkImg(8), mkImg(9), mkImg(10)]);
  assert.equal(addedRes.ok, false);
  assert.equal(addedRes.reason, 'max_exceeded');
  assert.equal(addedRes.items.length, 9);
  assert.equal(addedRes.addedCount, 2);
  assert.equal(addedRes.rejectedCount, 1);

  // Smart direct_link vs modal resolution
  const bareHttps = notes.resolvePersonalNoteAction({ markdown: '  https://webcatalog.circle.ms/Circle/123?tab=1  ', images: [] });
  assert.deepEqual(bareHttps, {
    kind: 'direct_link',
    href: 'https://webcatalog.circle.ms/Circle/123?tab=1',
    hasContent: true,
  });

  const bareHttp = notes.resolvePersonalNoteAction({ markdown: 'http://example.com/c109', images: [] });
  assert.equal(bareHttp.kind, 'direct_link');
  assert.equal(bareHttp.href, 'http://example.com/c109');

  // Unsafe schemes MUST NOT resolve to direct_link
  for (const unsafe of [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://files.example.com/list.txt',
    '//example.com/proto-relative',
    '/relative/path',
  ]) {
    const res = notes.resolvePersonalNoteAction({ markdown: unsafe, images: [] });
    assert.equal(res.kind, 'modal', `unsafe URL "${unsafe}" must never trigger direct_link`);
  }

  // Extra char, trailing punctuation, Markdown syntax, multiple links, or >= 1 image MUST resolve to modal
  for (const modalCase of [
    { markdown: 'https://example.com 备注', images: [] },
    { markdown: 'https://example.com.', images: [] },
    { markdown: 'a https://example.com', images: [] },
    { markdown: 'https://a.example.com\nhttps://b.example.com', images: [] },
    { markdown: '[官网](https://example.com)', images: [] },
    { markdown: 'https://example.com/a[map](https://example.org/b)', images: [] },
    { markdown: '<https://example.com>', images: [] },
    { markdown: '**https://example.com**', images: [] },
    { markdown: 'https://example.com', images: [mkImg(1)] },
  ]) {
    const res = notes.resolvePersonalNoteAction(modalCase);
    assert.equal(res.kind, 'modal', `expected modal for ${JSON.stringify(modalCase.markdown)} (images=${modalCase.images.length})`);
    assert.equal(res.hasContent, true);
  }

  // Empty note -> modal with hasContent: false
  assert.deepEqual(notes.resolvePersonalNoteAction(undefined), { kind: 'modal', hasContent: false });
  assert.deepEqual(notes.resolvePersonalNoteAction({ markdown: '   \n  ', images: [] }), { kind: 'modal', hasContent: false });

  // Official event URL sanitizer invariant
  assert.equal(notes.resolveEventOfficialUrl({ officialUrl: ' https://www.comiket.co.jp/ ' }), 'https://www.comiket.co.jp/');
  assert.equal(notes.resolveEventOfficialUrl({ officialUrl: 'javascript:alert(1)' }), null);
  assert.equal(notes.resolveEventOfficialUrl({ officialUrl: '' }), null);
  assert.equal(notes.resolveEventOfficialUrl({}), null);

  // upsertPersonalNote saves valid, rejects overflow, deletes empty
  const saved = notes.upsertPersonalNote({}, 'evt-c109', { markdown: 'https://s.bbeday.cc/', images: [] });
  assert.equal(saved.ok, true);
  assert.equal(Boolean(saved.notes['evt-c109']), true);

  const cleared = notes.upsertPersonalNote(saved.notes, 'evt-c109', { markdown: '   ', images: [] });
  assert.equal(cleared.ok, true);
  assert.equal('evt-c109' in cleared.notes, false);

  const rejected = notes.upsertPersonalNote(saved.notes, 'evt-c109', { markdown: 'x'.repeat(1001), images: [] });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'text_too_long');
});

test('Folder metadata supports 9 OKLCH tones, 9 icon kinds, and strict latin(<=3) / kana(<=1) validation', async () => {
  const folderMeta = await server.ssrLoadModule('/src/lib/ux-lab-folder-meta.ts');
  const domain = await server.ssrLoadModule('/src/lib/ux-lab-domain.ts');

  assert.equal(folderMeta.UX_LAB_FOLDER_TONES.length, 9);
  assert.deepEqual(
    [...folderMeta.UX_LAB_FOLDER_TONES],
    ['pine', 'sky', 'terracotta', 'indigo', 'sakura', 'amber', 'jade', 'violet', 'slate'],
  );

  assert.equal(folderMeta.UX_LAB_FOLDER_ICON_KINDS.length, 9);
  assert.deepEqual(
    [...folderMeta.UX_LAB_FOLDER_ICON_KINDS],
    ['music', 'artbook', 'circle', 'square', 'triangle', 'folder', 'torii', 'latin', 'kana'],
  );

  assert.equal(folderMeta.FOLDER_LATIN_BADGE_MAX_CHARS, 3);
  assert.equal(folderMeta.FOLDER_KANA_BADGE_MAX_CHARS, 1);

  // Latin sanitization & validation (ASCII letters/digits, max 3)
  assert.equal(folderMeta.sanitizeFolderBadgeInput('latin', 'C109!あ'), 'C10');
  assert.equal(folderMeta.sanitizeFolderBadgeInput('latin', 'm3-秋'), 'm3');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: 'C10' }).ok, true);
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: 'M3' }).ok, true);
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: '' }).reason, 'badge_empty');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: 'C109' }).reason, 'latin_too_long');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: 'C1あ' }).reason, 'latin_invalid_char');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'latin', badgeText: 'A-1' }).reason, 'latin_invalid_char');

  // Kana sanitization & validation (Hiragana/Katakana, max 1, including NFD decomposed kana)
  assert.equal(folderMeta.sanitizeFolderBadgeInput('kana', 'A漢ボマス'), 'ボ');
  assert.equal(folderMeta.sanitizeFolderBadgeInput('kana', '123あい'), 'あ');
  assert.equal(folderMeta.sanitizeFolderBadgeInput('kana', 'ホ\u3099'), 'ボ');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: 'ボ' }).ok, true);
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: 'ホ\u3099' }).ok, true);
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: 'あ' }).ok, true);
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: '' }).reason, 'badge_empty');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: 'ボマ' }).reason, 'kana_too_long');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: 'A' }).reason, 'kana_invalid_char');
  assert.equal(folderMeta.validateFolderIcon({ kind: 'kana', badgeText: '音' }).reason, 'kana_invalid_char');

  // Folder CRUD persists new tones and custom icon badges and rejects invalid badge
  const created = domain.createFolder([], {
    scope: 'personal',
    name: '桜・音系',
    colorTone: 'sakura',
    icon: { kind: 'kana', badgeText: '音' },
  });
  assert.equal(created.ok, false);
  assert.equal(created.reason, 'kana_invalid_char');

  const createdOk = domain.createFolder([], {
    scope: 'personal',
    name: '桜・ボカロ',
    colorTone: 'sakura',
    icon: { kind: 'kana', badgeText: 'ボ' },
  });
  assert.equal(createdOk.ok, true);
  assert.equal(createdOk.folder.colorTone, 'sakura');
  assert.deepEqual(createdOk.folder.icon, { kind: 'kana', badgeText: 'ボ' });

  const updated = domain.updateFolder(createdOk.folders, createdOk.folder.id, {
    name: 'コミケ精選',
    colorTone: 'violet',
    icon: { kind: 'latin', badgeText: 'CMK' },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.folder.colorTone, 'violet');
  assert.deepEqual(updated.folder.icon, { kind: 'latin', badgeText: 'CMK' });

  // All 9 tones must be styled in CSS
  const allCss = readdirSync(new URL('src/components/ux-lab/', root))
    .filter(f => f.endsWith('.css'))
    .map(f => readSource(`src/components/ux-lab/${f}`))
    .join('\n');
  for (const tone of ['sky', 'terracotta', 'indigo', 'sakura', 'amber', 'jade', 'violet', 'slate']) {
    assert.match(allCss, new RegExp(`data-tone=['"]${tone}['"]`), `CSS must define OKLCH tone ramp for ${tone}`);
  }
});

test('Scheme C timeline toggle, D2 underline no-scrollbar tabs, full-width 3x3 gallery, and sheet swipe physics', async () => {
  const domain = await server.ssrLoadModule('/src/lib/ux-lab-domain.ts');
  const fixtures = await server.ssrLoadModule('/src/lib/ux-lab-fixtures.ts');
  const gesture = await server.ssrLoadModule('/src/lib/ux-lab-sheet-gesture.ts');
  const { events, notesByEventId } = fixtures.createUxLabInitialState();

  // Fixtures include seeded personal notes covering both direct_link and modal preview cases
  const notesMod = await server.ssrLoadModule('/src/lib/ux-lab-notes.ts');
  const seededActions = Object.values(notesByEventId).map(n => notesMod.resolvePersonalNoteAction(n as never));
  assert.ok(seededActions.some(a => a.kind === 'direct_link'), 'fixtures should seed at least one single-URL direct_link note');
  assert.ok(seededActions.some(a => a.kind === 'modal' && a.hasContent), 'fixtures should seed at least one rich modal note');

  // Scheme C timeline projection toggles cleanly between flat and year/month grouped
  const flatProj = domain.buildD1TimelineProjection(events, false);
  assert.equal(flatProj.mode, 'flat');
  assert.equal(flatProj.events.length, events.length);
  assert.equal(flatProj.groups.length, 0);

  const timelineProj = domain.buildD1TimelineProjection(events, true);
  assert.equal(timelineProj.mode, 'timeline');
  assert.ok(timelineProj.groups.length >= 4);
  const groupedCount = timelineProj.groups.reduce((sum: number, g: { events: unknown[] }) => sum + g.events.length, 0);
  assert.equal(groupedCount, events.length);

  // D1 finalized on Scheme C: legacy parallel A/B files removed
  assert.equal(existsSync(new URL('src/components/ux-lab/D1SchemeA.tsx', root)), false, 'D1SchemeA.tsx should be removed after finalizing on Scheme C');
  assert.equal(existsSync(new URL('src/components/ux-lab/D1SchemeB.tsx', root)), false, 'D1SchemeB.tsx should be removed after finalizing on Scheme C');

  // D2 editor uses DialogTabsBar hideScrollbar + TabsList variant="underline"
  const editorSrc = readSource('src/components/ux-lab/D2TeamEditorDrawer.tsx');
  assert.match(editorSrc, /DialogTabsBar[^>]*hideScrollbar/);
  assert.match(editorSrc, /TabsList[^>]*variant="underline"/);

  // D2 3x3 gallery is compactly sized, centered, keeps 3 equal columns, and empty slots never overflow column track
  const d2Css = readSource('src/components/ux-lab/ux-lab-d2.css');
  assert.match(d2Css, /\.ux-gal\s*\{[^}]*margin-inline:\s*auto/);
  assert.match(d2Css, /\.ux-gal\s*\{[^}]*max-width:\s*(?:4\d\d|5\d\d)px/);
  assert.match(d2Css, /\.ux-gal-grid\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(d2Css, /\.ux-gal-cell\.ux-gal-slot\s*\{[^}]*width:\s*100%/);

  // Polish invariants: icon-only compact folder picker, hover status dropdown, image-corner 40%->80% memo/official icons
  const folderDialogSrc = readSource('src/components/ux-lab/D1FolderDialog.tsx');
  assert.doesNotMatch(folderDialogSrc, /<span>\{t\(`d1\.icon\.\$\{kind\}`/, 'folder icon picker buttons must be compact icon-only without visible text labels');
  const eventCardSrc = readSource('src/components/ux-lab/D1EventCard.tsx');
  assert.match(eventCardSrc, /resolveEventOfficialUrl/);
  assert.match(eventCardSrc, /StickyNote/);
  // 9:16 list row places link/memo/edit icons in the right top-right (.ux-row-top), keeping .ux-row-thumb clean
  assert.match(eventCardSrc, /className="ux-row-top"[\s\S]*?mediaActions/);
  assert.doesNotMatch(eventCardSrc, /className="ux-row-thumb"[\s\S]*?mediaActions[\s\S]*?className="ux-row-body"/);
  const extrasCss = readSource('src/components/ux-lab/ux-lab-extras.css');
  assert.match(extrasCss, /opacity:\s*0\.4\b/);
  assert.match(extrasCss, /opacity:\s*0\.8\b/);
  const schemeCSource = readSource('src/components/ux-lab/D1SchemeC.tsx');
  assert.match(schemeCSource, /ux-status-dd/);

  // Blind-review regression guards: IME composing Escape & shared blob registry isolation
  const uxSheetSource = readSource('src/components/ux-lab/UxSheet.tsx');
  assert.match(uxSheetSource, /event\.isComposing\s*\|\|\s*event\.keyCode\s*===\s*229/);
  const schemeCSrc = readSource('src/components/ux-lab/D1SchemeC.tsx');
  assert.match(schemeCSrc, /isComposing/);
  const d2WorkbenchSrc = readSource('src/components/ux-lab/D2Workbench.tsx');
  assert.doesNotMatch(d2WorkbenchSrc, /sweepMediaUrls/);
  const uxLabPageSrc = readSource('src/components/ux-lab/UxLabPage.tsx');
  assert.match(uxLabPageSrc, /sweepMediaUrls\(\[\]\)/);

  // Personal note composer uses SafeMarkdown + inline image upload (drop + paste, no standalone dropzone)
  const noteSheetSrc = readSource('src/components/ux-lab/D1PersonalNoteSheet.tsx');
  assert.match(noteSheetSrc, /SafeMarkdown/);
  assert.match(noteSheetSrc, /onDrop/);
  assert.match(noteSheetSrc, /onPaste/);

  // Sheet swipe-down gesture physics aligned with src/lib/swipe.ts
  assert.equal(gesture.classifySheetDragLock(4, 14), 'vertical');
  assert.equal(gesture.classifySheetDragLock(16, 4), 'horizontal');
  assert.equal(gesture.classifySheetDragLock(3, 4), null);

  assert.equal(gesture.fieldSheetDragOffset(90), 90);
  const rubber = gesture.fieldSheetDragOffset(-120);
  assert.ok(rubber < 0 && rubber >= -14, 'upward drag must apply rubber-band cap');

  const dismissSlowFar = gesture.evaluateSheetDragRelease({ offset: 140, velocity: 0.1, height: 400 });
  assert.equal(dismissSlowFar.dismiss, true);
  assert.ok(dismissSlowFar.durationMs >= 145 && dismissSlowFar.durationMs <= 245);

  const dismissFastFlick = gesture.evaluateSheetDragRelease({ offset: 36, velocity: 0.9, height: 600 });
  assert.equal(dismissFastFlick.dismiss, true);

  const stayShort = gesture.evaluateSheetDragRelease({ offset: 28, velocity: 0.1, height: 600 });
  assert.equal(stayShort.dismiss, false);
  assert.ok(stayShort.durationMs >= 160 && stayShort.durationMs <= 260);

  // Exclusions: crop stage, range slider, horizontal scroller, scrolled body
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: true, isRangeInput: false, insideHorizontalScroller: false, insideScrollableTextarea: false, fromHandle: false, bodyScrollTop: 0,
  }), true);
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: false, isRangeInput: true, insideHorizontalScroller: false, insideScrollableTextarea: false, fromHandle: false, bodyScrollTop: 0,
  }), true);
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: false, isRangeInput: false, insideHorizontalScroller: true, insideScrollableTextarea: false, fromHandle: false, bodyScrollTop: 0,
  }), true);
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: false, isRangeInput: false, insideHorizontalScroller: false, insideScrollableTextarea: false, fromHandle: false, bodyScrollTop: 24,
  }), true);
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: false, isRangeInput: false, insideHorizontalScroller: false, insideScrollableTextarea: false, fromHandle: true, bodyScrollTop: 120,
  }), false, 'grab handle must allow dismiss even when body is scrolled');
  assert.equal(gesture.shouldIgnoreSheetGestureStart({
    insideExcludedSelector: false, isRangeInput: false, insideHorizontalScroller: false, insideScrollableTextarea: false, fromHandle: false, bodyScrollTop: 0,
  }), false);
});
