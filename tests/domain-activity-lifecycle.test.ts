import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearLegacyWorkspaceAttempt,
  clearTeamAttempt,
  legacyWorkspaceAttemptKey,
  readLegacyWorkspaceAttempt,
  readTeamAttempt,
  sameTeamCreateInput,
  saveTeamAttempt,
  teamAttemptKey,
  type TeamCreateAttempt,
} from '../src/lib/team-attempt.ts';
import {
  ACTIVITY_STATUS_LABELS,
  classifyBatchDeletion,
  computeEffectiveEventStatus,
  computeScheduleBounds,
  defaultActivityInitialPortalDefaults,
  formatRecordCountsSummary,
  hasCustomInitialPortalDefaults,
  isManualProtectedStatus,
  parseActivityRecordCounts,
} from '../src/lib/activity-lifecycle.ts';
import { parseTeamActivityDirectory } from '../src/lib/workspace-directory.ts';
import { readEventAttempt, saveEventAttempt, type EventAttempt } from '../src/lib/event-attempt.ts';

const project = 'abcdefghijklmnopqrst';
const otherProject = 'tsrqponmlkjihgfedcba';
const user = '10000000-0000-4000-8000-000000000001';
const otherUser = '10000000-0000-4000-8000-000000000002';
const teamId = '30000000-0000-4000-8000-000000000001';
const eventId = '20000000-0000-4000-8000-000000000001';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('standalone team creation attempt isolates by project and user and validates input', () => {
  const storage = memoryStorage();
  const attempt: TeamCreateAttempt = {
    id: '20000000-0000-4000-8000-000000000010',
    userId: user,
    input: { teamName: ' 同一跑摊组 ', displayName: ' 同一 ' },
  };
  saveTeamAttempt(storage, project, attempt);
  const restored = readTeamAttempt(storage, project, user);
  assert.deepEqual(restored, {
    id: attempt.id,
    userId: user,
    input: { teamName: '同一跑摊组', displayName: '同一' },
  });
  assert.equal(readTeamAttempt(storage, otherProject, user), null);
  assert.equal(readTeamAttempt(storage, project, otherUser), null);
  assert.equal(sameTeamCreateInput({ teamName: 'A', displayName: 'B' }, { teamName: 'A', displayName: 'B' }), true);
  assert.equal(sameTeamCreateInput({ teamName: 'A', displayName: 'B' }, { teamName: 'C', displayName: 'B' }), false);

  clearTeamAttempt(storage, project, { ...attempt, id: '20000000-0000-4000-8000-000000000099' });
  assert.ok(readTeamAttempt(storage, project, user));
  clearTeamAttempt(storage, project, attempt);
  assert.equal(readTeamAttempt(storage, project, user), null);

  assert.throws(() => saveTeamAttempt(storage, project, { ...attempt, input: { teamName: '   ', displayName: '同一' } }));
  assert.throws(() => saveTeamAttempt(storage, project, { ...attempt, input: { teamName: 'A\nB', displayName: '同一' } }));
  storage.setItem(teamAttemptKey(project, user), '{broken');
  assert.throws(() => readTeamAttempt(storage, project, user));
});

