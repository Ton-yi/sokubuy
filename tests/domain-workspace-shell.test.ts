import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { CustomerPortalLinkSummary } from '../src/lib/customer-portal.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { EventRow, TeamRow } from '../src/lib/workspace-selection.ts';
import {
  EVENT_WORKSPACE_SECTIONS,
  formalTeams,
  formatShellDayShortDate,
  formatTaskManagementHash,
  parseTaskManagementLocation,
  readSidebarCollapsed,
  resolveEventFieldEntry,
  resolveSharedEventDayState,
  resolveTargetEventSelection,
  resolveTargetTeamId,
  resolveWorkspaceScope,
  shouldShowEventTopbarDays,
  TASK_UNDATED_FILTER,
  WORKSPACE_SIDEBAR_STORAGE_KEY,
  writeSidebarCollapsed,
} from '../src/lib/workspace-shell.ts';

const TEAM_A = '00000000-0000-0000-0000-000000000001';
const TEAM_B = '00000000-0000-0000-0000-000000000002';
const TEAM_GUEST = '00000000-0000-0000-0000-000000000003';
const EVENT_1 = '10000000-0000-0000-0000-000000000001';
const EVENT_2 = '10000000-0000-0000-0000-000000000002';
const EVENT_GUEST = '10000000-0000-0000-0000-000000000003';

test('workspace sidebar storage key stays isolated from legacy stallrun keys', () => {
  assert.equal(WORKSPACE_SIDEBAR_STORAGE_KEY, 'sokubuy.workspace-sidebar.v1');
  assert.equal(WORKSPACE_SIDEBAR_STORAGE_KEY.startsWith('stallrun'), false);
});

test('parseTaskManagementLocation and formatTaskManagementHash support default tasks and sub-tabs', () => {
  assert.deepEqual(
    parseTaskManagementLocation(`#task-management/${TEAM_A.toUpperCase()}/${EVENT_1.toUpperCase()}`),
    { teamId: TEAM_A, eventId: EVENT_1 },
  );
  assert.deepEqual(
    parseTaskManagementLocation(`#task-management/${TEAM_A}/${EVENT_1}?tab=reconciliation`),
    { teamId: TEAM_A, eventId: EVENT_1, tab: 'reconciliation' },
  );
  assert.deepEqual(
    parseTaskManagementLocation(`#task-management/${TEAM_A}/${EVENT_1}?tab=log`),
    { teamId: TEAM_A, eventId: EVENT_1, tab: 'log' },
  );
  assert.deepEqual(
    parseTaskManagementLocation(`#task-management/${TEAM_A}/${EVENT_1}?tab=tasks`),
    { teamId: TEAM_A, eventId: EVENT_1 },
  );

  // Reject malformed or unexpected query params
  assert.equal(parseTaskManagementLocation(`#task-management/${TEAM_A}/${EVENT_1}?tab=invalid`), undefined);
  assert.equal(parseTaskManagementLocation(`#task-management/${TEAM_A}/${EVENT_1}?foo=bar`), undefined);
  assert.equal(parseTaskManagementLocation(`#task-management/${TEAM_A}`), undefined);

  assert.equal(
    formatTaskManagementHash({ teamId: TEAM_A, eventId: EVENT_1 }),
    `#task-management/${TEAM_A}/${EVENT_1}`,
  );
  assert.equal(
    formatTaskManagementHash({ teamId: TEAM_A, eventId: EVENT_1, tab: 'tasks' }),
    `#task-management/${TEAM_A}/${EVENT_1}`,
  );
  assert.equal(
    formatTaskManagementHash({ teamId: TEAM_A, eventId: EVENT_1, tab: 'reconciliation' }),
    `#task-management/${TEAM_A}/${EVENT_1}?tab=reconciliation`,
  );
});

