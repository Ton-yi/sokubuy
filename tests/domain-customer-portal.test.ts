import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addCustomerPortalDemand,
  buildCustomerPortalUrl,
  createCustomerPortalLink,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  CustomerPortalOverlapError,
  CustomerPortalReadOnlyError,
  editCustomerPortalTask,
  formatCustomerPortalHash,
  getCustomerPortalAnonClient,
  isValidCustomerPortalToken,
  loadCustomerPortalLinks,
  loadCustomerPortalSnapshot,
  parseCustomerPortalHash,
  portalCatalogToTaskEntryCatalog,
  portalEventKindLabel,
  portalLockReasonLabel,
  portalTaskToManagedTask,
  removeCustomerPortalTask,
  revokeCustomerPortalLink,
  summarizePortalTasks,
  updateCustomerPortalLink,
  type CustomerPortalAuditEvent,
  type CustomerPortalCatalog,
  type CustomerPortalLinkSummary,
  type CustomerPortalLockReason,
  type CustomerPortalSnapshot,
  type CustomerPortalTask,
} from '../src/lib/customer-portal.ts';
import { managedTaskStatus, sortManagedTasks, taskBoothGroup, taskHallFilter } from '../src/lib/task-management.ts';

const VALID_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const UPPER_TOKEN = VALID_TOKEN.toUpperCase();
const TEAM_ID = '60000000-0000-4000-8000-000000000001';
const EVENT_ID = '60000000-0000-4000-8000-000000000002';
const USER_ID = '60000000-0000-4000-8000-000000000003';
const OTHER_USER_ID = '60000000-0000-4000-8000-000000000099';
const LINK_ID = '60000000-0000-4000-8000-000000000004';
const CUSTOMER_ID = '60000000-0000-4000-8000-000000000005';
const OP_ID = '60000000-0000-4000-8000-000000000006';
const TASK_ID_1 = '60000000-0000-4000-8000-000000000011';
const TASK_ID_2 = '60000000-0000-4000-8000-000000000012';
const REQUEST_ID_1 = '60000000-0000-4000-8000-000000000021';
const BOOTH_ID_1 = '60000000-0000-4000-8000-000000000031';
const BOOTH_ID_2 = '60000000-0000-4000-8000-000000000032';
const MAP_ID_1 = '60000000-0000-4000-8000-000000000041';
const HALL_ID_1 = '60000000-0000-4000-8000-000000000051';
const EVENT_AUDIT_ID = '60000000-0000-4000-8000-000000000061';

type RpcReply = { data: unknown; error: { code?: string; message?: string } | null };

function makeLinkSummary(overrides: Partial<CustomerPortalLinkSummary> = {}): CustomerPortalLinkSummary {
  return {
    linkId: LINK_ID,
    customerId: CUSTOMER_ID,
    customerName: '小鸟游',
    accessMode: 'editable',
    status: 'active',
    token: overrides.status === 'revoked' ? null : VALID_TOKEN,
    tokenHint: 'cdef',
    expiresAt: '2026-12-31T15:00:00Z',
    revokedAt: null,
    createdAt: '2026-11-27T08:00:00Z',
    updatedAt: '2026-11-27T08:00:00Z',
    lastAccessedAt: null,
    lastEditedAt: null,
    revision: 1,
    ...overrides,
  };
}

function makePortalTask(overrides: Partial<CustomerPortalTask> = {}): CustomerPortalTask {
  return {
    taskId: TASK_ID_1,
    taskVersion: '3',
    requestId: REQUEST_ID_1,
    eventBoothId: BOOTH_ID_1,
    eventMapId: MAP_ID_1,
    boothIsMapped: true,
    eventDay: '2026-12-30',
    venueName: '东京国际展示场',
    hallName: '东1展厅',
    boothCode: 'A-01a',
    boothName: '青空工房',
    boothInfoUrl: 'https://x.com/aozora/status/123456',
    itemName: '新刊套装',
    quantityRequested: 2,
    unitLabel: '套',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'high',
    note: '请附带先着特典',
    externalImages: [
      { url: 'https://cdn.example.com/item-1.jpg', source: 'request' },
      { url: 'https://cdn.example.com/menu-1.png', source: 'booth' },
    ],
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    pendingAllocation: false,
    settlementFrozen: false,
    settlementLocationLocked: false,
    locked: false,
    lockReason: null,
    ...overrides,
  };
}

