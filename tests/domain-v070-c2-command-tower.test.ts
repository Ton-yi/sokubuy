import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateCommandTowerSnapshot,
  COMMAND_TOWER_ALL_HALLS,
  formatTokyoClock,
  readAcknowledgedAlertIds,
  readCommandTowerViewMode,
  resolveBroadcastTargets,
  writeAcknowledgedAlertIds,
  writeCommandTowerViewMode,
} from '../src/lib/command-tower-model.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { FieldChatRoom } from '../src/lib/field-chat.ts';
import type { FieldDeferral } from '../src/lib/field-deferrals.ts';
import type { FieldLocationMark } from '../src/lib/field-marks.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import type { EventMember } from '../src/lib/member-operations.ts';

const HALL_E123 = '11111111-1111-4111-8111-111111111111';
const HALL_W12 = '22222222-2222-4222-8222-222222222222';
const MAP_E123 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MAP_W12 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ME = 'u1111111-1111-4111-8111-111111111111';
const USER_HANA = 'u2222222-2222-4222-8222-222222222222';
const USER_REN = 'u3333333-3333-4333-8333-333333333333';

function makeMap(id: string, hallId: string, hallName: string, day = '2026-12-30'): EventMapRow {
  return {
    id,
    name: hallName,
    event_day: day,
    hall: { id: hallId, name: hallName, venue: { id: 'v1', name: 'Tokyo Big Sight' } },
    template: { version: 1 },
  };
}