test('resolveWorkspaceScope distinguishes personal, team, and event contexts', () => {
  assert.equal(
    resolveWorkspaceScope({
      hasTaskManagement: false,
      hasEvent: false,
      hasPreviewEvent: false,
      hasTeam: false,
      hasTeamMaps: false,
      managementOnly: false,
    }),
    'personal',
  );
  assert.equal(
    resolveWorkspaceScope({
      hasTaskManagement: false,
      hasEvent: false,
      hasPreviewEvent: false,
      hasTeam: true,
      hasTeamMaps: false,
      managementOnly: false,
    }),
    'team',
  );
  assert.equal(
    resolveWorkspaceScope({
      hasTaskManagement: false,
      hasEvent: false,
      hasPreviewEvent: false,
      hasTeam: false,
      hasTeamMaps: true,
      managementOnly: false,
    }),
    'team',
  );
  assert.equal(
    resolveWorkspaceScope({
      hasTaskManagement: true,
      hasEvent: false,
      hasPreviewEvent: false,
      hasTeam: false,
      hasTeamMaps: false,
      managementOnly: false,
    }),
    'event',
  );
  assert.equal(
    resolveWorkspaceScope({
      hasTaskManagement: false,
      hasEvent: true,
      hasPreviewEvent: false,
      hasTeam: true,
      hasTeamMaps: false,
      managementOnly: false,
    }),
    'event',
  );
});

test('formalTeams and resolveTargetTeamId exclude event_guest teams', () => {
  const teams: TeamRow[] = [
    { id: TEAM_GUEST, name: '仅参与活动团队', role: 'member', membershipKind: 'event_guest' },
    { id: TEAM_A, name: '松叶跑摊组', role: 'owner', membershipKind: 'member' },
    { id: TEAM_B, name: '秋叶原小队', role: 'admin', membershipKind: 'member' },
  ];

  assert.deepEqual(
    formalTeams(teams).map(team => team.id),
    [TEAM_A, TEAM_B],
  );
  assert.equal(resolveTargetTeamId([teams[0]]), null);
  assert.equal(resolveTargetTeamId(teams, TEAM_GUEST), TEAM_A);
  assert.equal(resolveTargetTeamId(teams, TEAM_B), TEAM_B);
  assert.equal(resolveTargetTeamId(teams, null, { teamId: TEAM_B, eventId: null }), TEAM_B);
});

test('resolveTargetEventSelection prioritizes active event, remembered selection, active team, then first', () => {
  const events: EventRow[] = [
    { id: EVENT_1, team_id: TEAM_A, name: 'C107', status: 'active', starts_at: null, role: 'owner' },
    { id: EVENT_2, team_id: TEAM_B, name: 'M3', status: 'prepared', starts_at: null, role: 'lead' },
    { id: EVENT_GUEST, team_id: TEAM_GUEST, name: 'ComicCity', status: 'active', starts_at: null, role: 'runner', isGuest: true },
  ];

  assert.deepEqual(resolveTargetEventSelection(events, TEAM_B, EVENT_2), { teamId: TEAM_B, eventId: EVENT_2 });
  assert.deepEqual(
    resolveTargetEventSelection(events, null, null, { teamId: TEAM_GUEST, eventId: EVENT_GUEST }),
    { teamId: TEAM_GUEST, eventId: EVENT_GUEST },
  );
  assert.deepEqual(resolveTargetEventSelection(events, TEAM_B, null, null), { teamId: TEAM_B, eventId: EVENT_2 });
  assert.deepEqual(resolveTargetEventSelection(events, null, null, null), { teamId: TEAM_A, eventId: EVENT_1 });
  assert.equal(resolveTargetEventSelection([], TEAM_A, EVENT_1), null);
});

test('resolveEventFieldEntry syncs with activeDay and preferredMapId', () => {
  const maps: EventMapRow[] = [
    {
      id: 'map-d1-a',
      name: '东1展厅',
      event_day: '2026-11-22',
      hall: { id: 'h1', name: '东1展厅', venue: { id: 'v1', name: 'Big Sight' } },
      template: { version: 12 },
    },
    {
      id: 'map-d1-b',
      name: '西2展厅',
      event_day: '2026-11-22',
      hall: { id: 'h2', name: '西2展厅', venue: { id: 'v1', name: 'Big Sight' } },
      template: { version: 8 },
    },
    {
      id: 'map-d2-a',
      name: '南1展厅',
      event_day: '2026-11-23',
      hall: { id: 'h3', name: '南1展厅', venue: { id: 'v1', name: 'Big Sight' } },
      template: { version: 5 },
    },
  ];

  const day1Preferred = resolveEventFieldEntry(maps, '2026-11-22', 'map-d1-b');
  assert.equal(day1Preferred.map?.id, 'map-d1-b');
  assert.equal(day1Preferred.dayMapCount, 2);
  assert.equal(day1Preferred.totalMapCount, 3);

  // Preferred map from Day 1 must not leak when switched to Day 2
  const day2 = resolveEventFieldEntry(maps, '2026-11-23', 'map-d1-b');
  assert.equal(day2.map?.id, 'map-d2-a');
  assert.equal(day2.dayMapCount, 1);

  // Day without applied map returns null so CTA directs user to apply a map
  const day3 = resolveEventFieldEntry(maps, '2026-11-24', 'map-d1-b');
  assert.equal(day3.map, null);
  assert.equal(day3.dayMapCount, 0);
  assert.equal(day3.totalMapCount, 3);

  // Unfiltered (`undefined`, e.g. task management "all days") falls back cleanly
  const allDays = resolveEventFieldEntry(maps, undefined, 'map-d2-a');
  assert.equal(allDays.map?.id, 'map-d2-a');
  assert.equal(allDays.dayMapCount, 3);
});

