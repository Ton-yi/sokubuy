import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { PersonalActivityFolder, TeamActivityFolder } from '../src/lib/activity-folder-domain.ts';
import type { PersonalEventNote } from '../src/lib/personal-event-notes.ts';
import type { EventRow, TeamRow } from '../src/lib/workspace-selection.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';
const FLD_TEAM_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const FLD_PERSONAL_ROOT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const FLD_PERSONAL_CHILD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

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

function makeEventId(n: number): string {
  return `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
}

function makeJoinedEvents(count: number): EventRow[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const month = String(((idx % 12) + 1)).padStart(2, '0');
    const year = idx < 6 ? 2026 : 2025;
    return {
      id: makeEventId(n),
      team_id: n % 2 === 0 ? TEAM_B : TEAM_A,
      name: `展会 ${n}`,
      status: n % 3 === 0 ? 'active' : n % 3 === 1 ? 'prepared' : 'archived',
      starts_at: `${year}-${month}-15T01:00:00Z`,
      days: [`${year}-${month}-15`],
      venueNames: [n % 2 === 0 ? '东京国际展示场' : '幕张展览馆'],
      hallCount: 2,
      taskCount: n * 3,
      role: 'runner',
      joinedAt: `2026-01-${String(n).padStart(2, '0')}T10:00:00Z`,
      officialUrl: n === 1 ? 'https://comiket.co.jp/' : null,
    };
  });
}

/** Ensures no `<button>` wraps another `<button>` or `<a>` anywhere in rendered HTML. */
function assertNoNestedInteractiveButtons(html: string, label: string): void {
  const tokenRe = /<\/?(?:button|a)\b[^>]*>/gi;
  let buttonDepth = 0;
  for (const match of html.matchAll(tokenRe)) {
    const raw = match[0];
    const lower = raw.toLowerCase();
    if (lower.startsWith('<button')) {
      assert.equal(buttonDepth, 0, `${label}: nested <button> detected near ${raw}`);
      buttonDepth += 1;
    } else if (lower.startsWith('</button')) {
      buttonDepth = Math.max(0, buttonDepth - 1);
    } else if (lower.startsWith('<a')) {
      assert.equal(buttonDepth, 0, `${label}: <a> nested inside <button> detected near ${raw}`);
    }
  }
  assert.equal(buttonDepth, 0, `${label}: unbalanced <button> tags`);
}

// ============================================================================
// 1. Personal Home: Latest 10 by joinedAt + jump to personal all-events page
// ============================================================================

test('1. Personal Home selects strictly latest 10 joined events by joinedAt and exposes jump to all events', async () => {
  const prod = await server.ssrLoadModule('/src/lib/production-directory.ts');
  const events = makeJoinedEvents(14);
  const sliced = prod.selectPersonalHomeRecentEvents(events);

  assert.equal(prod.PERSONAL_HOME_RECENT_LIMIT, 10);
  assert.equal(sliced.totalCount, 14);
  assert.equal(sliced.visible.length, 10);
  assert.equal(sliced.hasMore, true);
  assert.equal(sliced.hiddenCount, 4);
  // Latest joinedAt (day 14 down to day 5) comes first
  assert.deepEqual(
    sliced.visible.map((ev: EventRow) => ev.id),
    [14, 13, 12, 11, 10, 9, 8, 7, 6, 5].map(makeEventId),
  );

  // Events without joinedAt sink cleanly behind dated joinedAt rows
  const mixed = [
    { ...events[0], id: makeEventId(99), joinedAt: null, starts_at: '2027-01-01T00:00:00Z' },
    { ...events[1], id: makeEventId(98), joinedAt: '2026-01-02T00:00:00Z' },
  ];
  assert.deepEqual(
    prod.selectPersonalHomeRecentEvents(mixed).visible.map((ev: EventRow) => ev.id),
    [makeEventId(98), makeEventId(99)],
  );

  // SSR render PersonalHomeRecentEvents verifies 10 cards + view-all CTA
  const homeMod = await server.ssrLoadModule('/src/components/directory/PersonalHomeRecentEvents.tsx');
  const teams: TeamRow[] = [
    { id: TEAM_A, name: '松叶跑摊组', role: 'owner', membershipKind: 'member' },
    { id: TEAM_B, name: '秋叶原支援班', role: 'member', membershipKind: 'member' },
  ];
  const html = renderToStaticMarkup(
    createElement(homeMod.PersonalHomeRecentEvents, {
      teams,
      events,
      viewMode: 'grid',
      onViewModeChange() {},
      onEvent() {},
      onViewAllEvents() {},
    }),
  );
  assert.match(html, /10 \/ 14/);
  assert.match(html, /查看全部 14 场/);
  assert.match(html, /另有 4 场更早加入的活动/);
  assert.match(html, /展会 14/);
  assert.doesNotMatch(html, />展会 4</);
  assertNoNestedInteractiveButtons(html, 'PersonalHomeRecentEvents');

  // Personal sidebar navigation exposes `events` ("全部活动与文件夹")
  const chromeMod = await server.ssrLoadModule('/src/components/environment/workspace-shell-chrome.ts');
  const nav = chromeMod.buildScopeNavigation({
    managementOnly: false,
    activeScope: 'personal',
    selectedTeam: undefined,
    selectedEvents: [],
    events,
    teamMapsTeamId: undefined,
    teamSection: 'events',
    personalSection: 'events',
    appearanceTheme: 'pine',
    canSwitchSection: true,
    onProfile() {},
    onOpenWorkspace() {},
    openTeamSection() {},
    setPersonalSection() {},
    onDemo() {},
    onNavigateOverview() {},
  });
  const eventsNav = nav.items.find((item: { id: string }) => item.id === 'personal-events');
  assert.ok(eventsNav, 'personal sidebar must include personal-events tab');
  assert.equal(eventsNav.label, '全部活动与文件夹');
  assert.equal(eventsNav.active, true);
  assert.equal(eventsNav.badge, '14场');
});

// ============================================================================
// 2. Dual-namespace folder tree filtering, year/month timeline, status filter
// ============================================================================

test('2. Dual-namespace folder tree filtering, year/month timeline projection, and status/query filtering work accurately', async () => {
  const prod = await server.ssrLoadModule('/src/lib/production-directory.ts');
  const items = [
    { id: makeEventId(1), name: 'Comiket 108', status: 'active', startsAt: '2026-08-15T01:00:00Z', days: ['2026-08-15', '2026-08-16'], venueNames: ['Tokyo Big Sight'], teamName: '松叶组' },
    { id: makeEventId(2), name: 'M3 秋 2026', status: 'prepared', startsAt: '2026-10-25T01:00:00Z', days: ['2026-10-25'], venueNames: ['TRC'], teamName: '音系班' },
    { id: makeEventId(3), name: 'Comiket 106', status: 'archived', startsAt: '2025-08-16T01:00:00Z', days: ['2025-08-16'], venueNames: ['Tokyo Big Sight'], teamName: '松叶组' },
    { id: makeEventId(4), name: '未定日程筹备', status: 'draft', startsAt: null, days: [], venueNames: [], teamName: '松叶组' },
  ];
  const personalFolders: PersonalActivityFolder[] = [
    {
      id: FLD_PERSONAL_ROOT, scope: 'personal', parentId: null, name: '大型综合',
      colorTone: 'pine', icon: { kind: 'latin', badgeText: 'CMK' }, sortOrder: 0, revision: 1,
      eventIds: [makeEventId(1)], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: FLD_PERSONAL_CHILD, scope: 'personal', parentId: FLD_PERSONAL_ROOT, name: '历史归档',
      colorTone: 'slate', icon: { kind: 'folder' }, sortOrder: 1, revision: 1,
      eventIds: [makeEventId(3)], createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
    },
  ];

  // Selecting parent folder includes descendant events
  const inRootSubtree = prod.filterDirectoryEvents(items, personalFolders, {
    ...prod.EMPTY_DIRECTORY_FILTER,
    folderId: FLD_PERSONAL_ROOT,
  });
  assert.deepEqual(inRootSubtree.map((i: { id: string }) => i.id), [makeEventId(1), makeEventId(3)]);

  // Unfiled returns events not assigned to any folder in this namespace
  const unfiled = prod.filterDirectoryEvents(items, personalFolders, {
    ...prod.EMPTY_DIRECTORY_FILTER,
    folderId: '__unfiled__',
  });
  assert.deepEqual(unfiled.map((i: { id: string }) => i.id), [makeEventId(2), makeEventId(4)]);

  // Years & progressive months
  assert.deepEqual(prod.collectDirectoryYears(items), [2026, 2025]);
  assert.deepEqual(prod.collectDirectoryMonthsForYear(items, 2026), [8, 10]);
  assert.deepEqual(prod.collectDirectoryMonthsForYear(items, null), []);
  assert.deepEqual(prod.reconcileDirectoryDateFilter(items, { year: 2025, month: 10 }), { year: 2025, month: null });
  assert.deepEqual(prod.reconcileDirectoryDateFilter(items, { year: null, month: 8 }), { year: null, month: null });

  // Combined year + multi-status + keyword filter
  const combo = prod.filterDirectoryEvents(items, personalFolders, {
    year: 2026,
    month: null,
    statuses: ['active', 'prepared'],
    query: 'trc',
    folderId: null,
  });
  assert.deepEqual(combo.map((i: { id: string }) => i.id), [makeEventId(2)]);

  // Timeline projection orders YYYY-MM desc and keeps undated at tail
  const timeline = prod.buildDirectoryTimelineProjection(items, true);
  assert.equal(timeline.mode, 'timeline');
  assert.deepEqual(
    timeline.groups.map((g: { key: string }) => g.key),
    ['2026-10', '2026-08', '2025-08', 'undated'],
  );
  const flat = prod.buildDirectoryTimelineProjection(items, false);
  assert.equal(flat.mode, 'flat');
  assert.equal(flat.groups.length, 0);
  assert.equal(flat.events.length, 4);
});

// ============================================================================
// 3. Permission isolation: member hides team folder writes & batch delete; event_guest cannot read team folders
// ============================================================================

test('3. Permission isolation enforces read-only folders and hides batch delete for regular team members and blocks event_guest', async () => {
  const prod = await server.ssrLoadModule('/src/lib/production-directory.ts');
  const schemeMod = await server.ssrLoadModule('/src/components/directory/DirectorySchemeC.tsx');
  const batchMod = await server.ssrLoadModule('/src/components/directory/DirectoryBatchToolbar.tsx');

  const ownerPerms = prod.resolveDirectoryPermissions({
    scope: 'team', teamRole: 'owner', membershipKind: 'member', teamFolderCanManage: true, manageableEventCount: 2,
  });
  assert.deepEqual(ownerPerms, {
    canReadFolders: true, canWriteFolders: true, canBatchFolders: true, canBatchLifecycle: true, canBatch: true, canManageEvents: true,
  });

  const memberPerms = prod.resolveDirectoryPermissions({
    scope: 'team', teamRole: 'member', membershipKind: 'member', teamFolderCanManage: false, manageableEventCount: 0,
  });
  assert.deepEqual(memberPerms, {
    canReadFolders: true, canWriteFolders: false, canBatchFolders: false, canBatchLifecycle: false, canBatch: false, canManageEvents: false,
  });

  const guestPerms = prod.resolveDirectoryPermissions({
    scope: 'team', teamRole: 'member', membershipKind: 'event_guest', teamFolderCanManage: false, manageableEventCount: 0,
  });
  assert.equal(guestPerms.canReadFolders, false);
  assert.equal(guestPerms.canWriteFolders, false);
  assert.equal(guestPerms.canBatch, false);

  const personalPerms = prod.resolveDirectoryPermissions({ scope: 'personal' });
  assert.equal(personalPerms.canReadFolders, true);
  assert.equal(personalPerms.canWriteFolders, true);
  assert.equal(personalPerms.canBatchFolders, true);
  assert.equal(personalPerms.canBatchLifecycle, false);

  const teamFolders: TeamActivityFolder[] = [
    {
      id: FLD_TEAM_1, scope: 'team', teamId: TEAM_A, parentId: null, name: 'コミケ系列',
      colorTone: 'pine', icon: { kind: 'latin', badgeText: 'CMK' }, sortOrder: 0, revision: 1,
      eventIds: [makeEventId(1)], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    },
  ];
  const teamItems = [
    {
      id: makeEventId(1), teamId: TEAM_A, name: 'C108 正式活动', status: 'active',
      startsAt: '2026-08-15T01:00:00Z', days: ['2026-08-15'], venueNames: ['Tokyo Big Sight'],
      hallCount: 2, taskCount: 18, statusLabel: '已加入', statusTone: 'ok',
      openActionLabel: '进入活动', manageable: false, joinable: false, canMemo: true,
    },
  ];

  // Regular member SSR: sees folder filter tree, but ZERO write buttons (新建/编辑/删除文件夹) and ZERO 管理设置/删除活动
  const memberHtml = renderToStaticMarkup(
    createElement(schemeMod.DirectorySchemeC, {
      scope: 'team',
      items: teamItems,
      folders: teamFolders,
      viewMode: 'grid',
      timelineMode: false,
      onTimelineChange() {},
      canReadFolders: memberPerms.canReadFolders,
      canWriteFolders: memberPerms.canWriteFolders,
      onOpenEvent() {},
    }),
  );
  assert.match(memberHtml, /コミケ系列/, 'regular member still sees team folder for read-only filtering');
  assert.doesNotMatch(memberHtml, /新建文件夹/, 'regular member must not see create-folder button');
  assert.doesNotMatch(memberHtml, /编辑文件夹/, 'regular member must not see edit-folder button');
  assert.doesNotMatch(memberHtml, /删除文件夹/, 'regular member must not see delete-folder button');
  assert.doesNotMatch(memberHtml, /归入文件夹/, 'regular member must not see folder assignment menu');
  assert.doesNotMatch(memberHtml, /管理设置/, 'regular member must not see manage-settings button');

  // Batch toolbar for personal scope never renders 批量删除 / 批量归档
  const personalBatchHtml = renderToStaticMarkup(
    createElement(batchMod.DirectoryBatchToolbar, {
      allSelected: false,
      selectableCount: 2,
      selectedCount: 1,
      canBatchFolders: true,
      canBatchLifecycle: false,
      hasFiledSelection: true,
      manageableSelectedCount: 0,
      folders: [],
      tree: [],
      onToggleSelectAll() {},
      onBatchAssign() {},
      onBatchCreateFolder() {},
      onBatchUnassign() {},
      onExit() {},
    }),
  );
  assert.match(personalBatchHtml, /归入文件夹/);
  assert.match(personalBatchHtml, /移出文件夹/);
  assert.doesNotMatch(personalBatchHtml, /批量删除/);
  assert.doesNotMatch(personalBatchHtml, /批量归档/);

  // Event guest hides team folder rail completely
  const guestHtml = renderToStaticMarkup(
    createElement(schemeMod.DirectorySchemeC, {
      scope: 'team',
      items: teamItems,
      folders: [],
      viewMode: 'grid',
      timelineMode: false,
      onTimelineChange() {},
      canReadFolders: false,
      canWriteFolders: false,
      onOpenEvent() {},
    }),
  );
  assert.doesNotMatch(guestHtml, /文件夹导航/);
});

// ============================================================================
// 4. Legacy ?view=split / ?view=cards / ?view=list URL & storage compatibility
// ============================================================================

test('4. Legacy ?view=split, ?view=cards, and ?view=list map cleanly to grid / list and retire split', async () => {
  const prefs = await server.ssrLoadModule('/src/lib/directory-view-prefs.ts');

  assert.deepEqual(prefs.DIRECTORY_VIEWS, ['grid', 'list']);
  assert.equal(prefs.DEFAULT_DIRECTORY_VIEW, 'grid');
  assert.equal(prefs.isDirectoryView('grid'), true);
  assert.equal(prefs.isDirectoryView('list'), true);
  assert.equal(prefs.isDirectoryView('split'), false);
  assert.equal(prefs.isDirectoryView('cards'), false);

  assert.equal(prefs.readDirectoryViewFromSearch('?view=split'), 'grid');
  assert.equal(prefs.readDirectoryViewFromSearch('?view=cards'), 'grid');
  assert.equal(prefs.readDirectoryViewFromSearch('?view=grid'), 'grid');
  assert.equal(prefs.readDirectoryViewFromSearch('?view=list'), 'list');
  assert.equal(prefs.readDirectoryViewFromSearch('?view=unknown'), null);

  const legacyStore = {
    getItem: (key: string) => (key === prefs.DIRECTORY_VIEW_STORAGE_KEY ? 'split' : null),
    setItem() {},
  };
  assert.equal(prefs.readStoredDirectoryView(legacyStore), 'grid');
  assert.equal(prefs.resolveInitialDirectoryView({ search: '?view=cards', storage: legacyStore }), 'grid');
  assert.equal(prefs.resolveInitialDirectoryView({ search: '?view=list', storage: legacyStore }), 'list');
  assert.deepEqual(prefs.availableDirectoryViews({ narrow: false }), ['grid', 'list']);
  assert.deepEqual(prefs.availableDirectoryViews({ narrow: true }), ['grid', 'list']);
  assert.equal(prefs.effectiveDirectoryView('split', { narrow: false }), 'grid');
  assert.equal(prefs.effectiveDirectoryView('cards', { narrow: true }), 'grid');
  assert.equal(prefs.effectiveDirectoryView('list', { narrow: true }), 'list');
});

// ============================================================================
// 5. Memo direct_link + no nested <button> + <= 400 lines guard + lazy loading + zero ux-lab coupling
// ============================================================================

test('5. Memo smart direct-link renders anchor + edit button without nested <button> in both 16:9 and 9:16 views', async () => {
  const cardMod = await server.ssrLoadModule('/src/components/directory/DirectoryEventCard.tsx');
  const directNote: PersonalEventNote = {
    teamId: TEAM_A,
    eventId: makeEventId(1),
    markdown: 'https://webcatalog.circle.ms/Circle/42',
    images: [],
    revision: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const item = {
    id: makeEventId(1),
    teamId: TEAM_A,
    name: 'Comiket 108 冬季场',
    status: 'active',
    startsAt: '2026-12-30T01:00:00Z',
    days: ['2026-12-30', '2026-12-31'],
    venueNames: ['Tokyo Big Sight'],
    hallCount: 3,
    taskCount: 25,
    joinedAt: '2026-11-01T09:00:00Z',
    teamName: '松叶跑摊组',
    teamTone: 'pine' as const,
    teamInitial: '松',
    officialUrl: 'https://comiket.co.jp/',
    openActionLabel: '进入活动',
    manageable: true,
    joinable: false,
    canMemo: true,
  };

  for (const viewMode of ['grid', 'list'] as const) {
    const html = renderToStaticMarkup(
      createElement(cardMod.DirectoryEventCard, {
        scope: 'personal',
        item,
        viewMode,
        folders: [],
        tree: [],
        canWriteFolders: true,
        note: directNote,
        onOpen() {},
        onOpenNote() {},
        onAssignFolder() {},
        onUnassignFolder() {},
        onRequestFolder() {},
      }),
    );
    assert.match(html, /href="https:\/\/webcatalog\.circle\.ms\/Circle\/42"/, `${viewMode}: direct_link memo anchor`);
    assert.match(html, /data-note-kind="direct_link"/, `${viewMode}: direct_link marker`);
    assert.match(html, /编辑链接备注/, `${viewMode}: edit button alongside direct_link memo`);
    assert.match(html, /href="https:\/\/comiket\.co\.jp\/"/, `${viewMode}: officialUrl anchor`);
    assert.match(html, /rel="noopener noreferrer"/, `${viewMode}: external anchors have noopener noreferrer`);
    assert.match(html, viewMode === 'list' ? /data-ratio="portrait"/ : /data-ratio="wide"/, `${viewMode}: dual-aspect banner ratio`);
    assertNoNestedInteractiveButtons(html, `DirectoryEventCard(${viewMode})`);
  }
});

test('5b. All new Stage 4 production directory files stay <= 400 lines, use lazy heavy dialogs, and keep zero ux-lab coupling', () => {
  const newDirectoryFiles = [
    'src/components/directory/directory-types.ts',
    'src/components/directory/FolderIcon.tsx',
    'src/components/directory/FolderDialog.tsx',
    'src/components/directory/DirectoryFolderTree.tsx',
    'src/components/directory/DirectoryControls.tsx',
    'src/components/directory/DirectoryEventCard.tsx',
    'src/components/directory/DirectorySchemeC.tsx',
    'src/components/directory/DirectoryBatchToolbar.tsx',
    'src/components/directory/PersonalHomeRecentEvents.tsx',
    'src/components/directory/PersonalEventsDirectory.tsx',
    'src/components/directory/usePersonalNotesState.ts',
    'src/components/directory/useTeamFoldersState.ts',
    'src/components/directory/directory-production.css',
  ];

  for (const rel of newDirectoryFiles) {
    assert.equal(existsSync(new URL(rel, root)), true, `Expected ${rel} to exist`);
    const lines = countLines(rel);
    assert.ok(lines <= 400, `${rel} has ${lines} lines (limit <= 400)`);
    assert.doesNotMatch(readSource(rel), /ux-lab/, `${rel} must not reference ux-lab`);
  }

  // OKLCH / --ui-* token hygiene in new CSS
  const css = readSource('src/components/directory/directory-production.css');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, 'directory-production.css must only use --ui-* or oklch()');

  // WorkspaceDirectory slimmed, no legacy split view, lazy heavy dialogs
  const wsDir = readSource('src/components/WorkspaceDirectory.tsx');
  assert.doesNotMatch(wsDir, /function renderSplit|\bActivityManagementPane\b/, 'WorkspaceDirectory must retire legacy split view');
  assert.match(wsDir, /lazy\(/, 'WorkspaceDirectory must lazily load heavy dialogs / note sheet');
  assert.doesNotMatch(wsDir, /ux-lab/, 'WorkspaceDirectory must remain isolated from ux-lab');

  const personalDir = readSource('src/components/directory/PersonalEventsDirectory.tsx');
  assert.match(personalDir, /lazy\(\s*\(\)\s*=>\s*import\(['"]\.\/PersonalEventNoteSheet\.tsx['"]\)\s*\)/, 'PersonalEventsDirectory must lazy-load PersonalEventNoteSheet');
  assert.match(personalDir, /lazy\(\s*\(\)\s*=>\s*import\(['"]\.\/FolderDialog\.tsx['"]\)\s*\)/, 'PersonalEventsDirectory must lazy-load FolderDialog');
});