function makePortalCatalog(overrides: Partial<CustomerPortalCatalog> = {}): CustomerPortalCatalog {
  return {
    days: ['2026-12-30', '2026-12-31'],
    canAdd: true,
    halls: [
      {
        id: HALL_ID_1,
        day: '2026-12-30',
        name: '东1展厅',
        venueName: '东京国际展示场',
        mapId: MAP_ID_1,
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
        canAdd: true,
        booths: [
          {
            id: BOOTH_ID_1,
            code: 'A-01a',
            prefix: 'A',
            number: 1,
            suffix: 'a',
            cellId: 'cell-1',
            hasIndependentTasks: false,
            boothName: '青空工房',
            boothInfoUrl: 'https://x.com/aozora',
            joinedBooth: {
              id: '60000000-0000-4000-8000-000000000033',
              code: 'A-01ab',
              boothIds: [BOOTH_ID_1, BOOTH_ID_2],
              boothCodes: ['A-01a', 'A-01b'],
              hasTasks: false,
              boothName: '青空合摊',
              boothInfoUrl: 'https://x.com/aozora_joint',
            },
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makePortalSnapshot(overrides: Partial<CustomerPortalSnapshot> = {}): CustomerPortalSnapshot {
  return {
    portal: {
      linkId: LINK_ID,
      eventName: 'C109 冬季同人展',
      eventStatus: 'active',
      eventClosed: false,
      eventFinalized: false,
      customerName: '小鸟游',
      accessMode: 'editable',
      effectiveCanEdit: true,
      expiresAt: '2026-12-31T15:00:00Z',
      tokenHint: 'cdef',
      revision: '12',
      days: ['2026-12-30', '2026-12-31'],
      frozenDays: [],
    },
    tasks: [makePortalTask()],
    catalog: makePortalCatalog(),
    ...overrides,
  };
}

function createMockClient(
  reply: (name: string, args: Record<string, unknown>) => RpcReply,
  options: { failOnAuthGetSession?: boolean } = {},
) {
  const calls: Array<{ name: string; args: Record<string, unknown>; headers: Record<string, string> }> = [];
  const state = {
    userId: USER_ID,
    token: 'staff-jwt-token',
    anonymous: false,
    authCalls: 0,
    beforeResponse: undefined as (() => Promise<void> | void) | undefined,
  };
  const client = {
    auth: {
      async getSession() {
        state.authCalls += 1;
        if (options.failOnAuthGetSession) {
          throw new Error('Anonymous portal RPC must never read auth.getSession()');
        }
        return {
          data: {
            session: {
              user: { id: state.userId, is_anonymous: state.anonymous },
              access_token: state.token,
            },
          },
          error: null,
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args: structuredClone(args), headers: {} as Record<string, string> };
      calls.push(call);
      const request = {
        setHeader(key: string, value: string) {
          call.headers[key.toLowerCase()] = value;
          return request;
        },
        abortSignal() {
          return request;
        },
        async then(resolve: (value: RpcReply) => unknown, reject: (cause: unknown) => unknown) {
          try {
            await state.beforeResponse?.();
            return resolve(reply(name, call.args));
          } catch (cause) {
            return reject(cause);
          }
        },
      };
      return request;
    },
  } as unknown as SupabaseClient;
  return { client, calls, state };
}

test('token validation, hash parsing, hash formatting, and URL building handle edge cases and reject injections', () => {
  assert.equal(isValidCustomerPortalToken(VALID_TOKEN), true);
  assert.equal(isValidCustomerPortalToken(UPPER_TOKEN), false);
  assert.equal(isValidCustomerPortalToken(VALID_TOKEN.slice(0, 63)), false);
  assert.equal(isValidCustomerPortalToken(`${VALID_TOKEN}a`), false);
  assert.equal(isValidCustomerPortalToken('g'.repeat(64)), false);
  assert.equal(isValidCustomerPortalToken(''), false);
  assert.equal(isValidCustomerPortalToken('<script>alert(1)</script>'), false);

  assert.equal(parseCustomerPortalHash(`#portal=${VALID_TOKEN}`), VALID_TOKEN);
  assert.equal(parseCustomerPortalHash(`#portal=${UPPER_TOKEN}`), VALID_TOKEN);
  assert.equal(parseCustomerPortalHash(`#portal=${VALID_TOKEN.slice(0, 32).toUpperCase()}${VALID_TOKEN.slice(32)}`), VALID_TOKEN);

  for (const invalidHash of [
    '',
    '#',
    '#field',
    `portal=${VALID_TOKEN}`,
    `#PORTAL=${VALID_TOKEN}`,
    ` #portal=${VALID_TOKEN}`,
    `#portal= ${VALID_TOKEN}`,
    `#portal=${VALID_TOKEN} `,
    `#portal=${VALID_TOKEN}&extra=1`,
    `#portal=${VALID_TOKEN}?x=1`,
    `#portal=${VALID_TOKEN}#nested`,
    `#portal=${VALID_TOKEN.slice(0, 63)}`,
    `#portal=${VALID_TOKEN}0`,
    `#portal=${'z'.repeat(64)}`,
    '#portal=<script>alert(1)</script>',
    '#portal=javascript:alert(1)',
    '#portal=../../etc/passwd',
  ]) {
    assert.equal(parseCustomerPortalHash(invalidHash), null, `expected null for hash ${invalidHash}`);
  }

  assert.equal(formatCustomerPortalHash(VALID_TOKEN), `#portal=${VALID_TOKEN}`);
  assert.equal(formatCustomerPortalHash(UPPER_TOKEN), `#portal=${VALID_TOKEN}`);
  for (const badToken of ['', 'abc', VALID_TOKEN.slice(0, 63), `${VALID_TOKEN}a`, '<img src=x onerror=alert(1)>']) {
    assert.throws(() => formatCustomerPortalHash(badToken));
  }

  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc', '/', VALID_TOKEN),
    `https://s.bbeday.cc/#portal=${VALID_TOKEN}`,
  );
  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc/', '', UPPER_TOKEN),
    `https://s.bbeday.cc/#portal=${VALID_TOKEN}`,
  );
  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc', '/event/portal', VALID_TOKEN),
    `https://s.bbeday.cc/event/portal#portal=${VALID_TOKEN}`,
  );
  assert.equal(
    buildCustomerPortalUrl('http://127.0.0.1:5173', '/', VALID_TOKEN),
    `http://127.0.0.1:5173/#portal=${VALID_TOKEN}`,
  );

  for (const [origin, pathname, token] of [
    ['javascript:alert(1)', '/', VALID_TOKEN],
    ['data:text/html,hi', '/', VALID_TOKEN],
    ['https://user:pass@s.bbeday.cc', '/', VALID_TOKEN],
    ['https://s.bbeday.cc?a=1', '/', VALID_TOKEN],
    ['https://s.bbeday.cc#old', '/', VALID_TOKEN],
    ['https://s.bbeday.cc', '//evil.example.com', VALID_TOKEN],
    ['https://s.bbeday.cc', '/?token=leak', VALID_TOKEN],
    ['https://s.bbeday.cc', '/#evil', VALID_TOKEN],
    ['https://s.bbeday.cc', '/bad\\path', VALID_TOKEN],
    ['https://s.bbeday.cc', '/bad\npath', VALID_TOKEN],
    ['https://s.bbeday.cc', '/', 'not-a-valid-token'],
  ]) {
    assert.throws(() => buildCustomerPortalUrl(origin, pathname, token), `expected rejection for ${origin} ${pathname}`);
  }
});

test('portalTaskToManagedTask adapts single and joined portal tasks seamlessly for TaskManagementGroups', () => {
  const joinedTask = makePortalTask({
    boothCode: 'A-01ab',
    joinedBoothIds: [BOOTH_ID_1, BOOTH_ID_2],
    joinedBoothCodes: ['A-01a', 'A-01b'],
    executionStatus: 'done',
    resultStatus: 'partial',
    provisional: 'partial',
    settlementFrozen: true,
    settlementLocationLocked: true,
    locked: true,
    lockReason: 'purchase_recorded',
    purchase: {
      quantity: 1,
      unitPriceMinor: 1500,
      amountMinor: 1500,
      resultStatus: 'partial',
      recordedAt: '2026-12-30T03:00:00Z',
    },
  });

  const managed = portalTaskToManagedTask(joinedTask, '小鸟游');
  assert.equal(managed.row.taskId, TASK_ID_1);
  assert.equal(managed.row.taskVersion, '3');
  assert.equal(managed.row.eventBoothId, BOOTH_ID_1);
  assert.equal(managed.row.joinedBoothBId, BOOTH_ID_2);
  assert.equal(managed.row.eventMapId, MAP_ID_1);
  assert.equal(managed.row.boothIsMapped, true);
  assert.equal(managed.row.eventDay, '2026-12-30');
  assert.equal(managed.row.venueName, '东京国际展示场');
  assert.equal(managed.row.hallName, '东1展厅');
  assert.equal(managed.row.boothCode, 'A-01ab');
  assert.deepEqual(managed.row.joinedBoothIds, [BOOTH_ID_1, BOOTH_ID_2]);
  assert.deepEqual(managed.row.joinedBoothCodes, ['A-01a', 'A-01b']);
  assert.equal(managed.row.boothName, '青空工房');
  assert.equal(managed.row.boothInfoUrl, 'https://x.com/aozora/status/123456');
  assert.equal(managed.row.boothURL, null);
  assert.equal(managed.row.customerName, '小鸟游');
  assert.equal(managed.row.itemName, '新刊套装');
  assert.equal(managed.row.quantityRequested, 2);
  assert.equal(managed.row.referenceUnitPriceMinor, 1500);
  assert.equal(managed.row.maxUnitPriceMinor, 2000);
  assert.equal(managed.row.priority, 'high');
  assert.equal(managed.row.note, '请附带先着特典');
  assert.deepEqual(managed.row.productImages, [{ url: 'https://cdn.example.com/item-1.jpg', alt: '' }]);
  assert.deepEqual(managed.row.catalogImages, [{ url: 'https://cdn.example.com/menu-1.png', alt: '' }]);
  assert.equal(managed.row.executionStatus, 'done');
  assert.equal(managed.row.resultStatus, 'partial');

  assert.equal(managed.state.taskId, TASK_ID_1);
  assert.equal(managed.state.version, '3');
  assert.equal(managed.state.assigneeIds, undefined);
  assert.equal(managed.state.provisional, 'partial');
  assert.equal(managed.state.settlementFrozen, true);
  assert.equal(managed.state.settlementLocationLocked, true);
  assert.deepEqual(managed.state.purchase, {
    id: `portal:${TASK_ID_1}`,
    quantity: 1,
    unitPriceMinor: 1500,
    amountMinor: 1500,
    note: '',
    resultStatus: 'partial',
    recordedBy: '',
    recordedAt: '2026-12-30T03:00:00Z',
  });

  assert.equal(managedTaskStatus(managed), 'partial');
  assert.equal(taskBoothGroup(managed.row), JSON.stringify(['2026-12-30', BOOTH_ID_1]));
  assert.equal(taskHallFilter(managed.row), JSON.stringify(['东京国际展示场', '东1展厅']));

  const second = portalTaskToManagedTask(makePortalTask({ taskId: TASK_ID_2, boothCode: 'B-02a', eventBoothId: BOOTH_ID_2 }), '小鸟游');
  assert.deepEqual([second, managed].sort(sortManagedTasks).map(item => item.row.taskId), [TASK_ID_1, TASK_ID_2]);
});

test('portalCatalogToTaskEntryCatalog clones catalog safely and omits team customer lists', () => {
  assert.equal(portalCatalogToTaskEntryCatalog(null), undefined);

  const source = makePortalCatalog();
  const converted = portalCatalogToTaskEntryCatalog(source);
  assert.ok(converted);
  assert.deepEqual(converted.days, ['2026-12-30', '2026-12-31']);
  assert.equal(converted.canAdd, true);
  assert.deepEqual(converted.customers, []);
  assert.equal(converted.halls.length, 1);
  assert.equal(converted.halls[0].booths[0].joinedBooth?.code, 'A-01ab');

  converted.days.push('2027-01-01');
  converted.halls[0].booths[0].joinedBooth!.boothCodes[0] = 'MUTATED';
  assert.equal(source.days.length, 2);
  assert.equal(source.halls[0].booths[0].joinedBooth?.boothCodes[0], 'A-01a');
});

test('portalLockReasonLabel and portalEventKindLabel cover every enum value', () => {
  assert.equal(portalLockReasonLabel(null), '');
  const reasons: CustomerPortalLockReason[] = [
    'event_closed',
    'event_finalized',
    'day_frozen',
    'task_done',
    'purchase_recorded',
    'provisional_marked',
    'pending_allocation',
    'settlement_transfer_locked',
  ];
  const reasonLabels = reasons.map(reason => portalLockReasonLabel(reason));
  assert.ok(reasonLabels.every(label => label.length > 0));
  assert.equal(new Set(reasonLabels).size, reasons.length);

  const eventKinds: CustomerPortalAuditEvent['eventKind'][] = [
    'link_created',
    'link_rotated',
    'link_updated',
    'link_revoked',
    'portal_accessed',
    'demand_added',
    'demand_edited',
    'demand_removed',
  ];
  const eventLabels = eventKinds.map(kind => portalEventKindLabel(kind));
  assert.ok(eventLabels.every(label => label.length > 0));
  assert.equal(new Set(eventLabels).size, eventKinds.length);
});

test('summarizePortalTasks calculates exact BigInt planned/actual totals, unknown counts, and status breakdown', () => {
  assert.deepEqual(summarizePortalTasks([]), {
    total: 0,
    recorded: 0,
    purchased: 0,
    partial: 0,
    unavailable: 0,
    cancelled: 0,
    pendingAllocation: 0,
    pending: 0,
    boothCount: 0,
    hallCount: 0,
    lockedCount: 0,
    editableCount: 0,
    plannedMinor: 0n,
    plannedUnknown: 0,
    actualMinor: 0n,
    actualUnknown: 0,
  });

  const tasks: CustomerPortalTask[] = [
    makePortalTask({
      taskId: TASK_ID_1,
      eventBoothId: BOOTH_ID_1,
      quantityRequested: 2,
      referenceUnitPriceMinor: 1500,
      executionStatus: 'done',
      resultStatus: 'purchased',
      locked: true,
      lockReason: 'purchase_recorded',
      purchase: {
        quantity: 2,
        unitPriceMinor: 1600,
        amountMinor: 3200,
        resultStatus: 'purchased',
        recordedAt: '2026-12-30T02:00:00Z',
      },
    }),
    makePortalTask({
      taskId: TASK_ID_2,
      eventBoothId: BOOTH_ID_1,
      quantityRequested: 3,
      referenceUnitPriceMinor: 500,
      provisional: 'partial',
      locked: true,
      lockReason: 'provisional_marked',
      purchase: null,
    }),
    makePortalTask({
      taskId: '60000000-0000-4000-8000-000000000013',
      eventBoothId: BOOTH_ID_2,
      hallName: '西2展厅',
      quantityRequested: 1,
      referenceUnitPriceMinor: null,
      resultStatus: 'not_recorded',
      locked: false,
      lockReason: null,
      purchase: null,
    }),
    makePortalTask({
      taskId: '60000000-0000-4000-8000-000000000014',
      eventBoothId: '60000000-0000-4000-8000-000000000034',
      hallName: '西2展厅',
      quantityRequested: 1,
      referenceUnitPriceMinor: 2000,
      resultStatus: 'unavailable',
      locked: true,
      lockReason: 'purchase_recorded',
      purchase: {
        quantity: 0,
        unitPriceMinor: null,
        amountMinor: null,
        resultStatus: 'unavailable',
        recordedAt: '2026-12-30T03:00:00Z',
      },
    }),
    makePortalTask({
      taskId: '60000000-0000-4000-8000-000000000015',
      eventBoothId: '60000000-0000-4000-8000-000000000035',
      eventDay: '2026-12-31',
      hallName: '西2展厅',
      quantityRequested: 2,
      referenceUnitPriceMinor: 800,
      resultStatus: 'cancelled',
      locked: true,
      lockReason: 'task_done',
      purchase: {
        quantity: 0,
        unitPriceMinor: 0,
        amountMinor: 0,
        resultStatus: 'cancelled',
        recordedAt: '2026-12-31T01:00:00Z',
      },
    }),
    makePortalTask({
      taskId: '60000000-0000-4000-8000-000000000016',
      eventBoothId: '60000000-0000-4000-8000-000000000036',
      eventDay: '2026-12-31',
      hallName: '西2展厅',
      quantityRequested: 1,
      referenceUnitPriceMinor: 1000,
      executionStatus: 'done',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
      pendingAllocation: true,
      locked: true,
      lockReason: 'pending_allocation',
    }),
  ];

  assert.deepEqual(summarizePortalTasks(tasks), {
    total: 6,
    recorded: 4,
    purchased: 1,
    partial: 1,
    unavailable: 1,
    cancelled: 1,
    pendingAllocation: 1,
    pending: 1,
    boothCount: 5,
    hallCount: 2,
    lockedCount: 5,
    editableCount: 1,
    plannedMinor: 9100n,
    plannedUnknown: 1,
    actualMinor: 3200n,
    actualUnknown: 1,
  });

  const allUnknown = summarizePortalTasks([
    makePortalTask({
      referenceUnitPriceMinor: null,
      purchase: {
        quantity: 1,
        unitPriceMinor: null,
        amountMinor: null,
        resultStatus: 'purchased',
        recordedAt: '2026-12-30T02:00:00Z',
      },
      locked: true,
      lockReason: 'purchase_recorded',
    }),
  ]);
  assert.equal(allUnknown.plannedMinor, null);
  assert.equal(allUnknown.plannedUnknown, 1);
  assert.equal(allUnknown.actualMinor, null);
  assert.equal(allUnknown.actualUnknown, 1);
});

test('getCustomerPortalAnonClient returns override when supplied and null when unconfigured', () => {
  const { client } = createMockClient(() => ({ data: null, error: null }));
  assert.equal(getCustomerPortalAnonClient(client), client);
  assert.equal(getCustomerPortalAnonClient(), null);
});

test('anonymous portal RPCs never attach staff auth or send teamId/eventId/customerId and map SQL error codes accurately', async () => {
  const controller = new AbortController();

  // 1. Snapshot load (valid editable + upper-case token normalized, zero auth.getSession, zero tenant args)
  const snapshotFixture = createMockClient(() => ({ data: makePortalSnapshot(), error: null }), { failOnAuthGetSession: true });
  const snapshot = await loadCustomerPortalSnapshot(snapshotFixture.client, UPPER_TOKEN, controller.signal);
  assert.equal(snapshot.portal.customerName, '小鸟游');
  assert.equal(snapshot.tasks.length, 1);
  assert.equal(snapshot.catalog?.halls.length, 1);
  assert.equal(snapshotFixture.state.authCalls, 0);
  assert.deepEqual(snapshotFixture.calls[0].headers, {});
  assert.deepEqual(snapshotFixture.calls[0].args, { p_token: VALID_TOKEN });
  assert.equal('p_team_id' in snapshotFixture.calls[0].args, false);
  assert.equal('p_event_id' in snapshotFixture.calls[0].args, false);
  assert.equal('p_customer_id' in snapshotFixture.calls[0].args, false);

  // 2. Snapshot allows null numbering on unmapped hall and null catalog on read-only portal
  const readOnlySnapshot = makePortalSnapshot({
    portal: { ...makePortalSnapshot().portal, accessMode: 'read_only', effectiveCanEdit: false },
    catalog: null,
  });
  const roFixture = createMockClient(() => ({ data: readOnlySnapshot, error: null }), { failOnAuthGetSession: true });
  const loadedRo = await loadCustomerPortalSnapshot(roFixture.client, VALID_TOKEN, controller.signal);
  assert.equal(loadedRo.catalog, null);

  const nullNumberingSnapshot = makePortalSnapshot();
  (nullNumberingSnapshot.catalog!.halls[0] as unknown as Record<string, unknown>).numbering = null;
  const nullNumFixture = createMockClient(() => ({ data: nullNumberingSnapshot, error: null }), { failOnAuthGetSession: true });
  const loadedNullNum = await loadCustomerPortalSnapshot(nullNumFixture.client, VALID_TOKEN, controller.signal);
  assert.equal(loadedNullNum.catalog?.halls[0].numbering, undefined);

  const emptyNumberingSnapshot = makePortalSnapshot();
  (emptyNumberingSnapshot.catalog!.halls[0] as unknown as Record<string, unknown>).numbering = {};
  const emptyNumFixture = createMockClient(() => ({ data: emptyNumberingSnapshot, error: null }), { failOnAuthGetSession: true });
  const loadedEmptyNum = await loadCustomerPortalSnapshot(emptyNumFixture.client, VALID_TOKEN, controller.signal);
  assert.equal(loadedEmptyNum.catalog?.halls[0].numbering, undefined);

  const settlingSnapshot = makePortalSnapshot({
    portal: { ...makePortalSnapshot().portal, eventStatus: 'settling', effectiveCanEdit: false },
    catalog: null,
  });
  const settlingFixture = createMockClient(() => ({ data: settlingSnapshot, error: null }), { failOnAuthGetSession: true });
  const loadedSettling = await loadCustomerPortalSnapshot(settlingFixture.client, VALID_TOKEN, controller.signal);
  assert.equal(loadedSettling.portal.eventStatus, 'settling');
  assert.equal(loadedSettling.portal.effectiveCanEdit, false);

  // Snapshot accepts quantityRequested === 0 (legacy/adjusted DB row) and safe public storage/CDN HTTPS image URLs
  const zeroQtySnapshot = makePortalSnapshot({
    tasks: [
      makePortalTask({
        quantityRequested: 0,
        externalImages: [
          { url: 'https://cdn.example.com/item-1.jpg?w=800&format=webp', source: 'request' },
          { url: 'https://proj.supabase.co/storage/v1/object/public/public-bucket/menu.png', source: 'booth' },
        ],
      }),
    ],
  });
  const zeroQtyFixture = createMockClient(() => ({ data: zeroQtySnapshot, error: null }), { failOnAuthGetSession: true });
  const loadedZeroQty = await loadCustomerPortalSnapshot(zeroQtyFixture.client, VALID_TOKEN, controller.signal);
  assert.equal(loadedZeroQty.tasks[0].quantityRequested, 0);
  assert.equal(loadedZeroQty.tasks[0].externalImages.length, 2);

  // Customer write APIs still strictly reject quantity 0 before dispatch
  await assert.rejects(
    addCustomerPortalDemand(zeroQtyFixture.client, VALID_TOKEN, {
      boothId: BOOTH_ID_1,
      priority: 'normal',
      items: [{ name: '零数量', quantity: 0, referenceUnitPriceMinor: 500, maxUnitPriceMinor: null }],
    }, OP_ID, controller.signal),
  );
  await assert.rejects(
    editCustomerPortalTask(zeroQtyFixture.client, VALID_TOKEN, {
      taskId: TASK_ID_1,
      expectedVersion: '3',
      quantityRequested: 0,
    }, OP_ID, controller.signal),
  );
  assert.equal(zeroQtyFixture.calls.length, 1);

  // Aborted signal fails before dispatch
  const aborted = new AbortController();
  aborted.abort(new DOMException('Aborted', 'AbortError'));
  const abortedFixture = createMockClient(() => ({ data: null, error: null }), { failOnAuthGetSession: true });
  await assert.rejects(loadCustomerPortalSnapshot(abortedFixture.client, VALID_TOKEN, aborted.signal), { name: 'AbortError' });
  assert.equal(abortedFixture.calls.length, 0);

  // 3. Invalid token fails before dispatch with CustomerPortalAccessError
  const noDispatch = createMockClient(() => ({ data: null, error: null }), { failOnAuthGetSession: true });
  await assert.rejects(
    loadCustomerPortalSnapshot(noDispatch.client, 'invalid-token', controller.signal),
    (err: unknown) => err instanceof CustomerPortalAccessError && err.message === '此分享链接无效、已过期或已被主办团队撤销。',
  );
  assert.equal(noDispatch.calls.length, 0);

  // 4. Add demand: single & joined booth, deterministic taskId on retry, zero tenant IDs
  const addFixture = createMockClient((_name, args) => {
    const command = args.p_command as { items: Array<{ taskId: string }> };
    return { data: { taskIds: command.items.map(i => i.taskId), revision: '15' }, error: null };
  }, { failOnAuthGetSession: true });

  const draft = {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_2,
    priority: 'high' as const,
    note: '请帮我带新刊',
    items: [
      { name: '新刊套装', quantity: 2, referenceUnitPriceMinor: 1500, maxUnitPriceMinor: 2000 },
      { taskId: TASK_ID_2, name: '立牌', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: 1200 },
    ],
  };
  const addRes1 = await addCustomerPortalDemand(addFixture.client, UPPER_TOKEN, draft, OP_ID, controller.signal);
  const addRes2 = await addCustomerPortalDemand(addFixture.client, VALID_TOKEN, draft, OP_ID, controller.signal);
  assert.deepEqual(addRes1, addRes2);
  assert.equal(addRes1.taskIds[1], TASK_ID_2);
  assert.equal(addRes1.revision, '15');
  assert.deepEqual(addFixture.calls[0].args, addFixture.calls[1].args);
  assert.deepEqual(Object.keys(addFixture.calls[0].args).sort(), ['p_command', 'p_operation_id', 'p_token']);
  const sentAddCmd = addFixture.calls[0].args.p_command as Record<string, unknown>;
  assert.deepEqual(Object.keys(sentAddCmd).sort(), ['boothId', 'items', 'joinedBoothId', 'note', 'priority']);
  assert.equal(addFixture.state.authCalls, 0);
  assert.deepEqual(addFixture.calls[0].headers, {});

  // 5. Edit task: strict whitelisted keys, explicit null note preserved, zero tenant IDs
  const editFixture = createMockClient(() => ({
    data: { taskId: TASK_ID_1, taskVersion: '4', revision: '16' },
    error: null,
  }), { failOnAuthGetSession: true });
  const editRes = await editCustomerPortalTask(
    editFixture.client,
    VALID_TOKEN,
    { taskId: TASK_ID_1, expectedVersion: '3', quantityRequested: 3, note: null },
    OP_ID,
    controller.signal,
  );
  assert.deepEqual(editRes, { taskId: TASK_ID_1, taskVersion: '4', revision: '16' });
  assert.deepEqual(Object.keys(editFixture.calls[0].args).sort(), ['p_command', 'p_operation_id', 'p_token']);
  assert.deepEqual(editFixture.calls[0].args.p_command, {
    taskId: TASK_ID_1,
    expectedVersion: '3',
    quantityRequested: 3,
    note: null,
  });

  // Empty patch rejected before dispatch
  await assert.rejects(
    editCustomerPortalTask(editFixture.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '3' }, OP_ID, controller.signal),
  );
  assert.equal(editFixture.calls.length, 1);

  // 6. Remove task: strict keys, zero tenant IDs
  const removeFixture = createMockClient(() => ({
    data: { taskId: TASK_ID_1, revision: '17' },
    error: null,
  }), { failOnAuthGetSession: true });
  const removeRes = await removeCustomerPortalTask(
    removeFixture.client,
    VALID_TOKEN,
    { taskId: TASK_ID_1, expectedVersion: '4' },
    OP_ID,
    controller.signal,
  );
  assert.deepEqual(removeRes, { taskId: TASK_ID_1, revision: '17' });
  assert.deepEqual(removeFixture.calls[0].args, {
    p_token: VALID_TOKEN,
    p_operation_id: OP_ID,
    p_command: { taskId: TASK_ID_1, expectedVersion: '4' },
  });

  // 7. SQL error code mapping across all 4 anon RPCs
  const sqlCases: Array<{
    error: { code: string; message: string };
    ErrorClass: new (...args: never[]) => Error;
    expectedMessage?: string;
  }> = [
    {
      error: { code: '42501', message: 'This share link is read-only.' },
      ErrorClass: CustomerPortalReadOnlyError,
    },
    {
      error: { code: '42501', message: 'This share link is invalid, expired, or has been revoked.' },
      ErrorClass: CustomerPortalAccessError,
      expectedMessage: '此分享链接无效、已过期或已被主办团队撤销。',
    },
    {
      error: { code: '42501', message: 'Any other permission denial' },
      ErrorClass: CustomerPortalAccessError,
      expectedMessage: '此分享链接无效、已过期或已被主办团队撤销。',
    },
    {
      error: { code: '40001', message: 'Version mismatch' },
      ErrorClass: CustomerPortalConflictError,
    },
    {
      error: { code: '23514', message: 'Task is locked' },
      ErrorClass: CustomerPortalLockedError,
    },
    {
      error: { code: '23P01', message: 'Joined booth overlap' },
      ErrorClass: CustomerPortalOverlapError,
    },
  ];

  for (const { error, ErrorClass, expectedMessage } of sqlCases) {
    const mock = createMockClient(() => ({ data: null, error }), { failOnAuthGetSession: true });
    await assert.rejects(
      addCustomerPortalDemand(mock.client, VALID_TOKEN, draft, OP_ID, controller.signal),
      (err: unknown) => err instanceof ErrorClass && (!expectedMessage || err.message === expectedMessage),
      `add failed to map ${error.code} (${error.message})`,
    );
    await assert.rejects(
      editCustomerPortalTask(mock.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '3', itemName: '改名' }, OP_ID, controller.signal),
      (err: unknown) => err instanceof ErrorClass && (!expectedMessage || err.message === expectedMessage),
      `edit failed to map ${error.code} (${error.message})`,
    );
    await assert.rejects(
      removeCustomerPortalTask(mock.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '3' }, OP_ID, controller.signal),
      (err: unknown) => err instanceof ErrorClass && (!expectedMessage || err.message === expectedMessage),
      `remove failed to map ${error.code} (${error.message})`,
    );
  }
});

test('anonymous portal RPCs enforce strict runtime validation and reject malformed or unsafe payloads', async () => {
  const controller = new AbortController();

  const malformedSnapshots: unknown[] = [
    null,
    {},
    // Read-only link must not receive catalog
    { ...makePortalSnapshot(), portal: { ...makePortalSnapshot().portal, accessMode: 'read_only', effectiveCanEdit: false } },
    // effectiveCanEdit mismatch when eventClosed is true
    { ...makePortalSnapshot(), portal: { ...makePortalSnapshot().portal, eventClosed: true, effectiveCanEdit: true } },
    // Structurally invalid externalImages entries still reject the snapshot
    { ...makePortalSnapshot(), tasks: [makePortalTask({ externalImages: [{ url: 123 as unknown as string, source: 'request' }] })] },
    { ...makePortalSnapshot(), tasks: [makePortalTask({ externalImages: [{ url: 'https://cdn.example.com/a.jpg', source: 'invalid' as 'request' }] })] },
    { ...makePortalSnapshot(), tasks: [{ ...makePortalTask(), externalImages: 'not-an-array' }] },
    // Unsafe boothInfoUrl
    { ...makePortalSnapshot(), tasks: [makePortalTask({ boothInfoUrl: 'javascript:alert(1)' })] },
    // Inconsistent lock state
    { ...makePortalSnapshot(), tasks: [makePortalTask({ locked: true, lockReason: null })] },
    { ...makePortalSnapshot(), tasks: [makePortalTask({ locked: false, lockReason: 'task_done' })] },
    // Duplicate task IDs
    { ...makePortalSnapshot(), tasks: [makePortalTask(), makePortalTask()] },
    // Bad tokenHint
    { ...makePortalSnapshot(), portal: { ...makePortalSnapshot().portal, tokenHint: 'ZZZZ' } },
  ];

  for (const badData of malformedSnapshots) {
    const mock = createMockClient(() => ({ data: badData, error: null }), { failOnAuthGetSession: true });
    await assert.rejects(loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, controller.signal));
  }

  // Non-conforming external image URLs (unsafe schemes, signed/credential URLs, reverse-proxy /media/storage/v1/...) are omitted cleanly without failing the snapshot
  const unsafeImageUrls = [
    'http://cdn.example.com/a.jpg',
    'javascript:alert(1)',
    'data:image/png;base64,AAA',
    `${TEAM_ID}/${EVENT_ID}/${TASK_ID_1}/private.jpg`,
    'https://user:pass@cdn.example.com/a.jpg',
    'https://@cdn.example.com/a.jpg',
    'https://proj.supabase.co/storage/v1/object/sign/stallrun-demand-images/a.jpg?token=abc',
    'https://proxy.example.com/object/sign/a.jpg',
    'https://proxy.example.com/media/storage/v1/object/public/bucket/a.jpg',
    'https://proj.supabase.co/storage/v1/object/authenticated/stallrun-demand-images/a.jpg',
    'https://proj.supabase.co/storage/v1/object/private-bucket/a.jpg',
    'https://s3.amazonaws.com/bucket/a.jpg?X-Amz-Signature=123',
    'https://storage.googleapis.com/bucket/a.jpg?X-Goog-Credential=abc',
    'https://cdn.example.com/a.jpg?sig=deadbeef',
    'https://cdn.example.com/a.jpg?key=secret123',
    'https://cdn.example.com/a.jpg?expires=1893456000',
    'https://cdn.example.com/a.jpg?apikey=sb_secret',
    'https://cdn.example.com/a.jpg?auth=bearer',
    'https://cdn.example.com/a.jpg?secret=xyz',
    'https://cdn.example.com/a.jpg?access_token=xyz',
    'https://cdn.example.com/a.jpg?signature=xyz',
  ];
  const safeImage = { url: 'https://cdn.example.com/kept.jpg?w=600', source: 'request' as const };
  const mixedImagesSnapshot = makePortalSnapshot({
    tasks: [
      makePortalTask({
        externalImages: [
          ...unsafeImageUrls.map((url, idx) => ({ url, source: (idx % 2 === 0 ? 'request' : 'booth') as 'request' | 'booth' })),
          safeImage,
        ],
      }),
    ],
  });
  const filteredMock = createMockClient(() => ({ data: mixedImagesSnapshot, error: null }), { failOnAuthGetSession: true });
  const filteredSnapshot = await loadCustomerPortalSnapshot(filteredMock.client, VALID_TOKEN, controller.signal);
  assert.deepEqual(filteredSnapshot.tasks[0].externalImages, [safeImage]);

  // Malformed add / edit / remove responses
  const badAdd = createMockClient(() => ({ data: { taskIds: [TASK_ID_1, TASK_ID_2], revision: '10' }, error: null }), { failOnAuthGetSession: true });
  await assert.rejects(addCustomerPortalDemand(badAdd.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1,
    priority: 'normal',
    items: [{ name: '单品', quantity: 1, referenceUnitPriceMinor: 500, maxUnitPriceMinor: null }],
  }, OP_ID, controller.signal));

  const badEdit = createMockClient(() => ({ data: { taskId: TASK_ID_2, taskVersion: '4', revision: '10' }, error: null }), { failOnAuthGetSession: true });
  await assert.rejects(editCustomerPortalTask(badEdit.client, VALID_TOKEN, {
    taskId: TASK_ID_1,
    expectedVersion: '3',
    quantityRequested: 2,
  }, OP_ID, controller.signal));

  const badRemove = createMockClient(() => ({ data: { taskId: TASK_ID_1, revision: 'not-a-number' }, error: null }), { failOnAuthGetSession: true });
  await assert.rejects(removeCustomerPortalTask(badRemove.client, VALID_TOKEN, {
    taskId: TASK_ID_1,
    expectedVersion: '3',
  }, OP_ID, controller.signal));
});