test('formatShellDayShortDate formats ISO dates compactly and tolerates non-ISO labels', () => {
  assert.equal(formatShellDayShortDate('2026-11-22'), '11/22');
  assert.equal(formatShellDayShortDate('2026-08-09'), '08/09');
  assert.equal(formatShellDayShortDate('日期待定'), '日期待定');
});

test('resolveSharedEventDayState preserves undated sentinel alongside all and dated selections', () => {
  const numberedDays = [
    { date: '2026-11-22', number: 1 },
    { date: '2026-11-23', number: 2 },
  ];

  // Selecting "未指定日期" in task management must stay "undated" instead of resetting to ""
  const undatedTask = resolveSharedEventDayState({
    storedChoice: TASK_UNDATED_FILTER,
    numberedDays,
    taskManagement: true,
    hasCalendarSummary: false,
  });
  assert.equal(undatedTask.taskDayFilter, TASK_UNDATED_FILTER);
  assert.equal(undatedTask.preferredCalendarDay, undefined);
  assert.equal(undatedTask.fieldDay, null);

  // Explicit calendar date syncs across task management and field entry
  const day2Task = resolveSharedEventDayState({
    storedChoice: '2026-11-23',
    numberedDays,
    taskManagement: true,
    hasCalendarSummary: false,
  });
  assert.equal(day2Task.taskDayFilter, '2026-11-23');
  assert.equal(day2Task.preferredCalendarDay, '2026-11-23');
  assert.equal(day2Task.fieldDay, '2026-11-23');

  // "all" clears task filter and leaves fieldDay unfiltered
  const allTask = resolveSharedEventDayState({
    storedChoice: 'all',
    numberedDays,
    taskManagement: true,
    hasCalendarSummary: false,
  });
  assert.equal(allTask.taskDayFilter, '');
  assert.equal(allTask.preferredCalendarDay, undefined);
  assert.equal(allTask.fieldDay, undefined);

  // Stale date not in numberedDays falls back cleanly to "" in task management
  const staleTask = resolveSharedEventDayState({
    storedChoice: '2026-11-29',
    numberedDays,
    taskManagement: true,
    hasCalendarSummary: false,
  });
  assert.equal(staleTask.taskDayFilter, '');
});

test('sidebar collapsed storage helpers round-trip and survive storage failures', () => {
  const memory = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
  };

  assert.equal(readSidebarCollapsed(mockStorage), false);
  writeSidebarCollapsed(true, mockStorage);
  assert.equal(readSidebarCollapsed(mockStorage), true);
  writeSidebarCollapsed(false, mockStorage);
  assert.equal(readSidebarCollapsed(mockStorage), false);

  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.equal(readSidebarCollapsed(throwingStorage), false);
  assert.doesNotThrow(() => writeSidebarCollapsed(true, throwingStorage));
});

test('event workspace sections include portal after reconciliation and hide topbar day switcher on portal view', () => {
  assert.deepEqual(EVENT_WORKSPACE_SECTIONS, [
    'overview',
    'maps',
    'tasks',
    'reconciliation',
    'portal',
    'import',
    'members',
    'schedule',
  ]);

  assert.equal(
    shouldShowEventTopbarDays({
      managementOnly: false,
      hasSelectedEvent: true,
      activeScope: 'event',
      taskManagement: false,
      eventSection: 'portal',
    }),
    false,
  );
  assert.equal(
    shouldShowEventTopbarDays({
      managementOnly: false,
      hasSelectedEvent: true,
      activeScope: 'event',
      taskManagement: false,
      eventSection: 'maps',
    }),
    true,
  );
  assert.equal(
    shouldShowEventTopbarDays({
      managementOnly: false,
      hasSelectedEvent: true,
      activeScope: 'event',
      taskManagement: true,
      eventSection: 'portal',
    }),
    true,
  );
  assert.equal(
    shouldShowEventTopbarDays({
      managementOnly: true,
      hasSelectedEvent: true,
      activeScope: 'event',
      taskManagement: false,
      eventSection: 'maps',
    }),
    false,
  );
});

