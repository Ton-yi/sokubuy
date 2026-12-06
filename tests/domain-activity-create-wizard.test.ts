import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY_CREATE_STEPS,
  ACTIVITY_CREATE_STEP_METAS,
  MAX_INITIAL_EVENT_MEMBERS,
  activityCreateStepIndex,
  activityCreateStepMeta,
  appendWizardScheduleDay,
  evaluateActivityCreateWizard,
  hasActivityCreateDraft,
  nextActivityCreateStep,
  nextIsoDateString,
  previousActivityCreateStep,
  removeWizardScheduleDay,
  summarizeActivityLocations,
  summarizeActivityMembers,
  summarizeActivityPortalDefaults,
  summarizeActivitySchedule,
  type ActivityCreateWizardStateInput,
} from '../src/lib/activity-create-wizard.ts';
import { defaultActivityInitialPortalDefaults } from '../src/lib/activity-lifecycle.ts';
import { emptyActivityLocations } from '../src/lib/activity-locations.ts';
import type { EventAttempt } from '../src/lib/event-attempt.ts';
import type { MapCatalog } from '../src/lib/map-management.ts';

const TEAM_ID = '30000000-0000-4000-8000-000000000001';
const USER_ID = '10000000-0000-4000-8000-000000000001';
const MEMBER_A = '10000000-0000-4000-8000-000000000011';
const MEMBER_B = '10000000-0000-4000-8000-000000000012';
const VENUE_1 = '40000000-0000-4000-8000-000000000001';
const HALL_1 = '50000000-0000-4000-8000-000000000001';
const HALL_2 = '50000000-0000-4000-8000-000000000002';
const NEW_VENUE = '40000000-0000-4000-8000-000000000099';
const NEW_HALL = '50000000-0000-4000-8000-000000000099';

function baseDraft(overrides: Partial<ActivityCreateWizardStateInput> = {}): ActivityCreateWizardStateInput {
  return {
    eventName: '',
    initialStatus: 'draft',
    bannerFile: null,
    dates: [''],
    hours: [],
    locations: emptyActivityLocations(),
    priorityMode: 'three_tier',
    portalDefaults: defaultActivityInitialPortalDefaults(),
    portalExpiryInvalid: false,
    passphrase: '',
    memberIds: [],
    rosterLoaded: true,
    pendingEvent: null,
    ...overrides,
  };
}

function sampleCatalog(): MapCatalog {
  const meta = {
    team_id: TEAM_ID,
    revision: 1,
    created_by: USER_ID,
    saved_by: USER_ID,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  };
  return {
    venues: [
      { id: VENUE_1, name: '東京ビッグサイト', address: '', description: '', ...meta },
    ],
    halls: [
      { id: HALL_1, venue_id: VENUE_1, name: '東１ホール', ...meta },
      { id: HALL_2, venue_id: VENUE_1, name: '西２ホール', ...meta },
    ],
  };
}

test('wizard step order, navigation helpers, and nextIsoDateString work consistently', () => {
  assert.deepEqual(ACTIVITY_CREATE_STEPS, ['basics', 'schedule', 'locations', 'portal', 'members', 'review']);
  assert.equal(ACTIVITY_CREATE_STEP_METAS.length, 6);
  assert.equal(activityCreateStepIndex('basics'), 0);
  assert.equal(activityCreateStepIndex('review'), 5);
  assert.equal(activityCreateStepMeta('locations').index, 3);
  assert.equal(previousActivityCreateStep('basics'), null);
  assert.equal(previousActivityCreateStep('schedule'), 'basics');
  assert.equal(nextActivityCreateStep('members'), 'review');
  assert.equal(nextActivityCreateStep('review'), null);

  assert.equal(nextIsoDateString('2026-12-31'), '2027-01-01');
  assert.equal(nextIsoDateString('2026-08-15'), '2026-08-16');
  assert.equal(nextIsoDateString(''), '');
  assert.equal(nextIsoDateString(undefined), '');
});