test('manager RPCs pin staff bearer auth, validate payloads, and map errors cleanly', async () => {
  const controller = new AbortController();
  const scopeBase = { teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };

  const linksPayload = {
    eventId: EVENT_ID,
    eventName: 'C109 冬季同人展',
    eventStatus: 'active',
    customers: [
      {
        customerId: CUSTOMER_ID,
        customerName: '小鸟游',
        sourceSystem: 'stallrun.task-entry',
        taskCount: 3,
        recordedCount: 1,
        activeLink: makeLinkSummary(),
      },
    ],
    links: [makeLinkSummary()],
    recentEvents: [
      {
        id: EVENT_AUDIT_ID,
        linkId: LINK_ID,
        customerId: CUSTOMER_ID,
        customerName: '小鸟游',
        eventKind: 'link_created',
        actorKind: 'manager',
        actorName: '领队',
        details: { accessMode: 'editable' },
        occurredAt: '2026-11-27T08:00:00Z',
      },
    ],
  };

  // List links
  const listFixture = createMockClient(() => ({ data: linksPayload, error: null }));
  const loaded = await loadCustomerPortalLinks({ client: listFixture.client, ...scopeBase }, controller.signal);
  assert.equal(loaded.customers.length, 1);
  assert.equal(loaded.customers[0].activeLink?.token, VALID_TOKEN);
  assert.equal(loaded.links[0].token, VALID_TOKEN);
  assert.equal(listFixture.calls[0].headers.authorization, 'Bearer staff-jwt-token');
  assert.deepEqual(listFixture.calls[0].args, { p_team_id: TEAM_ID, p_event_id: EVENT_ID });

  // Cross-event response rejected
  const wrongEvent = createMockClient(() => ({ data: { ...linksPayload, eventId: LINK_ID }, error: null }));
  await assert.rejects(loadCustomerPortalLinks({ client: wrongEvent.client, ...scopeBase }, controller.signal));

  // In-flight account change discards result
  const accountSwitch = createMockClient(() => ({ data: linksPayload, error: null }));
  accountSwitch.state.beforeResponse = () => { accountSwitch.state.userId = OTHER_USER_ID; };
  await assert.rejects(loadCustomerPortalLinks({ client: accountSwitch.client, ...scopeBase }, controller.signal), /登录账号已变化/);

  // Create link: first call vs rotation CAS params vs idempotent duplicate replay
  const createFixture = createMockClient(() => ({
    data: { link: makeLinkSummary(), token: VALID_TOKEN, duplicate: false },
    error: null,
  }));
  const created = await createCustomerPortalLink(
    { client: createFixture.client, ...scopeBase },
    { customerId: CUSTOMER_ID, accessMode: 'editable', expiresAt: '2026-12-31T15:00:00Z', rotate: false },
    OP_ID,
    controller.signal,
  );
  assert.equal(created.duplicate, false);
  assert.equal(created.token, VALID_TOKEN);
  assert.equal(created.link.token, VALID_TOKEN);
  assert.equal(createFixture.calls[0].args.p_expected_link_id, null);
  assert.equal(createFixture.calls[0].args.p_expected_revision, null);

  const rotateFixture = createMockClient(() => ({
    data: { link: makeLinkSummary({ revision: 2 }), token: VALID_TOKEN, duplicate: false },
    error: null,
  }));
  await createCustomerPortalLink(
    { client: rotateFixture.client, ...scopeBase },
    {
      customerId: CUSTOMER_ID,
      accessMode: 'editable',
      rotate: true,
      expectedLinkId: LINK_ID,
      expectedRevision: 1,
    },
    OP_ID,
    controller.signal,
  );
  assert.equal(rotateFixture.calls[0].args.p_rotate, true);
  assert.equal(rotateFixture.calls[0].args.p_expected_link_id, LINK_ID);
  assert.equal(rotateFixture.calls[0].args.p_expected_revision, 1);

  // Invalid expectedLinkId / expectedRevision rejected before dispatch
  await assert.rejects(createCustomerPortalLink(
    { client: rotateFixture.client, ...scopeBase },
    { customerId: CUSTOMER_ID, accessMode: 'editable', rotate: true, expectedLinkId: 'not-a-uuid', expectedRevision: 1 },
    OP_ID,
    controller.signal,
  ));
  await assert.rejects(createCustomerPortalLink(
    { client: rotateFixture.client, ...scopeBase },
    { customerId: CUSTOMER_ID, accessMode: 'editable', rotate: true, expectedLinkId: LINK_ID, expectedRevision: 0 },
    OP_ID,
    controller.signal,
  ));
  assert.equal(rotateFixture.calls.length, 1);

  // Create link SQL error mapping: 40001 rotation conflict + distinct 23505 duplicate customer name vs active link
  const rotateConflict = createMockClient(() => ({ data: null, error: { code: '40001', message: 'Link revision changed.' } }));
  await assert.rejects(
    createCustomerPortalLink(
      { client: rotateConflict.client, ...scopeBase },
      { customerId: CUSTOMER_ID, accessMode: 'editable', rotate: true, expectedLinkId: LINK_ID, expectedRevision: 1 },
      OP_ID,
      controller.signal,
    ),
    (err: unknown) => err instanceof CustomerPortalConflictError && err.message === '分享链接状态已变更，请刷新后重试。',
  );

  const duplicateCustomerName = createMockClient(() => ({
    data: null,
    error: { code: '23505', message: 'A customer with this name already exists. Select the customer from the list.' },
  }));
  await assert.rejects(
    createCustomerPortalLink(
      { client: duplicateCustomerName.client, ...scopeBase },
      { customerName: '小鸟游', accessMode: 'read_only' },
      OP_ID,
      controller.signal,
    ),
    (err: unknown) => err instanceof Error && err.message === '已存在同名客户，请从现有客户列表中选择。',
  );

  const activeLinkExists = createMockClient(() => ({
    data: null,
    error: { code: '23505', message: 'An active share link already exists for this customer.' },
  }));
  await assert.rejects(
    createCustomerPortalLink(
      { client: activeLinkExists.client, ...scopeBase },
      { customerId: CUSTOMER_ID, accessMode: 'read_only' },
      OP_ID,
      controller.signal,
    ),
    (err: unknown) => err instanceof Error && err.message.includes('已有生效中的分享链接') && !err.message.includes('同名客户'),
  );

  const replayFixture = createMockClient(() => ({
    data: { link: makeLinkSummary(), token: null, duplicate: true },
    error: null,
  }));
  const replayed = await createCustomerPortalLink(
    { client: replayFixture.client, ...scopeBase },
    { customerId: CUSTOMER_ID, accessMode: 'editable' },
    OP_ID,
    controller.signal,
  );
  assert.equal(replayed.duplicate, true);
  assert.equal(replayed.token, null);
  assert.equal(replayed.link.token, VALID_TOKEN);

  // Reject inconsistent create response (duplicate=true with leaked token)
  const badReplay = createMockClient(() => ({
    data: { link: makeLinkSummary(), token: VALID_TOKEN, duplicate: true },
    error: null,
  }));
  await assert.rejects(createCustomerPortalLink(
    { client: badReplay.client, ...scopeBase },
    { customerId: CUSTOMER_ID, accessMode: 'editable' },
    OP_ID,
    controller.signal,
  ));

  // Reject missing customerId & customerName before dispatch
  await assert.rejects(createCustomerPortalLink(
    { client: createFixture.client, ...scopeBase },
    { accessMode: 'read_only' },
    OP_ID,
    controller.signal,
  ));
  assert.equal(createFixture.calls.length, 1);

  // Update & revoke link + error mapping
  const updateFixture = createMockClient(() => ({
    data: { link: makeLinkSummary({ accessMode: 'read_only', revision: 2 }) },
    error: null,
  }));
  const updated = await updateCustomerPortalLink(
    { client: updateFixture.client, ...scopeBase },
    { linkId: LINK_ID, expectedRevision: 1, accessMode: 'read_only', expiresAt: null },
    OP_ID,
    controller.signal,
  );
  assert.equal(updated.accessMode, 'read_only');
  assert.equal(updated.revision, 2);

  const revokeFixture = createMockClient(() => ({
    data: { link: makeLinkSummary({ status: 'revoked', revokedAt: '2026-11-27T09:00:00Z', revision: 3 }) },
    error: null,
  }));
  const revoked = await revokeCustomerPortalLink(
    { client: revokeFixture.client, ...scopeBase },
    { linkId: LINK_ID, expectedRevision: 2 },
    OP_ID,
    controller.signal,
  );
  assert.equal(revoked.status, 'revoked');

  const conflictUpdate = createMockClient(() => ({ data: null, error: { code: '40001' } }));
  await assert.rejects(
    updateCustomerPortalLink({ client: conflictUpdate.client, ...scopeBase }, { linkId: LINK_ID, expectedRevision: 1, accessMode: 'editable', expiresAt: null }, OP_ID, controller.signal),
    CustomerPortalConflictError,
  );

  const lockedRevoke = createMockClient(() => ({ data: null, error: { code: '23514' } }));
  await assert.rejects(
    revokeCustomerPortalLink({ client: lockedRevoke.client, ...scopeBase }, { linkId: LINK_ID, expectedRevision: 1 }, OP_ID, controller.signal),
    CustomerPortalLockedError,
  );
});

