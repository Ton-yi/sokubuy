import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createServer } from 'vite';
import {
  getActivityLocationRemovalGuard,
  LAST_ACTIVITY_HALL_MESSAGE,
  LAST_ACTIVITY_VENUE_MESSAGE,
} from '../src/lib/activity-map-venues.ts';
import {
  SIDEBAR_CONTEXT_LIMIT,
  selectSidebarSwitcherEvents,
  selectSidebarSwitcherTeams,
} from '../src/lib/workspace-shell.ts';
import type { EventRow, TeamRow } from '../src/lib/workspace-selection.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

const TEAM_ID = '00000000-0000-4000-8000-000000000001';

function eventRow(index: number, overrides: Partial<EventRow> = {}): EventRow {
  const day = String(index).padStart(2, '0');
  return {
    id: `event-${day}`,
    team_id: TEAM_ID,
    name: `活动 ${day}`,
    status: 'prepared',
    starts_at: `2026-01-${day}T10:00:00+09:00`,
    role: 'runner',
    ...overrides,
  };
}

function teamRow(index: number): TeamRow {
  return { id: `team-${String(index).padStart(2, '0')}`, name: `团队 ${index}`, role: 'member', membershipKind: 'member' };
}

const range = (count: number, start = 1) => Array.from({ length: count }, (_, offset) => start + offset);

test('sidebar switcher limit defaults to 10', () => {
  assert.equal(SIDEBAR_CONTEXT_LIMIT, 10);
});

test('selectSidebarSwitcherEvents hides archived activities, sorts latest first and caps to 10', () => {
  const events = [
    ...range(12).map(index => eventRow(index)),
    eventRow(20, { id: 'archived-status', status: 'archived' }),
    eventRow(21, { id: 'archived-stored', status: 'closed', storedStatus: 'archived' }),
  ];
  const result = selectSidebarSwitcherEvents(events);
  assert.equal(result.items.length, 10);
  assert.deepEqual(result.items.map(event => event.id), range(10).map(offset => `event-${String(13 - offset).padStart(2, '0')}`));
  assert.ok(result.items.every(event => event.status !== 'archived' && event.storedStatus !== 'archived'));
  assert.equal(result.archivedCount, 2);
  assert.equal(result.hiddenCount, 2);
  assert.equal(result.hasMore, true);
});

test('selectSidebarSwitcherEvents reports hasMore when only archived activities are hidden', () => {
  const result = selectSidebarSwitcherEvents([...range(5).map(index => eventRow(index)), eventRow(9, { status: 'archived' })]);
  assert.equal(result.items.length, 5);
  assert.equal(result.hiddenCount, 0);
  assert.equal(result.archivedCount, 1);
  assert.equal(result.hasMore, true);

  const stored = selectSidebarSwitcherEvents([eventRow(1), eventRow(2, { storedStatus: 'archived' })]);
  assert.deepEqual(stored.items.map(event => event.id), ['event-01']);
  assert.equal(stored.hasMore, true);
});

test('selectSidebarSwitcherEvents keeps everything and hasMore false at 10 or fewer active activities', () => {
  for (const count of [0, 1, 10]) {
    const result = selectSidebarSwitcherEvents(range(count).map(index => eventRow(index)));
    assert.equal(result.items.length, count);
    assert.equal(result.hiddenCount, 0);
    assert.equal(result.archivedCount, 0);
    assert.equal(result.hasMore, false);
  }
});

test('selectSidebarSwitcherEvents prefers effectiveStartsAt, keeps undated activities last in original order', () => {
  const events = [
    eventRow(1, { id: 'undated-a', starts_at: null }),
    eventRow(2, { id: 'effective-late', starts_at: '2026-01-01T00:00:00Z', effectiveStartsAt: '2026-03-01T00:00:00Z' }),
    eventRow(3, { id: 'undated-b', starts_at: null }),
    eventRow(4, { id: 'plain-mid', starts_at: '2026-02-01T00:00:00Z' }),
  ];
  assert.deepEqual(selectSidebarSwitcherEvents(events).items.map(event => event.id),
    ['effective-late', 'plain-mid', 'undated-a', 'undated-b']);
});