function makeTask(overrides: Partial<CloudDemandTask> & { taskId: string; eventBoothId: string; boothCode: string }): CloudDemandTask {
  return {
    requestId: `req-${overrides.taskId}`,
    eventMapId: MAP_E123,
    eventDay: '2026-12-30',
    venueName: 'Tokyo Big Sight',
    hallName: '東1-3',
    customerRef: 'c1',
    customerName: 'Alice',
    itemName: '新刊セット',
    quantityRequested: 2,
    unitLabel: '部',
    maxUnitPriceMinor: 1500,
    referenceUnitPriceMinor: 1000,
    priority: 'high',
    note: null,
    boothCustomerNote: null,
    boothName: '蒼月堂',
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

function makeState(taskId: string, overrides: Partial<FieldTaskState> = {}): FieldTaskState {
  return {
    taskId,
    version: '1',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    ...overrides,
  };
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

test('Command Tower view mode enforces manager guard and persists per user + event', () => {
  const storage = createMemoryStorage();
  assert.equal(readCommandTowerViewMode(USER_ME, 'evt-1', false, storage), 'overview');
  assert.equal(readCommandTowerViewMode(USER_ME, 'evt-1', true, storage), 'overview');

  writeCommandTowerViewMode(USER_ME, 'evt-1', 'tower', storage);
  assert.equal(readCommandTowerViewMode(USER_ME, 'evt-1', true, storage), 'tower');
  assert.equal(readCommandTowerViewMode(USER_ME, 'evt-1', false, storage), 'overview');
  assert.equal(readCommandTowerViewMode(USER_ME, 'evt-2', true, storage), 'overview');
});

test('Acknowledged alerts persist cleanly and cap to 200 entries', () => {
  const storage = createMemoryStorage();
  const ids = new Set(Array.from({ length: 240 }, (_, i) => `alert-${i}`));
  writeAcknowledgedAlertIds(USER_ME, 'evt-1', ids, storage);
  const read = readAcknowledgedAlertIds(USER_ME, 'evt-1', storage);
  assert.equal(read.size, 200);
  assert.equal(read.has('alert-239'), true);
  assert.equal(read.has('alert-0'), false);
});

test('Zero-task day produces clean zero KPIs without NaN and preserves hall cards', () => {
  const maps = [makeMap(MAP_E123, HALL_E123, '東1-3'), makeMap(MAP_W12, HALL_W12, '西1-2')];
  const members: EventMember[] = [
    { userId: USER_ME, displayName: '司', role: 'lead', status: 'active' },
  ];
  const snapshot = aggregateCommandTowerSnapshot({
    currentUserId: USER_ME,
    selectedDay: '2026-12-30',
    nowMs: Date.parse('2026-12-30T01:30:00Z'),
    tasks: [],
    taskStates: new Map(),
    maps,
    deferrals: [],
    locationMarks: [],
    members,
    chatRooms: [],
  });

  assert.equal(snapshot.kpis.totalBooths, 0);
  assert.equal(snapshot.kpis.completionPct, 0);
  assert.equal(Number.isNaN(snapshot.kpis.completionPct), false);
  assert.equal(snapshot.halls.length, 2);
  assert.equal(snapshot.daily.scopeMode, 'all_day');
  assert.equal(snapshot.daily.remainingBooths, 0);
  assert.equal(snapshot.daily.estimatedRemainingCashMinor, 0);
});

test('Mutually-exclusive TickBar partition, sightings, load, deferrals, shortages, and personal assignment fallback', () => {
  const nowMs = Date.parse('2026-12-30T01:38:00Z'); // 10:38 JST
  const maps = [makeMap(MAP_E123, HALL_E123, '東1-3'), makeMap(MAP_W12, HALL_W12, '西1-2')];
  const members: EventMember[] = [
    { userId: USER_ME, displayName: '司', role: 'lead', status: 'active' },
    { userId: USER_HANA, displayName: '花音', role: 'runner', status: 'active' },
    { userId: USER_REN, displayName: '蓮', role: 'runner', status: 'active' },
  ];

  const tasks: CloudDemandTask[] = [
    // Booth 1 (東A-12a): 2 items, both purchased by HANA -> done
    makeTask({ taskId: 't1', eventBoothId: 'b1', boothCode: '東A-12a', itemName: '新刊', quantityRequested: 2, referenceUnitPriceMinor: 1000 }),
    makeTask({ taskId: 't2', eventBoothId: 'b1', boothCode: '東A-12a', itemName: '既刊', quantityRequested: 1, referenceUnitPriceMinor: 500 }),
    // Booth 2 (東B-04b): pending, assigned to USER_ME -> pending, cash = 2*1200 = 2400
    makeTask({ taskId: 't3', eventBoothId: 'b2', boothCode: '東B-04b', itemName: '画集', quantityRequested: 2, referenceUnitPriceMinor: 1200, priority: 'must' }),
    // Booth 3 (東C-01a): active deferral -> deferred
    makeTask({ taskId: 't4', eventBoothId: 'b3', boothCode: '東C-01a', itemName: '色紙', quantityRequested: 1, referenceUnitPriceMinor: 3000 }),
    // Booth 4 (西あ-04b): partial purchase -> shortage
    makeTask({ taskId: 't5', eventBoothId: 'b4', boothCode: '西あ-04b', eventMapId: MAP_W12, hallName: '西1-2', itemName: 'アクスタ', quantityRequested: 3, referenceUnitPriceMinor: 800 }),
    // Day 2 task -> MUST be excluded from Day 1 snapshot
    makeTask({ taskId: 't6', eventBoothId: 'b5', boothCode: '東Z-99a', eventDay: '2026-12-31', itemName: 'Day2本' }),
  ];

  const taskStates = new Map<string, FieldTaskState>([
    ['t1', makeState('t1', {
      assigneeIds: [USER_HANA],
      executionStatus: 'done',
      resultStatus: 'purchased',
      purchase: { id: 'p1', quantity: 2, unitPriceMinor: 1000, amountMinor: 2000, note: '', resultStatus: 'purchased', recordedBy: USER_HANA, recordedAt: '2026-12-30T01:36:00Z' },
    })],
    ['t2', makeState('t2', {
      assigneeIds: [USER_HANA],
      executionStatus: 'done',
      resultStatus: 'purchased',
      purchase: { id: 'p2', quantity: 1, unitPriceMinor: 500, amountMinor: 500, note: '', resultStatus: 'purchased', recordedBy: USER_HANA, recordedAt: '2026-12-30T01:36:30Z' },
    })],
    ['t3', makeState('t3', { assigneeIds: [USER_ME] })],
    ['t4', makeState('t4', { assigneeIds: [USER_HANA] })],
    ['t5', makeState('t5', {
      assigneeIds: [USER_REN],
      executionStatus: 'done',
      resultStatus: 'partial',
      purchase: { id: 'p5', quantity: 1, unitPriceMinor: 800, amountMinor: 800, note: '', resultStatus: 'partial', recordedBy: USER_REN, recordedAt: '2026-12-30T01:35:00Z' },
    })],
  ]);

  const deferrals: FieldDeferral[] = [{
    deferralId: 'def-1',
    deferralKind: 'signing',
    taskId: 't4',
    boothId: 'b3',
    eventDay: '2026-12-30',
    dueAt: '2026-12-30T01:45:00Z', // 10:45 JST
    leadMinutes: 10,
    messageTemplate: '返摊取色纸',
    signingNote: '10:45 签名',
    audience: { kind: 'all' },
    recipientId: USER_HANA,
    recipientName: '花音',
    audienceLabel: '全员',
    notifyMe: true,
    boothCode: '東C-01a',
    itemName: '色紙',
    revision: '1',
    canEdit: true,
  }];

  const locationMarks: FieldLocationMark[] = [{
    id: 'm1',
    sequence: '1',
    eventDay: '2026-12-30',
    actorId: USER_REN,
    actorName: '蓮',
    mapId: MAP_W12,
    hallId: HALL_W12,
    hallName: '西1-2',
    boothId: 'b4',
    boothNumber: '西あ-04b',
    roomId: null,
    messageId: null,
    messageSequence: null,
    createdAt: '2026-12-30T01:37:30Z', // fresher than purchase p5!
  }];

  const chatRooms: FieldChatRoom[] = [
    { id: 'r-main', kind: 'main', scope: 'main', eventDay: null, venueId: null, hallId: null, label: '活动主频道', customName: null, defaultLabel: '活动主频道' },
    { id: 'r-day1', kind: 'day', scope: 'day', eventDay: '2026-12-30', venueId: null, hallId: null, label: 'Day 1 全馆', customName: null, defaultLabel: 'Day 1' },
    { id: 'r-e123', kind: 'custom', scope: 'hall_day', eventDay: '2026-12-30', venueId: null, hallId: HALL_E123, label: '東1-3 Day1', customName: null, defaultLabel: '東1-3' },
  ];

  const snapshot = aggregateCommandTowerSnapshot({
    currentUserId: USER_ME,
    selectedDay: '2026-12-30',
    nowMs,
    tasks,
    taskStates,
    maps,
    deferrals,
    locationMarks,
    members,
    chatRooms,
  });

  // 4 booths total on Day 1 (Day 2 excluded); mutually-exclusive TickBar invariant
  assert.equal(snapshot.kpis.totalBooths, 4);
  assert.equal(snapshot.kpis.doneBooths, 1);
  assert.equal(snapshot.kpis.deferredBooths, 1);
  assert.equal(snapshot.kpis.shortageBooths, 1);
  assert.equal(snapshot.kpis.pendingBooths, 1);
  assert.equal(
    snapshot.kpis.doneBooths + snapshot.kpis.deferredBooths + snapshot.kpis.shortageBooths + snapshot.kpis.pendingBooths,
    snapshot.kpis.totalBooths,
  );
  assert.equal(snapshot.kpis.activeRunnersOnFloor, 2);
  assert.equal(snapshot.kpis.nextDeferralDueClock, '10:45');
  assert.equal(snapshot.kpis.overdueDeferralCount, 0);

  // Hall breakdown
  const east = snapshot.halls.find(h => h.hallId === HALL_E123)!;
  const west = snapshot.halls.find(h => h.hallId === HALL_W12)!;
  assert.equal(east.totalBooths, 3);
  assert.equal(east.doneBooths, 1);
  assert.equal(east.deferredBooths, 1);
  assert.equal(east.pendingBooths, 1);
  assert.equal(east.runnersOnFloor, 1);
  assert.equal(west.totalBooths, 1);
  assert.equal(west.shortageBooths, 1);
  assert.equal(west.runnersOnFloor, 1);

  // Daily overview selects personal booths for USER_ME
  assert.equal(snapshot.daily.scopeMode, 'mine');
  assert.equal(snapshot.daily.remainingBooths, 1);
  assert.equal(snapshot.daily.estimatedRemainingCashMinor, 2400);

  // Runner freshness & load: REN's fresher mark (30s ago) ranks ahead of HANA's purchase (90s ago)
  assert.equal(snapshot.runners[0]!.userId, USER_REN);
  assert.equal(snapshot.runners[0]!.lastSeenAgoSec, 30);
  const hanaRow = snapshot.runners.find(r => r.userId === USER_HANA)!;
  assert.equal(hanaRow.assignedTotalBooths, 2);
  assert.equal(hanaRow.assignedDoneBooths, 1);
  assert.equal(hanaRow.boothCode, '東A-12a');

  // Broadcast target routing: ALL -> day room; 東1-3 -> dedicated hall_day room; 西1-2 -> day room with mentionHallIds
  const allTarget = snapshot.broadcastTargets.find(t => t.targetId === COMMAND_TOWER_ALL_HALLS)!;
  const eastTarget = snapshot.broadcastTargets.find(t => t.targetId === HALL_E123)!;
  const westTarget = snapshot.broadcastTargets.find(t => t.targetId === HALL_W12)!;
  assert.equal(allTarget.roomId, 'r-day1');
  assert.deepEqual(allTarget.mentionHallIds, []);
  assert.equal(eastTarget.roomId, 'r-e123');
  assert.deepEqual(eastTarget.mentionHallIds, []);
  assert.equal(westTarget.roomId, 'r-day1');
  assert.deepEqual(westTarget.mentionHallIds, [HALL_W12]);

  // Verify unassigned user cleanly falls back to all-day todo summary
  const unassignedSnap = aggregateCommandTowerSnapshot({
    currentUserId: 'u9999999-9999-4999-8999-999999999999',
    selectedDay: '2026-12-30',
    nowMs,
    tasks,
    taskStates,
    maps,
    deferrals,
    locationMarks,
    members,
    chatRooms,
  });
  assert.equal(unassignedSnap.daily.scopeMode, 'all_day');
  assert.equal(unassignedSnap.daily.remainingBooths, 2); // b2 (2400) + b3 (3000)
  assert.equal(unassignedSnap.daily.estimatedRemainingCashMinor, 5400);

  // Shared booth isolation: when USER_ME and USER_HANA both have tasks on the same booth,
  // USER_ME's personal cash and completion only reflect USER_ME's own tasks.
  const sharedTasks: CloudDemandTask[] = [
    makeTask({ taskId: 's1', eventBoothId: 'sb1', boothCode: '東A-01a', itemName: '我的本', quantityRequested: 1, referenceUnitPriceMinor: 1000 }),
    makeTask({ taskId: 's2', eventBoothId: 'sb1', boothCode: '東A-01a', itemName: '队友的本', quantityRequested: 2, referenceUnitPriceMinor: 5000 }),
  ];
  const sharedStates = new Map<string, FieldTaskState>([
    ['s1', makeState('s1', { assigneeIds: [USER_ME] })],
    ['s2', makeState('s2', { assigneeIds: [USER_HANA] })],
  ]);
  const sharedSnap = aggregateCommandTowerSnapshot({
    currentUserId: USER_ME,
    selectedDay: '2026-12-30',
    nowMs,
    tasks: sharedTasks,
    taskStates: sharedStates,
    maps,
    deferrals: [],
    locationMarks: [],
    members,
    chatRooms: [],
  });
  assert.equal(sharedSnap.daily.scopeMode, 'mine');
  assert.equal(sharedSnap.daily.estimatedRemainingCashMinor, 1000);
  assert.equal(sharedSnap.daily.booths[0]!.itemCount, 1);
});

test('formatTokyoClock formats JST HH:mm deterministically and resolveBroadcastTargets handles empty rooms', () => {
  assert.equal(formatTokyoClock(Date.parse('2026-12-30T01:45:00Z')), '10:45');
  assert.equal(formatTokyoClock(Number.NaN), '--:--');
  const targets = resolveBroadcastTargets([], [], null, 'All');
  assert.equal(targets.length, 1);
  assert.equal(targets[0]!.roomId, null);
});

test('Command Tower UI modules stay compact, use OKLCH tokens only, and SSR-render cleanly across zh-CN, ja, en', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createServer } = await import('vite');

  const dir = path.resolve(process.cwd(), 'src/components/command-tower');
  for (const name of ['EventCommandOverview.tsx', 'DailyOverviewPanel.tsx', 'WarRoomPanel.tsx']) {
    const lineCount = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).length;
    assert.ok(lineCount <= 400, `${name} should stay <= 400 lines (got ${lineCount})`);
  }
  const css = fs.readFileSync(path.join(dir, 'command-tower.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, 'command-tower.css must not hardcode hex colors');
  assert.doesNotMatch(css, /\b(?:rgb|rgba|hsl|hsla)\s*\(/i, 'command-tower.css must use OKLCH / --ui-* tokens only');

  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  try {
    const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
    const overviewMod = await server.ssrLoadModule('/src/components/command-tower/EventCommandOverview.tsx');
    const dailyMod = await server.ssrLoadModule('/src/components/command-tower/DailyOverviewPanel.tsx');
    const warMod = await server.ssrLoadModule('/src/components/command-tower/WarRoomPanel.tsx');
    const maps = [makeMap(MAP_E123, HALL_E123, '東1-3'), makeMap(MAP_W12, HALL_W12, '西1-2')];
    const snapshot = aggregateCommandTowerSnapshot({
      currentUserId: USER_ME,
      selectedDay: '2026-12-30',
      nowMs: Date.parse('2026-12-30T01:38:00Z'),
      tasks: [makeTask({ taskId: 't1', eventBoothId: 'b1', boothCode: '東A-12a' })],
      taskStates: new Map([['t1', makeState('t1', { assigneeIds: [USER_ME] })]]),
      maps,
      deferrals: [],
      locationMarks: [],
      members: [{ userId: USER_ME, displayName: '司', role: 'lead', status: 'active' }],
      chatRooms: [{ id: 'r1', kind: 'main', scope: 'main', eventDay: null, venueId: null, hallId: null, label: 'Main', customName: null, defaultLabel: 'Main' }],
    });

    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const overviewHtml = renderToStaticMarkup(createElement(overviewMod.default, {
        client: {} as never,
        userId: USER_ME,
        teamId: 'team-1',
        eventId: 'evt-1',
        eventName: 'C109',
        teamName: 'Matsu',
        eventStatusLabel: 'Live',
        canManageEvent: true,
        selectedDay: '2026-12-30',
        dayNumber: 1,
        numberedDays: [{ date: '2026-12-30', number: 1 }],
        openTime: '10:30',
        closeTime: '16:30',
        maps,
        onSelectDay: () => {},
        onOpenTasks: () => {},
        onOpenReconciliation: () => {},
        onOpenMaps: () => {},
        onOpenSchedule: () => {},
        onOpenPortal: () => {},
        onOpenField: () => {},
      }));
      assert.ok(overviewHtml.includes('C109') && overviewHtml.includes('ct-daily'), `overview SSR (${locale}) should render daily panel`);
      assert.ok(!overviewHtml.includes('ct-bar"><div class="ct-seg"'), `overview SSR (${locale}) must hide War Room switcher`);
      assert.doesNotMatch(overviewHtml, /总指挥战情室|総指揮コックピット|War room/i);

      const dailyHtml = renderToStaticMarkup(createElement(dailyMod.DailyOverviewPanel, {
        eventName: 'C109',
        teamName: 'Matsu',
        eventStatusLabel: 'Live',
        selectedDay: '2026-12-30',
        dayNumber: 1,
        numberedDays: [{ date: '2026-12-30', number: 1 }],
        openTime: '10:30',
        closeTime: '16:30',
        mapsCount: 2,
        snapshot,
        canManageEvent: true,
        onSelectDay: () => {},
        onOpenTasks: () => {},
        onOpenReconciliation: () => {},
        onOpenMaps: () => {},
        onOpenSchedule: () => {},
        onOpenPortal: () => {},
        onOpenField: () => {},
      }));
      assert.ok(dailyHtml.includes('C109') && dailyHtml.includes('東A-12a'), `daily SSR (${locale}) missing expected content`);
      assert.doesNotMatch(dailyHtml, /\bNaN\b|\bundefined\b/);

      const warHtml = renderToStaticMarkup(createElement(warMod.WarRoomPanel, {
        snapshot,
        acknowledgedIds: new Set<string>(),
        sentFeed: [],
        sendingBroadcast: false,
        broadcastError: '',
        onAcknowledge: () => {},
        onOpenField: () => {},
        onFilterTasksByRunner: () => {},
        onSendBroadcast: async () => true,
      }));
      assert.ok(warHtml.includes('東1-3') && warHtml.includes('司'), `war room SSR (${locale}) missing expected content`);
      assert.doesNotMatch(warHtml, /\bNaN\b|\bundefined\b/);
    }
    i18n.setLocale('zh-CN');
  } finally {
    await server.close();
  }
});