test('evaluateActivityCreateWizard reports incomplete/error steps and blocks submission until ready', () => {
  const emptyEval = evaluateActivityCreateWizard(baseDraft());
  assert.equal(emptyEval.canSubmit, false);
  assert.equal(emptyEval.stepStatuses.basics, 'incomplete');
  assert.equal(emptyEval.stepStatuses.schedule, 'incomplete');
  assert.equal(emptyEval.stepStatuses.locations, 'incomplete');
  assert.equal(emptyEval.stepStatuses.portal, 'complete');
  assert.equal(emptyEval.stepStatuses.members, 'complete');
  assert.equal(emptyEval.completedEditableSteps, 2);

  // Valid basics + schedule + locations enables submission
  const readyEval = evaluateActivityCreateWizard(baseDraft({
    eventName: '冬季即卖会 2026',
    dates: ['2026-12-30', '2026-12-31'],
    hours: [{ openTime: '10:00', closeTime: '16:00' }, undefined],
    locations: {
      dayHalls: [
        { day: '2026-12-30', hallIds: [HALL_1] },
        { day: '2026-12-31', hallIds: [HALL_1, HALL_2] },
      ],
      newVenues: [],
      newHalls: [],
    },
  }));
  assert.equal(readyEval.canSubmit, true);
  assert.equal(readyEval.issues.length, 0);
  assert.equal(readyEval.stepStatuses.review, 'complete');
  assert.equal(readyEval.completedEditableSteps, 5);
});

test('evaluateActivityCreateWizard catches date ordering, half-filled hours, custom expiry, passphrase, and roster errors', () => {
  const broken = evaluateActivityCreateWizard(baseDraft({
    eventName: '测试活动',
    dates: ['2026-12-31', '2026-12-30'],
    hours: [{ openTime: '10:00', closeTime: '' }, undefined],
    portalExpiryInvalid: true,
    passphrase: '123',
    rosterLoaded: false,
    rosterError: '网络异常，无法读取名单。',
  }));
  assert.equal(broken.canSubmit, false);
  assert.equal(broken.stepStatuses.basics, 'complete');
  assert.equal(broken.stepStatuses.schedule, 'error');
  assert.equal(broken.stepStatuses.portal, 'error');
  assert.equal(broken.stepStatuses.members, 'error');
  assert.equal(broken.stepStatuses.review, 'error');
  assert.ok(broken.stepIssues.schedule.some(m => m.includes('先后顺序')));
  assert.ok(broken.stepIssues.schedule.some(m => m.includes('开始和结束时间')));
  assert.ok(broken.stepIssues.portal.some(m => m.includes('1–365')));
  assert.ok(broken.stepIssues.members.some(m => m.includes('6 字节')));
  assert.ok(broken.stepIssues.members.some(m => m.includes('网络异常')));
});

test('evaluateActivityCreateWizard allows pendingEvent recovery with blank or valid passphrase, rejecting invalid passphrase', () => {
  const pending: EventAttempt = {
    id: '20000000-0000-4000-8000-000000000001',
    userId: USER_ID,
    input: {
      teamId: TEAM_ID,
      eventName: '待核对活动',
      eventDays: ['2026-12-30'],
      eventHours: [null],
      memberIds: [MEMBER_A],
      locations: {
        dayHalls: [{ day: '2026-12-30', hallIds: [HALL_1] }],
        newVenues: [],
        newHalls: [],
      },
      configurePassphrase: true,
    },
  };

  // Blank passphrase allowed in recovery mode (check-only query)
  const blankCheck = evaluateActivityCreateWizard(baseDraft({
    pendingEvent: pending,
    rosterLoaded: false,
    passphrase: '',
  }));
  assert.equal(blankCheck.canSubmit, true);
  assert.equal(blankCheck.stepStatuses.review, 'complete');

  // Invalid non-empty passphrase blocked even in recovery mode
  const badPass = evaluateActivityCreateWizard(baseDraft({
    pendingEvent: pending,
    passphrase: 'abc',
  }));
  assert.equal(badPass.canSubmit, false);
  assert.equal(badPass.stepStatuses.members, 'error');
  assert.equal(badPass.stepStatuses.review, 'error');

  // Valid re-entered passphrase allowed
  const goodPass = evaluateActivityCreateWizard(baseDraft({
    pendingEvent: pending,
    passphrase: 'winter-2026',
  }));
  assert.equal(goodPass.canSubmit, true);
});