test('selectSidebarSwitcherEvents keeps the open activity listed even when it falls beyond the cap', () => {
  const events = range(15).map(index => eventRow(index));
  const result = selectSidebarSwitcherEvents(events, { selectedEventId: 'event-01' });
  assert.equal(result.items.length, 10);
  assert.equal(result.items.at(-1)?.id, 'event-01');
  assert.equal(result.hiddenCount, 5);
  assert.equal(result.hasMore, true);
  assert.equal(selectSidebarSwitcherEvents(events, { limit: 3 }).items.length, 3);
});

test('selectSidebarSwitcherTeams caps to 10 and reports hasMore', () => {
  const many = selectSidebarSwitcherTeams(range(12).map(teamRow));
  assert.equal(many.items.length, 10);
  assert.deepEqual(many.items.map(team => team.id), range(10).map(index => teamRow(index).id));
  assert.equal(many.hiddenCount, 2);
  assert.equal(many.hasMore, true);

  const exact = selectSidebarSwitcherTeams(range(10).map(teamRow));
  assert.equal(exact.items.length, 10);
  assert.equal(exact.hiddenCount, 0);
  assert.equal(exact.hasMore, false);

  const pinned = selectSidebarSwitcherTeams(range(12).map(teamRow), { selectedTeamId: 'team-12' });
  assert.equal(pinned.items.length, 10);
  assert.equal(pinned.items.at(-1)?.id, 'team-12');
});

test('getActivityLocationRemovalGuard blocks the last venue or hall and allows removal at 2 or more', () => {
  for (const venueCount of [0, 1]) {
    assert.deepEqual(getActivityLocationRemovalGuard('venue', { venueCount, hallCount: 4 }),
      { allowed: false, reason: LAST_ACTIVITY_VENUE_MESSAGE });
  }
  for (const hallCount of [0, 1]) {
    assert.deepEqual(getActivityLocationRemovalGuard('hall', { venueCount: 4, hallCount }),
      { allowed: false, reason: LAST_ACTIVITY_HALL_MESSAGE });
  }
  assert.deepEqual(getActivityLocationRemovalGuard('venue', { venueCount: 2, hallCount: 1 }), { allowed: true });
  assert.deepEqual(getActivityLocationRemovalGuard('hall', { venueCount: 1, hallCount: 2 }), { allowed: true });
  assert.equal(LAST_ACTIVITY_VENUE_MESSAGE, '活动至少需保留 1 个关联会场，请先追加其他会场后再移除。');
  assert.equal(LAST_ACTIVITY_HALL_MESSAGE, '活动至少需保留 1 个关联展厅，请先追加其他展厅后再移除。');
});

test('CSS and component invariants for the v0.5.0 workspace fixes stay in place', () => {
  const directoryCss = read('../src/components/workspace-directory.css');
  assert.match(directoryCss, /\.workspace-directory-grid \{[^}]*minmax\(min\(100%, 282px\), 1fr\)/);
  assert.doesNotMatch(directoryCss, /minmax\(min\(100%, 260px\), 1fr\)/);
  assert.match(directoryCss, /\.workspace-directory-card-actions \{[^}]*flex-wrap: nowrap;[^}]*\}/);

  const shellCss = read('../src/components/workspace-shell.css');
  const drawerStart = shellCss.indexOf('@media (max-width: 1060px)');
  assert.ok(drawerStart >= 0, 'slide-over drawer breakpoint exists');
  const drawerCss = shellCss.slice(drawerStart);
  assert.match(drawerCss, /\.ws-sidebar \{[^}]*scrollbar-width: none;/);
  assert.match(drawerCss, /\.ws-sidebar::-webkit-scrollbar \{\s*display: none;\s*\}/);

  const activityCss = read('../src/components/activity-management.css');
  assert.match(activityCss, /\.activity-modal-tabs-scroll \{[^}]*overflow-y: hidden;/);

  const pinSheet = read('../src/components/PortalIdentityPinSheet.tsx');
  assert.match(pinSheet, /<DialogContent\b[^>]*\bscrollable\b/);
  assert.match(pinSheet, /<DialogScrollBody\b/);
  assert.match(pinSheet, /<DialogStickyFooter\b/);

  const lifecycle = read('../src/lib/activity-lifecycle.ts');
  assert.doesNotMatch(lifecycle, /from '\.\/customer-portal\.ts'/);
  assert.match(lifecycle, /from '\.\/customer-portal\/field-policy\.ts'/);

  const portalCss = read('../src/components/customer-portal-links.css');
  assert.match(portalCss, /max-height: calc\(100dvh - env\(safe-area-inset-top\) - env\(safe-area-inset-bottom\) - 24px\)/);
  assert.doesNotMatch(portalCss, /env\(safe-area-inset-bottom\) - 12px\)/);
  assert.match(portalCss, /@container event-settings \(max-width: 26rem\)/);
  assert.doesNotMatch(portalCss, /@container event-settings \(max-width: 19rem\)/);

  const mapManagement = read('../src/components/MapManagement.tsx');
  assert.match(mapManagement, /getActivityLocationRemovalGuard\('venue'/);
  assert.match(mapManagement, /getActivityLocationRemovalGuard\('hall'/);

  const shellTsx = read('../src/components/WorkspaceShell.tsx');
  assert.match(shellTsx, /footerAction\?: WorkspaceShellContextFooterAction/);
  assert.match(shellTsx, /<MenuSeparator \/>\s*<MenuItem[\s\S]*?closeMobileNav\(\);\s*context\.footerAction\?\.onSelect\(\);/);
});