test('activity lifecycle auto-transitions draft/prepared -> active -> closed and protects settling/archived', () => {
  const startsAt = '2026-12-20T01:00:00.000Z'; // 10:00 JST
  const endsAt = '2026-12-20T07:00:00.000Z';   // 16:00 JST
  const beforeStart = Date.parse('2026-12-20T00:59:59.000Z');
  const atStart = Date.parse('2026-12-20T01:00:00.000Z');
  const during = Date.parse('2026-12-20T04:00:00.000Z');
  const atEnd = Date.parse('2026-12-20T07:00:00.000Z');

  assert.equal(computeEffectiveEventStatus('draft', startsAt, endsAt, beforeStart), 'draft');
  assert.equal(computeEffectiveEventStatus('prepared', startsAt, endsAt, beforeStart), 'prepared');
  assert.equal(computeEffectiveEventStatus('draft', startsAt, endsAt, atStart), 'active');
  assert.equal(computeEffectiveEventStatus('prepared', startsAt, endsAt, during), 'active');
  assert.equal(computeEffectiveEventStatus('active', startsAt, endsAt, atEnd), 'closed');
  assert.equal(computeEffectiveEventStatus('draft', startsAt, endsAt, atEnd), 'closed');
  assert.equal(computeEffectiveEventStatus('prepared', startsAt, endsAt, atEnd), 'closed');

  // Manual settling and archived must NEVER be overwritten at any timestamp
  for (const ts of [beforeStart, atStart, during, atEnd]) {
    assert.equal(computeEffectiveEventStatus('settling', startsAt, endsAt, ts), 'settling');
    assert.equal(computeEffectiveEventStatus('archived', startsAt, endsAt, ts), 'archived');
  }
  assert.equal(isManualProtectedStatus('settling'), true);
  assert.equal(isManualProtectedStatus('archived'), true);
  assert.equal(isManualProtectedStatus('closed'), false);
  assert.equal(ACTIVITY_STATUS_LABELS.active, '活动进行中');
  assert.equal(ACTIVITY_STATUS_LABELS.closed, '活动已结束');
});

test('computeScheduleBounds handles single-day, multi-day, overnight hours, and undated schedules in JST', () => {
  const timed = computeScheduleBounds(['2026-12-20', '2026-12-21'], [
    { openTime: '10:00', closeTime: '16:00' },
    { openTime: '22:00', closeTime: '02:00' },
  ]);
  assert.equal(timed.startsAt, '2026-12-20T01:00:00.000Z');
  assert.equal(timed.endsAt, '2026-12-21T17:00:00.000Z'); // 2026-12-22 02:00 JST

  const allDay = computeScheduleBounds(['2026-12-20'], [null]);
  assert.equal(allDay.startsAt, '2026-12-19T15:00:00.000Z'); // 00:00 JST
  assert.equal(allDay.endsAt, '2026-12-20T14:59:59.000Z');   // 23:59:59 JST

  const empty = computeScheduleBounds([], []);
  assert.deepEqual(empty, { startsAt: null, endsAt: null });
});

test('classifyBatchDeletion separates empty activities from record-bearing and unknown-count activities', () => {
  const items = [
    { id: 'empty', recordCounts: { tasks: 0, purchases: 0, settlements: 0, hasRecords: false } },
    { id: 'has-tasks', recordCounts: { tasks: 2, purchases: 0, settlements: 0, hasRecords: true } },
    { id: 'has-receipt', recordCounts: { tasks: 0, purchases: 1, settlements: 0, hasRecords: true } },
    { id: 'has-settlement', recordCounts: { tasks: 0, purchases: 0, settlements: 1, hasRecords: true } },
    { id: 'unknown' },
  ];
  const split = classifyBatchDeletion(items);
  assert.deepEqual(split.empty.map(item => item.id), ['empty']);
  assert.deepEqual(split.protected.map(item => item.id), ['has-tasks', 'has-receipt', 'has-settlement', 'unknown']);
  assert.equal(formatRecordCountsSummary(undefined), '尚未获取账目统计（按受保护活动处理）');
  assert.equal(formatRecordCountsSummary(items[0].recordCounts), '空活动（无任务与账目）');
  assert.match(formatRecordCountsSummary({ tasks: 3, purchases: 2, settlements: 1, hasRecords: true }), /3 项任务.*2 笔购买收据.*1 条对账\/结算记录/);
  assert.throws(() => parseActivityRecordCounts({ tasks: -1, purchases: 0, settlements: 0, hasRecords: false }));
});