test('Stage 8E-2 CustomerPortalLinksPage classifies 4 row variants, excludes field temporary additions, and enforces Crisp token hygiene', async () => {
  assert.equal(
    existsSync(new URL('../src/components/CustomerPortalLinksDialog.tsx', import.meta.url)),
    false,
    'obsolete CustomerPortalLinksDialog.tsx must be removed',
  );

  const pageCss = readFileSync(new URL('../src/components/customer-portal-links.css', import.meta.url), 'utf8');
  const pageTsx = readFileSync(new URL('../src/components/CustomerPortalLinksPage.tsx', import.meta.url), 'utf8');
  const taskPageTsx = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
  const envPageTsx = readFileSync(new URL('../src/components/EnvironmentPage.tsx', import.meta.url), 'utf8');

  const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  assert.doesNotMatch(pageCss, colorLiteralPattern, 'customer-portal-links.css must use only --ui-* tokens');
  assert.doesNotMatch(pageTsx, colorLiteralPattern, 'CustomerPortalLinksPage.tsx must contain zero color literals');
  assert.doesNotMatch(pageTsx, /请输入链接末\s*4\s*位|仅显示这一次/, '4-char typing puzzle and one-time lockout must be removed');
  assert.doesNotMatch(taskPageTsx, /CustomerPortalLinksDialog/, 'TaskManagementPage must not mount old modal dialog');
  assert.match(taskPageTsx, /guardSwitch\('客户分享',\s*false,\s*onOpenPortalLinks\)/);
  assert.match(envPageTsx, /id:\s*'event-portal'[\s\S]*?label:\s*'客户分享'/);

  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const portalMod = (await server.ssrLoadModule(
      '/src/components/CustomerPortalLinksPage.tsx',
    )) as typeof import('../src/components/CustomerPortalLinksPage.tsx');

    const tokenA = 'a'.repeat(60) + '1234';
    const tokenC = 'c'.repeat(60) + '9abc';
    const makeLink = (
      id: string,
      customerId: string,
      customerName: string,
      hint: string,
      extra: Partial<CustomerPortalLinkSummary> & { token?: string | null } = {},
    ): CustomerPortalLinkSummary =>
      ({
        linkId: id,
        customerId,
        customerName,
        accessMode: 'editable',
        status: 'active',
        tokenHint: hint,
        expiresAt: null,
        revokedAt: null,
        createdAt: '2026-11-27T10:00:00Z',
        updatedAt: '2026-11-27T10:00:00Z',
        lastAccessedAt: null,
        lastEditedAt: null,
        revision: 1,
        ...extra,
      }) as CustomerPortalLinkSummary;

    const linkWithBackendToken = makeLink('l-1', 'c-1', '山田さん', '1234', { token: tokenA });
    const linkLegacy = makeLink('l-2', 'c-2', '佐藤さん', '5678', { token: null });
    const linkIssuedInSession = makeLink('l-3', 'c-3', '铃木さん', '9abc');
    const linkOrphanTemp = makeLink('l-temp', 'c-temp', '现场追加A', 'beef');
    const linkRevoked = makeLink('l-rev', 'c-4', '高桥さん', 'dead', {
      status: 'revoked',
      revokedAt: '2026-11-27T11:00:00Z',
    });

    const rows = portalMod.buildPortalListRows(
      {
        customers: [
          {
            customerId: 'c-1',
            customerName: '山田さん',
            sourceSystem: 'stallrun.task-entry',
            taskCount: 3,
            recordedCount: 1,
            activeLink: linkWithBackendToken,
          },
          {
            customerId: 'c-2',
            customerName: '佐藤さん',
            sourceSystem: 'stallrun.demand-import',
            taskCount: 2,
            recordedCount: 0,
            activeLink: linkLegacy,
          },
          {
            customerId: 'c-3',
            customerName: '铃木さん',
            sourceSystem: 'stallrun.task-entry',
            taskCount: 1,
            recordedCount: 1,
            activeLink: linkIssuedInSession,
          },
          {
            customerId: 'c-4',
            customerName: '高桥さん',
            sourceSystem: 'stallrun.task-entry',
            taskCount: 0,
            recordedCount: 0,
            activeLink: null,
          },
          {
            customerId: 'c-temp',
            customerName: '现场追加A',
            sourceSystem: 'stallrun.field.temporary',
            taskCount: 1,
            recordedCount: 1,
            activeLink: linkOrphanTemp,
          },
        ],
        links: [linkWithBackendToken, linkLegacy, linkIssuedInSession, linkOrphanTemp, linkRevoked],
      },
      { 'l-3': tokenC },
      { origin: 'https://s.bbeday.cc', pathname: '/' },
    );

    assert.deepEqual(
      rows.map(row => [row.key, row.variant]),
      [
        ['customer:c-1', 'hasToken'],
        ['customer:c-2', 'legacy'],
        ['customer:c-3', 'hasToken'],
        ['customer:c-4', 'none'],
        ['orphan:l-temp', 'orphan'],
      ],
    );
    const shortA = Buffer.from(tokenA, 'hex').toString('base64url');
    const shortC = Buffer.from(tokenC, 'hex').toString('base64url');
    if (rows[0]?.variant === 'hasToken') {
      assert.equal(rows[0].fullUrl, `https://s.bbeday.cc/#p/${shortA}`);
    }
    if (rows[2]?.variant === 'hasToken') {
      assert.equal(rows[2].fullUrl, `https://s.bbeday.cc/#p/${shortC}`);
    }

    // Exact 64-hex token search vs 4-char suffix collision check
    const collidingToken = 'b'.repeat(60) + '1234';
    const collidingRow = portalMod.buildPortalListRows(
      {
        customers: [
          {
            customerId: 'c-collide',
            customerName: '伊藤さん',
            sourceSystem: 'stallrun.task-entry',
            taskCount: 1,
            recordedCount: 0,
            activeLink: makeLink('l-collide', 'c-collide', '伊藤さん', '1234', { token: collidingToken }),
          },
        ],
        links: [makeLink('l-collide', 'c-collide', '伊藤さん', '1234', { token: collidingToken })],
      },
      {},
      { origin: 'https://s.bbeday.cc', pathname: '/' },
    )[0]!;
    const legacySameHintRow = portalMod.buildPortalListRows({
      customers: [
        {
          customerId: 'c-leg-hint',
          customerName: '渡边さん',
          sourceSystem: 'stallrun.task-entry',
          taskCount: 1,
          recordedCount: 0,
          activeLink: makeLink('l-leg-hint', 'c-leg-hint', '渡边さん', '1234', { token: null }),
        },
      ],
      links: [makeLink('l-leg-hint', 'c-leg-hint', '渡边さん', '1234', { token: null })],
    })[0]!;

    for (const query of [shortA, `#p/${shortA}`, `https://skby.app/ja#p/${shortA}?lang=ja`]) {
      assert.equal(portalMod.matchesPortalRow(rows[0]!, query), true);
      assert.equal(portalMod.matchesPortalRow(collidingRow, query), false);
      assert.equal(portalMod.matchesPortalRow(legacySameHintRow, query), false);
    }
    for (const query of [`#p/${shortA.toLowerCase()}`, `#p/${shortA}1234`, `#P/${shortA}1234`, `#p/${shortA}?x=1234`]) {
      assert.equal(portalMod.matchesPortalRow(rows[0]!, query), false);
      assert.equal(portalMod.matchesPortalRow(legacySameHintRow, query), false);
    }

    // Full 64-hex token or full #portal= URL matches ONLY exact token owner, never same-suffix siblings or legacy rows
    assert.equal(portalMod.matchesPortalRow(rows[0]!, tokenA), true);
    assert.equal(portalMod.matchesPortalRow(rows[0]!, `https://s.bbeday.cc/#portal=${tokenA.toUpperCase()}`), true);
    assert.equal(portalMod.matchesPortalRow(collidingRow, tokenA), false);
    assert.equal(portalMod.matchesPortalRow(collidingRow, `https://s.bbeday.cc/#portal=${tokenA}`), false);
    assert.equal(portalMod.matchesPortalRow(legacySameHintRow, tokenA), false);

    // 4-char suffix or customer name still matches as expected
    assert.equal(portalMod.matchesPortalRow(rows[0]!, '1234'), true);
    assert.equal(portalMod.matchesPortalRow(collidingRow, '#portal=····1234'), true);
    assert.equal(portalMod.matchesPortalRow(legacySameHintRow, '#p/····1234'), true);
    assert.equal(portalMod.matchesPortalRow(legacySameHintRow, '1234'), true);
    assert.equal(portalMod.matchesPortalRow(rows[0]!, '山田'), true);
    assert.equal(portalMod.matchesPortalRow(rows[0]!, '不存在的客户'), false);

    const ssrMarkup = renderToStaticMarkup(
      createElement(portalMod.default, {
        scope: {
          client: {} as never,
          teamId: TEAM_A,
          eventId: EVENT_1,
          userId: '20000000-0000-0000-0000-000000000001',
        },
        eventName: 'C107 冬季场',
        eventStatus: 'active',
        onOpenTasks() {},
        onOpenReconciliation() {},
      }),
    );
    assert.match(ssrMarkup, /data-ui-scene="crisp"/);
    assert.match(ssrMarkup, /C107 冬季场/);
    assert.match(ssrMarkup, /<h1>客户分享<\/h1>/);
    assert.match(ssrMarkup, /aria-label="客户分享页更多操作"/);
    assert.match(ssrMarkup, /新增分享链接/);
    assert.match(ssrMarkup, /链接管理/);
    assert.match(ssrMarkup, /访问与变更记录/);
  } finally {
    await server.close();
  }
});