test('buildContextGroups caps sidebar lists and adds the 查看全部目录 footer only when items were left out', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const chrome = (await server.ssrLoadModule(
      '/src/components/environment/workspace-shell-chrome.ts',
    )) as typeof import('../src/components/environment/workspace-shell-chrome.ts');
    const team: TeamRow = { id: TEAM_ID, name: '测试团队', role: 'owner', membershipKind: 'member' };
    const targets: string[] = [];
    const base = {
      teams: [team],
      userFormalTeams: [team],
      selectedTeam: undefined,
      selectedEvent: undefined,
      selectedEvents: [] as EventRow[],
      onOpenWorkspace: () => {},
      onViewAllDirectory: (target: 'personal' | 'team') => { targets.push(target); },
    };

    const few = chrome.buildContextGroups({ ...base, activeScope: 'personal', events: range(3).map(index => eventRow(index)) });
    assert.equal(few.footerAction, undefined);
    assert.equal(few.groups.find(group => group.label === '已加入的活动')?.options.length, 3);

    const many = range(14).map(index => eventRow(index));
    const personal = chrome.buildContextGroups({ ...base, activeScope: 'personal', events: many });
    assert.equal(personal.groups.find(group => group.label === '已加入的活动')?.options.length, 10);
    assert.equal(personal.footerAction?.label, '查看全部目录');
    personal.footerAction?.onSelect();

    const selected = many[0];
    const eventScope = chrome.buildContextGroups({ ...base, activeScope: 'event', events: many, selectedEvent: selected });
    const eventOptions = eventScope.groups[0].options;
    assert.equal(eventOptions.length, 10);
    assert.ok(eventOptions.some(option => option.id === `event:${selected.id}` && option.selected));
    eventScope.footerAction?.onSelect();

    const archivedOnly = chrome.buildContextGroups({
      ...base, activeScope: 'event', events: [eventRow(1), eventRow(2, { status: 'archived' })],
    });
    assert.deepEqual(archivedOnly.groups[0].options.map(option => option.id), ['event:event-01']);
    assert.equal(archivedOnly.footerAction?.label, '查看全部目录');

    const teamScope = chrome.buildContextGroups({ ...base, activeScope: 'team', events: many, selectedTeam: team, selectedEvents: many });
    assert.equal(teamScope.groups.find(group => group.label === '当前团队活动')?.options.length, 10);
    teamScope.footerAction?.onSelect();

    const manyTeams = range(12).map(teamRow);
    const teamOverflow = chrome.buildContextGroups({
      ...base, activeScope: 'team', events: [], userFormalTeams: manyTeams, selectedTeam: manyTeams[11], selectedEvents: [],
    });
    const teamOptions = teamOverflow.groups.find(group => group.label === '我的团队')?.options ?? [];
    assert.equal(teamOptions.length, 10);
    assert.ok(teamOptions.some(option => option.id === `team:${manyTeams[11].id}` && option.selected));
    teamOverflow.footerAction?.onSelect();

    assert.deepEqual(targets, ['personal', 'personal', 'team', 'personal']);

    const withoutCallback = chrome.buildContextGroups({ ...base, onViewAllDirectory: undefined, activeScope: 'personal', events: many });
    assert.equal(withoutCallback.footerAction, undefined);
  } finally {
    await server.close();
  }
});