test('parseTeamActivityDirectory parses extended lifecycle & recordCounts fields while staying backward-compatible', () => {
  const payload = {
    teamId,
    teamName: '测试组',
    teamRole: 'owner',
    canManage: true,
    events: [{
      id: eventId,
      name: '冬季活动',
      status: 'closed',
      storedStatus: 'active',
      startsAt: null,
      effectiveStartsAt: '2026-12-20T01:00:00.000Z',
      effectiveEndsAt: '2026-12-20T07:00:00.000Z',
      priorityMode: 'five_tier',
      days: ['2026-12-20'],
      daySchedules: [{ date: '2026-12-20', openTime: '10:00', closeTime: '16:00', revision: '1' }],
      locations: [],
      canEnter: false,
      canJoin: false,
      canManage: false,
      canManageLifecycle: true,
      membershipMode: 'selected',
      recordCounts: { tasks: 4, purchases: 1, settlements: 0, hasRecords: true },
    }],
  };
  const parsed = parseTeamActivityDirectory(payload, teamId);
  assert.equal(parsed.events[0].status, 'closed');
  assert.equal(parsed.events[0].storedStatus, 'active');
  assert.equal(parsed.events[0].priorityMode, 'five_tier');
  assert.equal(parsed.events[0].canManageLifecycle, true);
  assert.equal(parsed.events[0].recordCounts?.hasRecords, true);
  assert.equal(parsed.events[0].recordCounts?.tasks, 4);
  assert.equal(parsed.events[0].daySchedules?.[0].openTime, '10:00');
});

test('event creation attempt preserves initialStatus and custom portalDefaults across retries', () => {
  const storage = memoryStorage();
  const defaults = defaultActivityInitialPortalDefaults();
  assert.equal(hasCustomInitialPortalDefaults(defaults), false);
  const custom = { ...defaults, defaultAccessMode: 'editable' as const, allowRealtimeImport: false };
  assert.equal(hasCustomInitialPortalDefaults(custom), true);

  const attempt: EventAttempt = {
    id: '20000000-0000-4000-8000-000000000020',
    userId: user,
    input: {
      teamId,
      eventName: '冬季即卖会',
      initialStatus: 'prepared',
      priorityMode: 'five_tier',
      portalDefaults: custom,
      portalDefaultsOpId: '20000000-0000-4000-8000-000000000021',
      eventDays: ['2026-12-20'],
      eventHours: [{ openTime: '10:00', closeTime: '16:00' }],
      memberIds: [],
    },
  };
  saveEventAttempt(storage, project, attempt);
  const restored = readEventAttempt(storage, project, user);
  assert.equal(restored?.input.initialStatus, 'prepared');
  assert.equal(restored?.input.priorityMode, 'five_tier');
  assert.equal(restored?.input.portalDefaults?.defaultAccessMode, 'editable');
  assert.equal(restored?.input.portalDefaults?.allowRealtimeImport, false);
});

test('recovery-only legacy workspace attempt reader decodes and clears pre-v0.5.0 attempts', () => {
  const storage = memoryStorage();
  const key = legacyWorkspaceAttemptKey(project, user);
  assert.equal(key, `stallrun-workspace-attempt.v1:${project}:${user}`);
  storage.setItem(key, JSON.stringify({
    schemaVersion: 1,
    attempt: {
      id: '20000000-0000-4000-8000-000000000099',
      userId: user,
      input: {
        teamName: '旧版团队',
        eventName: '旧版首场活动',
        displayName: '同一',
        eventDays: ['2026-12-20'],
        eventHours: [{ openTime: '10:00', closeTime: '16:00' }],
        membershipMode: 'selected',
        priorityMode: 'five_tier',
      },
    },
  }));

  const restored = readLegacyWorkspaceAttempt(storage, project, user);
  assert.equal(restored?.id, '20000000-0000-4000-8000-000000000099');
  assert.equal(restored?.input.teamName, '旧版团队');
  assert.equal(restored?.input.eventName, '旧版首场活动');
  assert.equal(restored?.input.priorityMode, 'five_tier');
  assert.equal(readLegacyWorkspaceAttempt(storage, project, otherUser), null);

  clearLegacyWorkspaceAttempt(storage, project, restored!);
  assert.equal(readLegacyWorkspaceAttempt(storage, project, user), null);
});