test('manager lists validate reversible, legacy, and revoked link summaries', async () => {
  const signal = new AbortController().signal;
  function list(summary: unknown) {
    const { client } = createMockClient(() => ({
      data: { eventId: EVENT_ID, eventName: 'Test event', eventStatus: 'active', customers: [], links: [summary], recentEvents: [] },
      error: null,
    }));
    return loadCustomerPortalLinks({ client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID }, signal);
  }
  const revoked = makeLinkSummary({ status: 'revoked', revokedAt: '2026-11-27T09:00:00Z' });
  const legacy = makeLinkSummary({ token: null });
  assert.deepEqual((await list({ ...makeLinkSummary(), token: undefined })).links, [legacy]);
  for (const summary of [
    makeLinkSummary(), makeLinkSummary({ status: 'expired' }), makeLinkSummary({ token: null }),
    makeLinkSummary({ status: 'expired', token: null }), revoked,
  ]) {
    assert.deepEqual((await list(summary)).links, [summary]);
  }
  for (const summary of [
    makeLinkSummary({ token: '' }), { ...makeLinkSummary(), token: 123 }, makeLinkSummary({ token: UPPER_TOKEN }),
    makeLinkSummary({ token: VALID_TOKEN.slice(1) }), makeLinkSummary({ token: 'z'.repeat(60) + 'cdef' }),
    { ...revoked, token: VALID_TOKEN }, makeLinkSummary({ tokenHint: 'abcd' }),
  ]) {
    await assert.rejects(list(summary), /分享链接列表资料无法识别/);
  }
});