test('hasActivityCreateDraft detects clean state vs any user modification', () => {
  assert.equal(hasActivityCreateDraft(baseDraft()), false);
  assert.equal(hasActivityCreateDraft(baseDraft({ eventName: '  ' })), false);
  assert.equal(hasActivityCreateDraft(baseDraft({ eventName: 'C109' })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ initialStatus: 'prepared' })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ dates: ['2026-12-30'] })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ hours: [{ openTime: '10:00', closeTime: '16:00' }] })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ priorityMode: 'five_tier' })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ memberIds: [MEMBER_A] })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({ passphrase: 'secret99' })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({
    portalDefaults: { ...defaultActivityInitialPortalDefaults(), cutoffLocked: true },
  })), true);
  assert.equal(hasActivityCreateDraft(baseDraft({
    locations: { dayHalls: [], newVenues: [{ id: NEW_VENUE, name: '' }], newHalls: [] },
  })), true);
});

test('summarizeActivitySchedule formats inherited hours, overnight marker, and effective status', () => {
  const summary = summarizeActivitySchedule(
    ['2026-12-30', '2026-12-31'],
    [{ openTime: '21:00', closeTime: '01:00' }, undefined],
    'prepared',
    Date.parse('2026-12-01T00:00:00Z'),
  );
  assert.equal(summary.dayCount, 2);
  assert.equal(summary.validDateCount, 2);
  assert.equal(summary.hasCustomTimes, true);
  assert.equal(summary.effectiveStatus, 'prepared');
  assert.equal(summary.days[0]?.timeLabel, '21:00–次日 01:00');
  assert.equal(summary.days[0]?.overnight, true);
  assert.equal(summary.days[1]?.timeLabel, '21:00–次日 01:00');
  assert.equal(summary.days[1]?.overnight, true);
});

test('summarizeActivityLocations resolves catalog & draft venues/halls and detects shared vs per-day layout', () => {
  const catalog = sampleCatalog();
  const shared = summarizeActivityLocations(
    ['2026-12-30', '2026-12-31'],
    {
      dayHalls: [
        { day: '2026-12-30', hallIds: [HALL_1, NEW_HALL] },
        { day: '2026-12-31', hallIds: [NEW_HALL, HALL_1] },
      ],
      newVenues: [{ id: NEW_VENUE, name: '幕張メッセ' }],
      newHalls: [{ id: NEW_HALL, venueId: NEW_VENUE, name: 'ホール 9' }],
    },
    catalog,
  );
  assert.equal(shared.allDaysSame, true);
  assert.equal(shared.totalUniqueHalls, 2);
  assert.equal(shared.newVenueCount, 1);
  assert.equal(shared.newHallCount, 1);
  assert.deepEqual(shared.sharedHalls.map(h => `${h.venueName}/${h.hallName}/${h.isNew}`), [
    '東京ビッグサイト/東１ホール/false',
    '幕張メッセ/ホール 9/true',
  ]);

  const split = summarizeActivityLocations(
    ['2026-12-30', '2026-12-31'],
    {
      dayHalls: [
        { day: '2026-12-30', hallIds: [HALL_1] },
        { day: '2026-12-31', hallIds: [HALL_2] },
      ],
      newVenues: [],
      newHalls: [],
    },
    catalog,
  );
  assert.equal(split.allDaysSame, false);
  assert.equal(split.totalUniqueHalls, 2);
  assert.equal(split.byDay[0]?.halls[0]?.hallName, '東１ホール');
  assert.equal(split.byDay[1]?.halls[0]?.hallName, '西２ホール');
});