test('WorkspaceShell renders circular user avatar image when avatarUrl is provided and falls back to initial when absent', async () => {
  const shellCss = readFileSync(new URL('../src/components/workspace-shell.css', import.meta.url), 'utf8');
  const shellTsx = readFileSync(new URL('../src/components/WorkspaceShell.tsx', import.meta.url), 'utf8');
  const envTsx = readFileSync(new URL('../src/components/EnvironmentPage.tsx', import.meta.url), 'utf8');
  const profileTsx = readFileSync(new URL('../src/components/PersonalProfile.tsx', import.meta.url), 'utf8');

  assert.match(shellCss, /\.ws-avatar\s*\{[\s\S]*?overflow:\s*hidden/);
  assert.match(shellCss, /\.ws-avatar-img\s*\{[\s\S]*?object-fit:\s*cover/);
  assert.match(shellTsx, /onError=\{\(\)\s*=>\s*setFailedAvatarUrl\(userAvatarUrl\)\}/);
  assert.match(envTsx, /loadAccountAvatar/);
  assert.match(envTsx, /URL\.revokeObjectURL/);
  assert.match(envTsx, /avatarUrl:\s*userAvatarUrl/);
  assert.match(envTsx, /onAvatarUpdated=/);
  assert.match(profileTsx, /onAvatarUpdated\?:/);

  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const shellMod = (await server.ssrLoadModule(
      '/src/components/WorkspaceShell.tsx',
    )) as typeof import('../src/components/WorkspaceShell.tsx');

    const baseProps = {
      onBrandClick() {},
      navSectionLabel: '个人区',
      navItems: [],
      breadcrumbs: [{ label: 'ソクバイ' }],
      children: createElement('div', null, 'body'),
    };

    const withAvatarHtml = renderToStaticMarkup(
      createElement(shellMod.default, {
        ...baseProps,
        user: {
          name: 'Alice',
          subtitle: '个人账号',
          initial: 'A',
          avatarUrl: 'blob:https://s.bbeday.cc/avatar-123',
        },
      }),
    );
    assert.match(
      withAvatarHtml,
      /<span class="ws-avatar" aria-hidden="true"><img class="ws-avatar-img" src="blob:https:\/\/s\.bbeday\.cc\/avatar-123" alt="" referrerPolicy="no-referrer"\/><\/span>/,
    );

    const withoutAvatarHtml = renderToStaticMarkup(
      createElement(shellMod.default, {
        ...baseProps,
        user: {
          name: 'Alice',
          subtitle: '个人账号',
          initial: 'A',
          avatarUrl: null,
        },
      }),
    );
    assert.match(withoutAvatarHtml, /<span class="ws-avatar" aria-hidden="true">A<\/span>/);
    assert.doesNotMatch(withoutAvatarHtml, /ws-avatar-img/);

    const blankAvatarHtml = renderToStaticMarkup(
      createElement(shellMod.default, {
        ...baseProps,
        user: {
          name: 'Bob',
          subtitle: '个人账号',
          initial: 'B',
          avatarUrl: '   ',
        },
      }),
    );
    assert.match(blankAvatarHtml, /<span class="ws-avatar" aria-hidden="true">B<\/span>/);
    assert.doesNotMatch(blankAvatarHtml, /ws-avatar-img/);
  } finally {
    await server.close();
  }
});