test('create checks the full token and hint, and accepts null nested tokens in legacy responses', async () => {
  function create(link: CustomerPortalLinkSummary, token: string | null, duplicate: boolean) {
    const { client } = createMockClient(() => ({ data: { link, token, duplicate }, error: null }));
    return createCustomerPortalLink({ client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID },
      { customerId: CUSTOMER_ID, accessMode: 'editable' }, OP_ID, new AbortController().signal);
  }
  const legacy = makeLinkSummary({ token: null });
  assert.deepEqual(await create(legacy, null, true), { link: legacy, token: null, duplicate: true });
  assert.deepEqual(await create(legacy, VALID_TOKEN, false), { link: legacy, token: VALID_TOKEN, duplicate: false });
  for (const token of [null, UPPER_TOKEN, VALID_TOKEN.slice(1), 'f'.repeat(64)]) {
    await assert.rejects(create(legacy, token, false), /分享链接生成结果无法核对/);
  }
  await assert.rejects(create(makeLinkSummary(), 'f'.repeat(60) + 'cdef', false), /分享链接生成结果无法核对/);
});

test('create and update distinguish temporary orders from invalid settings', async () => {
  const signal = new AbortController().signal;
  const temporary = 'Temporary field additions cannot use share links.';
  const generic = '请核对客户信息、权限模式及有效期设置（有效期须晚于当前时间）。';
  for (const [code, message, expected] of [
    ['22023', '  ' + temporary + '  ', '现场临时追加记录不支持生成或修改客户分享链接。'],
    ['22023', 'Choose a valid access mode and future expiry.', generic],
    ['22P02', temporary, generic], ['22003', temporary, generic],
  ]) {
    const { client } = createMockClient(() => ({ data: null, error: { code, message } }));
    const scope = { client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };
    await assert.rejects(createCustomerPortalLink(scope, { customerId: CUSTOMER_ID, accessMode: 'editable' }, OP_ID, signal),
      { message: expected });
    await assert.rejects(updateCustomerPortalLink(scope, { linkId: LINK_ID, expectedRevision: 1, accessMode: 'editable' }, OP_ID, signal),
      { message: expected });
  }
});