test('summarizeActivityPortalDefaults and summarizeActivityMembers produce accurate human-readable copy', () => {
  const portal = summarizeActivityPortalDefaults('five_tier', {
    ...defaultActivityInitialPortalDefaults(),
    defaultAccessMode: 'editable',
    defaultExpiryDays: null,
    cutoffLocked: true,
  });
  assert.equal(portal.priorityModeLabel, '5 档');
  assert.equal(portal.accessModeLabel, '允许客户自助编辑');
  assert.equal(portal.expiryLabel, '永不过期');
  assert.equal(portal.cutoffLockedLabel, '已开启截单锁定');
  assert.equal(portal.isCustomized, true);

  const members = summarizeActivityMembers({
    memberIds: [MEMBER_A, MEMBER_B],
    rosterMembers: [
      { userId: MEMBER_A, displayName: '小红', role: 'member', formerOwner: false },
      { userId: MEMBER_B, displayName: '阿明', role: 'admin', formerOwner: false },
    ],
    passphrase: 'run-2026',
    pendingEvent: null,
  });
  assert.equal(members.selectedCount, 2);
  assert.equal(members.headline, '小红、阿明（共 2 位）');
  assert.equal(members.passphraseConfigured, true);
  assert.match(members.passphraseLabel, /已设置/);
});

test('appendWizardScheduleDay keeps untouched days undefined so day-1 hours inherit after toggling times ON', () => {
  const added = appendWizardScheduleDay(['2026-12-30'], [], null);
  assert.deepEqual(added.dates, ['2026-12-30', '2026-12-31']);
  assert.deepEqual(added.hours, [undefined, undefined]);

  // Setting day 1 hours afterwards makes day 2 inherit day 1 automatically
  const afterDayOneTimes = [{ openTime: '10:00', closeTime: '16:00' }, added.hours[1]];
  const summary = summarizeActivitySchedule(added.dates, afterDayOneTimes, 'draft');
  assert.equal(summary.days[0]?.timeLabel, '10:00–16:00');
  assert.equal(summary.days[1]?.timeLabel, '10:00–16:00');
});

test('removeWizardScheduleDay keeps hidden stashed hours aligned with their original days', () => {
  const dates = ['2026-12-28', '2026-12-29'];
  const stashed = [
    { openTime: '10:00', closeTime: '16:00' },
    { openTime: '11:00', closeTime: '17:00' },
  ];
  // Times switch is OFF (`hours = []`), user deletes Monday (index 0)
  const afterRemove = removeWizardScheduleDay(dates, [], 0, stashed);
  assert.deepEqual(afterRemove.dates, ['2026-12-29']);
  assert.deepEqual(afterRemove.stashedHours, [{ openTime: '11:00', closeTime: '17:00' }]);

  // When day 2 inherited day 1 in stash, deleting day 1 pins day 1 hours onto day 2
  const inheritedRemove = removeWizardScheduleDay(
    dates,
    [],
    0,
    [{ openTime: '10:00', closeTime: '16:00' }, undefined],
  );
  assert.deepEqual(inheritedRemove.stashedHours, [{ openTime: '10:00', closeTime: '16:00' }]);
});

test('evaluateActivityCreateWizard enforces the 200-member limit before submission', () => {
  const tooMany = Array.from(
    { length: MAX_INITIAL_EVENT_MEMBERS + 3 },
    (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  );
  const result = evaluateActivityCreateWizard(baseDraft({
    eventName: '大型活动',
    dates: ['2026-12-30'],
    locations: {
      dayHalls: [{ day: '2026-12-30', hallIds: [HALL_1] }],
      newVenues: [],
      newHalls: [],
    },
    memberIds: tooMany,
  }));
  assert.equal(result.canSubmit, false);
  assert.equal(result.stepStatuses.members, 'error');
  assert.ok(result.stepIssues.members.some(msg => msg.includes('200') && msg.includes('减少 3 位')));
});
