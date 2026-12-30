import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  updateCustomerPortalBoothPriority,
  addCustomerPortalDemand,
  CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET,
  CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION,
  CustomerPortalQuotaError,
  createCustomerPortalDemandImageDraft,
  isCustomerPortalDemandImagePath,
  isSafePortalSignedImageUrl,
  sameCustomerPortalDemandImages,
  uploadCustomerPortalDemandImage,
  signCustomerPortalDemandImages,
  discardCustomerPortalDemandImages,
  buildCustomerPortalUrl,
  createCustomerPortalLink,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  CUSTOMER_PORTAL_NOTICE_ACK_PREFIX,
  CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET,
  createCustomerPortalNoticeImageDraft,
  deleteCustomerPortalNoticeImages,
  resolveCustomerPortalNoticeImageUrl,
  uploadCustomerPortalNoticeImage,
  CustomerPortalPolicyError,
  updateCustomerPortalEventSettings,
  saveCustomerPortalProfile,
  deleteCustomerPortalProfile,
  sameCustomerPortalFieldPolicy,
  sameCustomerPortalNotice,
  summarizePortalFieldPolicy,
  readPortalNoticeAck,
  writePortalNoticeAck,
  shouldShowPortalNotice,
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
    fieldPolicyOverride: null,
    effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    noticeOverride: null,
    effectiveNotice: null,
    allowRealtimeImportOverride: null,
    effectiveAllowRealtimeImport: true,
    cutoffLocked: false,
    effectiveCutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    chatPermissions: [],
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
    demandImages: [],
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
    priorityLocked: overrides.locked ?? false,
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
      supportsBoothPriority: true, priorityMode: 'three_tier', allowedPriorities: ['high', 'normal', 'low'],
      linkId: LINK_ID,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: null,
      allowRealtimeImport: true,
      cutoffLocked: false,
      showProductQuickPresets: true,
      productQuickPresets: [],
      writeLockReason: null,
      hasValidCustomerName: true,
      chatRooms: [],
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

  const shortHash = `#p/${Buffer.from(VALID_TOKEN, 'hex').toString('base64url')}`;
  assert.equal(formatCustomerPortalHash(VALID_TOKEN), shortHash);
  assert.equal(formatCustomerPortalHash(UPPER_TOKEN), shortHash);
  assert.equal(parseCustomerPortalHash(shortHash), VALID_TOKEN);
  for (const badToken of ['', 'abc', VALID_TOKEN.slice(0, 63), `${VALID_TOKEN}a`, '<img src=x onerror=alert(1)>']) {
    assert.throws(() => formatCustomerPortalHash(badToken));
  }

  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc', '/', VALID_TOKEN),
    `https://s.bbeday.cc/${shortHash}`,
  );
  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc/', '', UPPER_TOKEN),
    `https://s.bbeday.cc/${shortHash}`,
  );
  assert.equal(
    buildCustomerPortalUrl('https://s.bbeday.cc', '/event/portal', VALID_TOKEN),
    `https://s.bbeday.cc/event/portal${shortHash}`,
  );
  assert.equal(
    buildCustomerPortalUrl('http://127.0.0.1:5173', '/', VALID_TOKEN),
    `http://127.0.0.1:5173/${shortHash}`,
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
    'cutoff_locked',
    'realtime_import_disabled',
    'day_frozen',
    'task_done',
    'purchase_recorded',
    'provisional_marked',
    'pending_allocation',
    'settlement_transfer_locked',
    'out_of_portal_scope',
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
    'chat_permissions_updated',
    'chat_message_sent',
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
  assert.deepEqual(snapshotFixture.calls[0].args, { p_token: VALID_TOKEN, p_catalog_mode: 'sparse' });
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
      error: { code: 'PT409', message: 'Version mismatch' },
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

test('portal task snapshots distinguish batch priority locks and fall back to the legacy task lock', async () => {
  for (const [locked, priorityLocked, expected] of [
    [true, undefined, true], [false, undefined, false], [false, true, true], [false, false, false],
  ] as const) {
    const task = makePortalTask({ locked, lockReason: locked ? 'task_done' : null });
    const data = { ...makePortalSnapshot(), tasks: [{ ...task, priorityLocked }] };
    const mock = createMockClient(() => ({ data, error: null }), { failOnAuthGetSession: true });
    const snapshot = await loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, new AbortController().signal);
    assert.equal(snapshot.tasks[0].locked, locked);
    assert.equal(snapshot.tasks[0].priorityLocked, expected);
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
    { ...makePortalSnapshot(), tasks: [{ ...makePortalTask(), priorityLocked: null }] },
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

  // Create link SQL error mapping: PT409 rotation conflict + distinct 23505 duplicate customer name vs active link
  const rotateConflict = createMockClient(() => ({ data: null, error: { code: 'PT409', message: 'Link revision changed.' } }));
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

  const conflictUpdate = createMockClient(() => ({ data: null, error: { code: 'PT409' } }));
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

const policy = DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
const customPolicy = { ...policy, allowRemove: false, priority: 'hidden', note: 'required' } as const;
const imagePath = `${TEAM_ID}/${EVENT_ID}/${USER_ID}/${OP_ID}.png`;
const noticeInput = { images: [] as string[], enabled: true, title: '活动公告', body: '第一行\n第二行' };
const noticeConfig = { ...noticeInput, version: 1 };
const activeNotice = { images: [] as string[], title: noticeInput.title, body: noticeInput.body, version: 1, contentHash: 'a'.repeat(64) };
const staffIds = { teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };
const signal = new AbortController().signal;
const profile = {
  profileId: CUSTOMER_ID, name: '默认模板', description: '', isDefault: true, accessMode: 'editable' as const,
  defaultExpiryDays: null, allowRealtimeImport: true, cutoffLocked: false, showProductQuickPresets: true,
  fieldPolicy: customPolicy, notice: noticeConfig, revision: 1, updatedAt: '2026-11-28T12:00:00Z',
};
const eventSettings = {
  configured: true, revision: 1, defaultAccessMode: 'read_only' as const, defaultExpiryDays: 30,
  allowRealtimeImport: true, cutoffLocked: false, showProductQuickPresets: true,
  fieldPolicy: customPolicy, notice: noticeConfig, sourceProfileId: profile.profileId,
  sourceProfileName: profile.name, updatedAt: profile.updatedAt,
};
const emptySettings = {
  configured: false, revision: 0, defaultAccessMode: 'read_only', defaultExpiryDays: 30,
  allowRealtimeImport: true, cutoffLocked: false, showProductQuickPresets: true,
  fieldPolicy: policy, notice: { enabled: false, title: '', body: '', images: [], version: 0 },
  sourceProfileId: null, sourceProfileName: null, updatedAt: null,
};
function listPortalRows(extra: Record<string, unknown>) {
  const data = { eventId: EVENT_ID, eventName: '活动', eventStatus: 'active', links: [], customers: [], recentEvents: [], ...extra };
  const { client } = createMockClient(() => ({ data, error: null }));
  return loadCustomerPortalLinks({ ...staffIds, client }, signal);
}
function readPortalSnapshot(portal: Record<string, unknown>, catalog: CustomerPortalCatalog | null = null) {
  const data = { ...makePortalSnapshot(), catalog, portal: { ...makePortalSnapshot().portal, ...portal } };
  const { client } = createMockClient(() => ({ data, error: null }), { failOnAuthGetSession: true });
  return loadCustomerPortalSnapshot(client, VALID_TOKEN, signal);
}

test('legacy responses and receipts expose the unconfigured defaults, while configured responses preserve overrides and drafts', async () => {
  const legacy = { ...makeLinkSummary(), effectiveFieldPolicy: undefined, fieldPolicyOverride: undefined, effectiveNotice: undefined, noticeOverride: undefined };
  const list = await listPortalRows({ links: [legacy] });
  assert.deepEqual(list.eventSettings, emptySettings);
  assert.equal(list.isTeamMember, false);
  assert.deepEqual(list.profiles, []);
  assert.deepEqual(list.links, [makeLinkSummary()]);
  const replayClient = createMockClient(() => ({ data: { duplicate: true, token: null, link: legacy }, error: null })).client;
  assert.deepEqual((await createCustomerPortalLink({ ...staffIds, client: replayClient },
    { accessMode: 'editable', customerId: CUSTOMER_ID }, OP_ID, signal)).link, makeLinkSummary());
  const old = await readPortalSnapshot({ fieldPolicy: undefined, notice: undefined, allowedPriorities: undefined, priorityMode: undefined });
  assert.deepEqual(old.portal.fieldPolicy, policy);
  assert.equal(old.portal.notice, null);

  const link = makeLinkSummary({ fieldPolicyOverride: customPolicy, effectiveFieldPolicy: customPolicy,
    noticeOverride: { ...noticeConfig, enabled: false, version: 4 } });
  const current = await listPortalRows({ links: [link], isTeamMember: false, profiles: [profile], eventSettings });
  assert.deepEqual(current.links[0], link);
  assert.deepEqual(current.profiles, [profile]);
  assert.deepEqual(current.eventSettings, eventSettings);
  const fresh = await readPortalSnapshot({ fieldPolicy: customPolicy, notice: activeNotice, allowedPriorities: undefined });
  assert.deepEqual(fresh.portal.fieldPolicy, customPolicy);
  assert.deepEqual(fresh.portal.notice, activeNotice);
  assert.deepEqual((await listPortalRows({ links: [makeLinkSummary({ noticeOverride: noticeConfig, effectiveNotice: activeNotice })] }))
    .links[0].effectiveNotice, activeNotice);
});

test('present malformed settings, profiles, policies, notices and incompatible projections fail decoding', async () => {
  for (const extra of [
    { isTeamMember: null },
    { profiles: null }, { isTeamMember: true, profiles: [profile, profile] },
    ...[{ revision: 0 }, { notice: { ...noticeConfig, version: 2 } }, { defaultExpiryDays: 0 }, { description: 5 },
      { profileId: 'bad' }, { fieldPolicy: {} }, { isDefault: 1 }, { updatedAt: null }].map(overrides =>
      ({ isTeamMember: true, profiles: [{ ...profile, ...overrides }] })),
    { eventSettings: null }, ...[{ revision: 0 }, { configured: 'true' }, { defaultExpiryDays: -1 }, { defaultExpiryDays: 365.5 },
      { defaultExpiryDays: 366 }, { sourceProfileName: null }, { sourceProfileId: 'bad' }, { sourceProfileName: '　' },
      { notice: { ...noticeConfig, version: 0 } }, { updatedAt: null }, { fieldPolicy: null }].map(overrides =>
      ({ eventSettings: { ...eventSettings, ...overrides } })),
    { eventSettings: { ...emptySettings, defaultAccessMode: 'editable' } },
    ...[{ fieldPolicyOverride: {} }, { effectiveFieldPolicy: null }, { noticeOverride: false }, { effectiveNotice: {} },
      { noticeOverride: { ...noticeConfig, enabled: false }, effectiveNotice: activeNotice },
      { noticeOverride: noticeConfig, effectiveNotice: null }, { fieldPolicyOverride: customPolicy, effectiveFieldPolicy: policy }].map(overrides =>
      ({ links: [{ ...makeLinkSummary(), ...overrides }] })),
  ]) await assert.rejects(listPortalRows(extra), /分享链接列表资料无法识别/);
  for (const value of [null, {}, [], { ...policy, allowAdd: 1 }, { ...policy, allowRemove: null },
    { ...policy, extra: true }, { ...policy, note: 'readonly' }]) {
    await assert.rejects(readPortalSnapshot({ fieldPolicy: value }));
  }
  for (const value of [false, { ...activeNotice, contentHash: 'a'.repeat(63) }, { ...activeNotice, contentHash: 'A'.repeat(64) },
    { ...activeNotice, version: 0 }, { ...activeNotice, version: 1.5 }, { ...activeNotice, title: '\tx' },
    { ...activeNotice, title: 'x'.repeat(121) }, { ...activeNotice, body: '　' }, { ...activeNotice, body: 'x'.repeat(4001) },
    { ...activeNotice, body: 'a\u0085b' }, { ...activeNotice, draft: 'private text' }]) {
    await assert.rejects(readPortalSnapshot({ notice: value }));
  }
  await assert.rejects(readPortalSnapshot({ fieldPolicy: { ...policy, allowAdd: false } }, makePortalCatalog()));
});

test('activity profile and event settings mutations pin staff identity and encode CAS, nullable expiry and notice inputs', async () => {
  const archived = { profileId: profile.profileId, archivedAt: profile.updatedAt };
  const mock = createMockClient(name => ({ error: null, data: {
    update_customer_portal_event_settings: { eventSettings }, save_customer_portal_profile: { profile }, delete_customer_portal_profile: archived,
  }[name] }));
  const scope = { ...staffIds, client: mock.client };
  const settingsInput = { expectedRevision: 0, defaultAccessMode: 'read_only' as const, defaultExpiryDays: 30,
    fieldPolicy: customPolicy, notice: noticeInput, sourceProfileId: profile.profileId };
  const profileInput = { name: '　默认模板　', isDefault: true, accessMode: 'editable' as const, defaultExpiryDays: null,
    fieldPolicy: customPolicy, notice: noticeConfig };
  assert.deepEqual(await updateCustomerPortalEventSettings(scope, settingsInput, OP_ID, signal), eventSettings);
  assert.deepEqual(await saveCustomerPortalProfile(scope, profileInput, OP_ID, signal), profile);
  assert.deepEqual(await deleteCustomerPortalProfile(scope, { profileId: profile.profileId, expectedRevision: 1 }, OP_ID, signal), archived);
  assert.deepEqual(mock.calls.map(call => call.args), [
    { p_team_id: TEAM_ID, p_event_id: EVENT_ID, p_operation_id: OP_ID, p_expected_revision: 0,
      p_settings: { defaultAccessMode: 'read_only', defaultExpiryDays: 30, sourceProfileId: profile.profileId, fieldPolicy: customPolicy, notice: noticeInput } },
    { p_team_id: TEAM_ID, p_event_id: EVENT_ID, p_operation_id: OP_ID, p_profile_id: null, p_expected_revision: null,
      p_payload: { name: profile.name, description: '', isDefault: true, accessMode: 'editable', defaultExpiryDays: null, fieldPolicy: customPolicy, notice: noticeInput } },
    { p_team_id: TEAM_ID, p_event_id: EVENT_ID, p_operation_id: OP_ID, p_profile_id: profile.profileId, p_expected_revision: 1 },
  ]);
  assert.ok(mock.calls.every(call => call.headers.authorization === 'Bearer staff-jwt-token'));
  assert.equal(mock.state.authCalls, 6);
  const updateMock = createMockClient(() => ({ data: { profile: { ...profile, revision: 2 } }, error: null }));
  await saveCustomerPortalProfile({ ...scope, client: updateMock.client }, { ...profileInput, profileId: profile.profileId, expectedRevision: 1 }, OP_ID, signal);
  assert.equal(updateMock.calls[0].args.p_profile_id, profile.profileId);
  assert.equal(updateMock.calls[0].args.p_expected_revision, 1);
  for (const invalid of [{ name: '\tx' }, { name: '　' }, { name: 'a'.repeat(81) }, { description: 'x\u000b' }, { description: 'x'.repeat(301) },
    { expectedRevision: 0 }, { profileId: profile.profileId }, { profileId: 'invalid', expectedRevision: 2 },
    { defaultExpiryDays: 366 }, { notice: { ...noticeInput, title: '\nx' } }, { notice: { ...noticeInput, body: '\u0085x' } }]) {
    await assert.rejects(saveCustomerPortalProfile(scope, { ...profileInput, ...invalid }, OP_ID, signal));
  }
  for (const invalid of [{ expectedRevision: -1 }, { defaultExpiryDays: 0 }, { sourceProfileId: 'bad' }, { notice: { ...noticeInput, body: '　' } }]) {
    await assert.rejects(updateCustomerPortalEventSettings(scope, { ...settingsInput, ...invalid }, OP_ID, signal));
  }
  await assert.rejects(deleteCustomerPortalProfile(scope, { profileId: profile.profileId, expectedRevision: 0 }, OP_ID, signal));
  assert.equal(mock.calls.length, 3);
  for (const data of [{ profileId: LINK_ID, archivedAt: profile.updatedAt }, { profileId: profile.profileId, archivedAt: 'bad' }]) {
    const { client } = createMockClient(() => ({ data, error: null }));
    await assert.rejects(deleteCustomerPortalProfile({ ...scope, client }, { profileId: profile.profileId, expectedRevision: 1 }, OP_ID, signal));
  }
  mock.state.beforeResponse = () => { mock.state.userId = OTHER_USER_ID; };
  await assert.rejects(updateCustomerPortalEventSettings(scope, settingsInput, OP_ID, signal), /登录账号已变化/);
});

test('event settings omit an undefined source profile and send null for an explicit unlink', async () => {
  const mock = createMockClient(() => ({ data: { eventSettings }, error: null }));
  const scope = { ...staffIds, client: mock.client };
  const input = { expectedRevision: 0, defaultAccessMode: 'editable' as const, defaultExpiryDays: null,
    fieldPolicy: customPolicy, notice: noticeInput };
  await updateCustomerPortalEventSettings(scope, { ...input, sourceProfileId: undefined }, OP_ID, signal);
  await updateCustomerPortalEventSettings(scope, { ...input, sourceProfileId: null }, OP_ID, signal);
  const expected = { defaultAccessMode: 'editable', defaultExpiryDays: null, fieldPolicy: customPolicy, notice: noticeInput };
  assert.deepEqual(mock.calls[0].args.p_settings, expected);
  assert.deepEqual(mock.calls[1].args.p_settings, { ...expected, sourceProfileId: null });
});

test('link RPCs retain legacy arity and send only valid custom or inheritance overrides', async () => {
  const mock = createMockClient(() => ({ data: { link: makeLinkSummary(), token: VALID_TOKEN, duplicate: false }, error: null }));
  const scope = { ...staffIds, client: mock.client };
  const create = { customerId: CUSTOMER_ID, accessMode: 'editable' as const };
  const update = { linkId: LINK_ID, expectedRevision: 1, accessMode: 'editable' as const };
  await createCustomerPortalLink(scope, { ...create, fieldPolicyOverride: null, noticeOverride: null }, OP_ID, signal);
  await updateCustomerPortalLink(scope, update, OP_ID, signal);
  assert.equal(Object.keys(mock.calls[0].args).length, 10);
  assert.equal(Object.keys(mock.calls[1].args).length, 7);
  await createCustomerPortalLink(scope, { ...create, fieldPolicyOverride: customPolicy, noticeOverride: noticeInput }, OP_ID, signal);
  assert.deepEqual(mock.calls[2].args.p_field_policy_override, customPolicy);
  assert.deepEqual(mock.calls[2].args.p_notice_override, noticeInput);
  await updateCustomerPortalLink(scope, { ...update, policyMode: 'inherit', noticeMode: 'custom', noticeOverride: noticeInput }, OP_ID, signal);
  await updateCustomerPortalLink(scope, { ...update, policyMode: 'custom', fieldPolicyOverride: customPolicy }, OP_ID, signal);
  assert.deepEqual(mock.calls[3].args, { ...mock.calls[1].args, p_policy_mode: 'inherit', p_field_policy_override: null, p_notice_mode: 'custom', p_notice_override: noticeInput });
  assert.deepEqual(mock.calls[4].args, { ...mock.calls[1].args, p_policy_mode: 'custom', p_field_policy_override: customPolicy, p_notice_mode: 'keep', p_notice_override: null });
  for (const overrides of [{ policyMode: 'custom' }, { noticeMode: 'custom' }, { policyMode: 'keep', fieldPolicyOverride: customPolicy },
    { noticeMode: 'inherit', noticeOverride: noticeInput }, { policyMode: 'invalid' }, { noticeMode: null }]) {
    await assert.rejects(updateCustomerPortalLink(scope, { ...update, ...overrides } as typeof update, OP_ID, signal));
  }
  await assert.rejects(createCustomerPortalLink(scope, { ...create, noticeOverride: { ...noticeInput, title: '　' } }, OP_ID, signal));
  await assert.rejects(createCustomerPortalLink(scope, { ...create, fieldPolicyOverride: { ...policy, allowAdd: null } as unknown as typeof policy }, OP_ID, signal));
  assert.equal(mock.calls.length, 5);
  for (const overrides of [{}, { fieldPolicyOverride: null, noticeOverride: null }]) {
    await updateCustomerPortalLink(scope, { ...update, policyMode: 'keep', noticeMode: 'keep', ...overrides }, OP_ID, signal);
    assert.deepEqual(mock.calls.at(-1)?.args, mock.calls[1].args);
  }
});

test('anonymous adds omit undefined policy fields and preserve explicit zero and null prices', async () => {
  const mock = createMockClient(() => ({ data: { taskIds: [TASK_ID_1, TASK_ID_2], revision: '4' }, error: null }), { failOnAuthGetSession: true });
  await addCustomerPortalDemand(mock.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1, priority: undefined, items: [
      { taskId: TASK_ID_1, name: 'A', quantity: 1, maxUnitPriceMinor: null },
      { taskId: TASK_ID_2, name: 'B', quantity: 2, referenceUnitPriceMinor: 0, maxUnitPriceMinor: undefined },
    ],
  }, OP_ID, signal);
  assert.deepEqual(mock.calls[0].args.p_command, { boothId: BOOTH_ID_1, items: [
    { taskId: TASK_ID_1, name: 'A', quantity: 1, maxUnitPriceMinor: null },
    { taskId: TASK_ID_2, name: 'B', quantity: 2, referenceUnitPriceMinor: 0 },
  ] });
});

test('anonymous policy errors preserve the locked error superclass and translate each field precisely', async () => {
  const cases = [
    ['23514', 'Adding new demands is disabled for this share link.', '当前分享链接未开放新增需求，请刷新页面核对最新权限。'],
    ['23514', 'Removing demands is disabled for this share link.', '当前分享链接未开放撤回需求，请刷新页面核对最新权限。'],
  ];
  for (const [key, label] of Object.entries({ referenceUnitPriceMinor: '参考单价', maxUnitPriceMinor: '单价上限', priority: '优先级', note: '备注' })) {
    cases.push(['23514', `Field "${key}" is disabled for this share link.`, `当前分享链接已关闭「${label}」填写，请刷新页面后重试。`],
      ['22023', `Field "${key}" is required for this share link.`, `请填写必填项「${label}」。`]);
  }
  for (const [code, message, translation] of cases) {
    const mock = createMockClient(() => ({ data: null, error: { code, message } }), { failOnAuthGetSession: true });
    const checkPolicyError = (e: unknown) => {
      assert.ok(e instanceof CustomerPortalPolicyError);
      assert.ok(e instanceof CustomerPortalLockedError);
      assert.equal(e.name, 'CustomerPortalPolicyError');
      assert.equal(e.message, translation);
      return true;
    };
    await assert.rejects(addCustomerPortalDemand(mock.client, VALID_TOKEN,
      { boothId: BOOTH_ID_1, items: [{ name: 'Item', quantity: 1 }] }, OP_ID, signal), checkPolicyError);
    if (code === '22023') {
      const edit = createMockClient(() => ({ data: null, error: { code, message: '  ' + message + '\n' } }), { failOnAuthGetSession: true });
      await assert.rejects(editCustomerPortalTask(edit.client, VALID_TOKEN,
        { taskId: TASK_ID_1, expectedVersion: '1', quantityRequested: 2 }, OP_ID, signal), checkPolicyError);
    }
  }
});

test('policy summaries include all six choices and notice equality ignores revision metadata', () => {
  assert.ok(Object.isFrozen(policy));
  assert.deepEqual(policy, { allowAdd: true, allowRemove: true, referenceUnitPriceMinor: 'optional', maxUnitPriceMinor: 'optional', priority: 'optional', note: 'optional' });
  assert.equal(sameCustomerPortalFieldPolicy(policy, { ...policy }), true);
  assert.equal(sameCustomerPortalFieldPolicy(undefined, null), true);
  assert.equal(sameCustomerPortalFieldPolicy(null, policy), false);
  for (const different of [
    { ...policy, allowAdd: false }, { ...policy, allowRemove: false },
    ...(['referenceUnitPriceMinor', 'maxUnitPriceMinor', 'priority', 'note'] as const).map(key => ({ ...policy, [key]: 'hidden' })),
  ]) assert.equal(sameCustomerPortalFieldPolicy(policy, different), false);
  const summary = summarizePortalFieldPolicy(customPolicy);
  for (const label of ['允许新增', '禁止撤回', '参考单价选填', '单价上限选填', '优先级隐藏', '备注必填']) assert.ok(summary.includes(label));
  assert.equal(sameCustomerPortalNotice(null, undefined), true);
  assert.equal(sameCustomerPortalNotice(null, noticeInput), false);
  assert.equal(sameCustomerPortalNotice(noticeInput, { ...noticeConfig, version: 9 }), true);
  for (const change of [{ enabled: false }, { title: 'New' }, { body: 'New' }]) {
    assert.equal(sameCustomerPortalNotice(noticeConfig, { ...noticeConfig, ...change }), false);
  }
});

test('notice image galleries accept image-only notices, preserve order and default older notices to empty arrays', async () => {
  const second = imagePath.replace('.png', '.webp');
  const images = [imagePath, second];
  const updated = { ...activeNotice, body: '', images };
  assert.deepEqual((await readPortalSnapshot({ notice: updated })).portal.notice, updated);
  assert.deepEqual((await readPortalSnapshot({ notice: { ...activeNotice, images: undefined } })).portal.notice?.images, []);
  assert.equal(sameCustomerPortalNotice({ ...noticeInput, images }, { ...noticeInput, images: [...images].reverse() }), false);
  assert.equal(sameCustomerPortalNotice({ ...noticeInput, images }, { ...noticeInput, images: [...images] }), true);
  const invalidPaths = [imagePath + '/x', imagePath.replace('.png', '.PNG'), imagePath.replace('.png', '.svg'),
    imagePath.replace(USER_ID, '-'.repeat(36)), imagePath.replace('/' + USER_ID, '/../' + USER_ID)];
  for (const invalid of [null, 'x', [4], [imagePath, imagePath], ...invalidPaths.map(p => [p]),
    Array.from({ length: 7 }, (_, i) => imagePath.replace(OP_ID, OP_ID.slice(0, -1) + i))]) {
    await assert.rejects(readPortalSnapshot({ notice: { ...updated, images: invalid } }));
  }
  for (const path of invalidPaths) assert.equal(resolveCustomerPortalNoticeImageUrl(null, path), null);
});

test('public notice URLs only allow safe HTTPS images or the configured HTTP loopback origin', () => {
  const suffix = '/storage/v1/object/public/' + CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET + '/' + imagePath;
  function resolve(url: string, supabaseUrl: string) {
    const client = { supabaseUrl, storage: { from(bucket: string) {
      assert.equal(bucket, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET);
      return { getPublicUrl(path: string) { assert.equal(path, imagePath); return { data: { publicUrl: url } }; } };
    } } } as unknown as SupabaseClient;
    return resolveCustomerPortalNoticeImageUrl(client, imagePath);
  }
  for (const origin of ['https://project.test', 'http://localhost:54321', 'http://127.0.0.1:54321']) {
    assert.equal(resolve(origin + suffix, origin), origin + suffix);
  }
  for (const url of ['http://project.test' + suffix, 'http://localhost:54321' + suffix, 'javascript:foo',
    'https://project.test' + suffix + '?token=secret']) assert.equal(resolve(url, 'https://project.test'), null);
});

const noticeStorageUrl = new URL('https://project.test/storage/v1');
const noticePng = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'clipboard', { type: '' });

test('notice upload prepares files, uses a fresh scoped path and rechecks the organizer session', async t => {
  const mock = createMockClient(() => ({ data: null, error: null }));
  const file = noticePng;
  const paths: string[] = [];
  let switchAccount = false;
  let failure = false;
  Object.assign(mock.client, { storageUrl: noticeStorageUrl, supabaseKey: 'test-public-key' });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const prefix = noticeStorageUrl + '/object/' + CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET + '/';
    assert.ok(url.startsWith(prefix));
    assert.equal(init.method, 'POST');
    assert.ok(init.body instanceof Blob);
    assert.equal(init.body.type, 'image/png');
    assert.equal(init.signal?.aborted, false);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer ' + mock.state.token);
    assert.equal(headers.get('apikey'), 'test-public-key');
    assert.equal(headers.get('content-type'), 'image/png');
    assert.equal(headers.get('x-upsert'), 'false');
    paths.push(url.slice(prefix.length));
    if (switchAccount) mock.state.userId = OTHER_USER_ID;
    return new Response(null, { status: failure ? 500 : 200 });
  });
  const scope = { ...staffIds, client: mock.client };
  const first = await uploadCustomerPortalNoticeImage(scope, file, signal);
  assert.equal(first, paths[0]);
  assert.match(first, new RegExp('^' + TEAM_ID + '/' + EVENT_ID + '/' + USER_ID + '/[0-9a-f-]{36}\\.png$'));
  assert.notEqual(await uploadCustomerPortalNoticeImage(scope, file, signal), first);
  assert.equal(mock.state.authCalls, 4);
  await assert.rejects(uploadCustomerPortalNoticeImage({ ...scope, eventId: 'bad' }, file, signal));
  await assert.rejects(uploadCustomerPortalNoticeImage(scope, new File([], 'empty.png'), signal));
  await assert.rejects(uploadCustomerPortalNoticeImage(scope, file, AbortSignal.abort()));
  assert.equal(paths.length, 2);
  failure = true;
  await assert.rejects(uploadCustomerPortalNoticeImage(scope, file, signal), /上传失败/);
  failure = false;
  switchAccount = true;
  await assert.rejects(uploadCustomerPortalNoticeImage(scope, file, signal));
  await assert.rejects(uploadCustomerPortalNoticeImage(scope, file, signal));
  assert.equal(paths.length, 4);
});

for (const reason of ['caller cancellation', '60 second timeout'] as const) {
  test('notice upload aborts the in-flight HTTP request on ' + reason, async t => {
    const mock = createMockClient(() => ({ data: null, error: null }));
    Object.assign(mock.client, { storageUrl: noticeStorageUrl, supabaseKey: 'test-public-key' });
    const scope = { ...staffIds, client: mock.client };
    let started!: (transport: AbortSignal) => void;
    const sending = new Promise<AbortSignal>(resolve => { started = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const request = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
      const transport = init.signal!;
      started(transport);
      return new Promise<Response>((_, reject) => {
        transport.addEventListener('abort', () => reject(transport.reason), { once: true });
      });
    });
    const controller = new AbortController();
    const rejection = assert.rejects(uploadCustomerPortalNoticeImage(scope, noticePng, controller.signal),
      reason === 'caller cancellation' ? /cancelled draft/ : /连接超时/);
    const transport = await sending;
    if (reason === 'caller cancellation') {
      controller.abort(new Error('cancelled draft'));
    } else {
      t.mock.timers.tick(59_999);
      assert.equal(transport.aborted, false);
      t.mock.timers.tick(1);
    }
    await rejection;
    assert.equal(transport.aborted, true);
    assert.equal(request.mock.callCount(), 1);
  });
}

test('draft removal, preset save, and closing reclaim only this draft’s unsaved uploads', () => {
  const removed: string[][] = [];
  const draft = createCustomerPortalNoticeImageDraft(paths => removed.push(paths));
  const existing = imagePath;
  const first = imagePath.replace(OP_ID, TASK_ID_1);
  const second = imagePath.replace(OP_ID, TASK_ID_2);
  const third = imagePath.replace(OP_ID, LINK_ID);
  draft.add(first);
  draft.add(second);
  draft.retain([existing, second]);
  assert.deepEqual(removed, [[first]]);
  draft.commit([existing, second]);
  draft.add(third);
  draft.retain();
  draft.retain();
  assert.deepEqual(removed, [[first], [third]]);
});

test('discarded notice images use unique own-draft paths and tolerate Storage and session errors', async () => {
  const mock = createMockClient(() => ({ data: null, error: null }));
  const scope = { ...staffIds, client: mock.client };
  const removals: string[][] = [];
  let offline = false;
  Object.assign(mock.client, { storage: { from(bucket: string) {
    assert.equal(bucket, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET);
    return { setHeader(name: string, bearer: string) {
      assert.equal(name, 'Authorization');
      assert.equal(bearer, 'Bearer ' + mock.state.token);
      return { async remove(paths: string[]) {
        removals.push(paths);
        if (offline) throw new Error('offline');
        return { error: { message: 'still referenced' } };
      } };
    } };
  } } });
  const second = imagePath.replace(OP_ID, LINK_ID);
  await deleteCustomerPortalNoticeImages(scope, [imagePath + '/..', imagePath.replace(TEAM_ID, LINK_ID),
    imagePath.replace(EVENT_ID, LINK_ID), imagePath.replace(USER_ID, OTHER_USER_ID)]);
  assert.equal(mock.state.authCalls, 0);
  await deleteCustomerPortalNoticeImages(scope, [imagePath, second, imagePath]);
  offline = true;
  await deleteCustomerPortalNoticeImages(scope, [second]);
  mock.state.userId = OTHER_USER_ID;
  await deleteCustomerPortalNoticeImages(scope, [second]);
  assert.deepEqual(removals, [[imagePath, second], [second]]);
});

test('notice acknowledgement uses a canonical link ID and requires both version and hash; unavailable storage is harmless', () => {
  const linkId = 'ABCD0000-0000-4000-8000-000000000001';
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
  };
  const key = CUSTOMER_PORTAL_NOTICE_ACK_PREFIX + linkId.toLowerCase();
  assert.equal(key, 'sokubuy.portal-notice-ack.v1:abcd0000-0000-4000-8000-000000000001');
  assert.equal(shouldShowPortalNotice(linkId, null, storage), false);
  assert.equal(shouldShowPortalNotice(linkId, activeNotice, storage), true);
  writePortalNoticeAck(VALID_TOKEN, activeNotice, storage);
  assert.equal(saved.size, 0);
  writePortalNoticeAck(linkId, activeNotice, storage);
  assert.deepEqual([...saved.keys()], [key]);
  assert.deepEqual(JSON.parse(saved.get(key)!), { version: 1, contentHash: activeNotice.contentHash });
  assert.deepEqual(readPortalNoticeAck(linkId.toLowerCase(), storage), { version: 1, contentHash: activeNotice.contentHash });
  assert.equal(readPortalNoticeAck(VALID_TOKEN, storage), null);
  assert.equal(shouldShowPortalNotice(linkId, activeNotice, storage), false);
  assert.equal(shouldShowPortalNotice(LINK_ID, activeNotice, storage), true);
  assert.equal(shouldShowPortalNotice(linkId, { ...activeNotice, version: 2 }, storage), true);
  assert.equal(shouldShowPortalNotice(linkId, { ...activeNotice, contentHash: 'b'.repeat(64) }, storage), true);
  for (const invalid of ['bad JSON', 'null', '{}', '{"version":0}', JSON.stringify({ ...activeNotice, version: -1 }),
    JSON.stringify({ ...activeNotice, contentHash: 'not-a-hash' })]) {
    saved.set(key, invalid);
    assert.equal(readPortalNoticeAck(linkId, storage), null);
  }
  const broken = { getItem(): never { throw new Error('blocked'); }, setItem(): never { throw new Error('quota'); } };
  for (const unavailable of [null, broken]) {
    assert.equal(readPortalNoticeAck(linkId, unavailable), null);
    writePortalNoticeAck(linkId, activeNotice, unavailable);
    assert.equal(shouldShowPortalNotice(linkId, activeNotice, unavailable), true);
  }
});

const imageOrigin = 'https://images.example.test';
const imageEndpoint = imageOrigin + '/functions/v1/' + CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION;
const imagePaths = Array.from({ length: 53 }, (_, index) =>
  'portal/' + [TEAM_ID, EVENT_ID, LINK_ID, '00000000-0000-0000-0000-' + String(index).padStart(12, '0')].join('/') + '.png');
const signedImage = (path: string, origin = imageOrigin) =>
  origin + '/storage/v1/object/sign/' + CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET + '/' + path + '?token=signed-fixture';
const imageExpiry = '2099-01-01T00:00:00Z';

function imageClient(origin = imageOrigin) {
  const mock = createMockClient(() => assert.fail('Unexpected portal RPC'), { failOnAuthGetSession: true });
  Object.assign(mock.client, { supabaseUrl: origin, functionsUrl: origin + '/functions/v1', supabaseKey: 'public-key' });
  return mock;
}

test('demand image paths, signed URLs, and ordered draft ownership', () => {
  const [first, second, third] = imagePaths;
  const { client } = imageClient();
  for (const ext of ['jpg','png','webp','gif']) assert.ok(isCustomerPortalDemandImagePath(first.replace('.png', '.' + ext)));
  for (const bad of [first.replace('portal', 'Portal'), first + '?v=1', first + '\n', imagePath, first.replace('.png', '.heic'), null]) {
    assert.equal(isCustomerPortalDemandImagePath(bad), false);
  }
  assert.ok(sameCustomerPortalDemandImages(null, []));
  assert.ok(sameCustomerPortalDemandImages(undefined, null));
  assert.ok(sameCustomerPortalDemandImages([first,second], [first,second]));
  assert.equal(sameCustomerPortalDemandImages([first,second], [second,first]), false);
  const url = signedImage(first);
  assert.ok(isSafePortalSignedImageUrl(client, url, first));
  for (const bad of [signedImage(first, 'https://other.test'), url.replace('/portal/', '/x/../portal/'),
    url.replace('/portal/', '/%2e%2e/sign/portal/'), url.replace('/portal/', '//portal/'),
    url.replace('portal/', 'portal%2f'), url.replace('/sign/', '/public/'), url.split('?')[0],
    url.replace('?token=signed-fixture', '?token='), url.replace('https://', 'https://@'), url + '\n', url + 'x'.repeat(2048)]) {
    assert.equal(isSafePortalSignedImageUrl(client, bad, first), false);
  }
  assert.equal(isSafePortalSignedImageUrl(client, url, second), false);
  for (const origin of ['http://localhost:54321','http://127.0.0.1:54321','http://remote.test']) {
    assert.equal(isSafePortalSignedImageUrl(imageClient(origin).client, signedImage(first, origin)), !origin.includes('remote'));
  }
  const removed: string[][] = [];
  const draft = createCustomerPortalDemandImageDraft(paths => removed.push(paths));
  for (const path of [first, first, second, 'invalid', third]) draft.add(path);
  assert.deepEqual(draft.pending(), [first,second,third]);
  draft.commit([first]);
  draft.retain([second]);
  draft.retain([second]);
  draft.retain();
  draft.retain();
  assert.deepEqual(removed, [[third],[second]]);
  assert.deepEqual(draft.pending(), []);
});

test('portal snapshots validate saved images separately from external URLs and accept legacy tasks', async () => {
  const read = async (demandImages: unknown) => {
    const tasks = [{ ...makePortalTask(), demandImages, externalImages: [{ url: signedImage(imagePaths[0]), source: 'request' }] }];
    const mock = createMockClient(() => ({ data: { ...makePortalSnapshot(), tasks }, error: null }), { failOnAuthGetSession: true });
    return (await loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, signal)).tasks[0];
  };
  assert.deepEqual((await read(undefined)).demandImages, []);
  const task = await read(imagePaths.slice(0, 6).reverse());
  assert.deepEqual(task.demandImages, imagePaths.slice(0, 6).reverse());
  assert.deepEqual(task.externalImages, []);
  for (const bad of [null, {}, [imagePath], [1], [imagePaths[0],imagePaths[0]], imagePaths.slice(0, 7)]) await assert.rejects(read(bad));
});

test('portal add and edit pass only valid ordered demand images and translate image SQL errors', async () => {
  let error: RpcReply['error'] = null;
  const mock = createMockClient(name => ({ data: name.endsWith('add_demand') ? { taskIds: [TASK_ID_1], revision: '1' }
    : { taskId: TASK_ID_1, revision: '2', taskVersion: '2' }, error }), { failOnAuthGetSession: true });
  const add = (images: string[]) => addCustomerPortalDemand(mock.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1, items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1, images }],
  }, OP_ID, signal);
  const edit = (demandImages: string[]) => editCustomerPortalTask(mock.client, VALID_TOKEN, {
    taskId: TASK_ID_1, expectedVersion: '1', demandImages,
  }, OP_ID, signal);
  const paths = imagePaths.slice(0, 2);
  await add(paths);
  await edit([]);
  assert.deepEqual(mock.calls[0].args.p_command, { boothId: BOOTH_ID_1, items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1, images: paths }] });
  assert.deepEqual(mock.calls[1].args.p_command, { taskId: TASK_ID_1, expectedVersion: '1', demandImages: [] });
  for (const bad of [[...paths,...paths], [imagePath], imagePaths.slice(0, 7)]) {
    await assert.rejects(add(bad)); await assert.rejects(edit(bad));
  }
  assert.equal(mock.calls.length, 2);
  for (const run of [add, edit]) {
    error = { code: '23514', message: 'Portal demand image hourly upload quota exceeded.' };
    await assert.rejects(run(paths), CustomerPortalQuotaError);
    error = { code: '23503', message: 'This demand image is unavailable or expired.' };
    await assert.rejects(run(paths), /部分附图已失效/);
    error = { code: '22023', message: 'Up to ten product images are allowed per task.' };
    await assert.rejects(run(paths), /最多保留 10 张/);
  }
  assert.equal(mock.state.authCalls, 0);
});

test('customer uploads normalize image metadata, send the link header, and validate and map responses', async t => {
  const mock = imageClient();
  const path = imagePaths[0];
  const success = { path, url: signedImage(path), size: 8, mimeType: 'image/png', expiresAt: imageExpiry };
  let response = Response.json(success);
  const fetchMock = t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    assert.equal(url, imageEndpoint);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-customer-portal-token'), VALID_TOKEN);
    assert.equal(headers.get('apikey'), 'public-key');
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('content-type'), false);
    assert.ok(init.body instanceof FormData);
    const file = init.body.get('file');
    assert.ok(file instanceof File);
    assert.equal(file.name, 'clipboard.png');
    assert.equal(file.type, 'image/png');
    assert.equal(init.body.get('mode'), 'edit');
    assert.equal(init.body.get('taskId'), TASK_ID_1);
    return response.clone();
  });
  const send = (s = signal) => uploadCustomerPortalDemandImage(mock.client, UPPER_TOKEN, noticePng, { mode: 'edit', taskId: TASK_ID_1 }, s);
  assert.deepEqual(await send(), success);
  for (const [key, value] of Object.entries({ path: imagePath, url: signedImage(imagePaths[1]), size: 8388609, mimeType: 'image/heic', expiresAt: 'bad' })) {
    response = Response.json({ ...success, [key]: value });
    await assert.rejects(send(), /数据无效/);
  }
  for (const [status, code, expected] of [
    [429,'quota_exceeded',CustomerPortalQuotaError], [403,'read_only',CustomerPortalReadOnlyError],
    [403,'policy_disabled',CustomerPortalPolicyError], [403,'locked',CustomerPortalLockedError],
    [403,'access_denied',CustomerPortalAccessError], [409,'conflict',CustomerPortalConflictError],
    [413,'file_too_large',/8 MiB/], [415,'unsupported_media_type',/图片/], [400,'invalid_request',/无效/], [503,'unavailable',/暂时不可用/],
  ] as const) {
    response = Response.json({ code, error: 'untrusted' }, { status });
    await assert.rejects(send(), expected);
  }
  const count = fetchMock.mock.callCount();
  await assert.rejects(send(AbortSignal.abort()));
  await assert.rejects(uploadCustomerPortalDemandImage(mock.client, 'bad', noticePng, { mode: 'add' }, signal));
  await assert.rejects(uploadCustomerPortalDemandImage(mock.client, VALID_TOKEN, noticePng, { mode: 'edit', taskId: '' }, signal));
  assert.equal(fetchMock.mock.callCount(), count);
  assert.equal(mock.state.authCalls, 0);
});

for (const timeout of [false, true]) {
  test('customer upload cancels an active fetch on ' + (timeout ? 'deadline' : 'caller abort'), async t => {
    const { client } = imageClient();
    const controller = new AbortController();
    let started!: (transport: AbortSignal) => void;
    const sending = new Promise<AbortSignal>(resolve => { started = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
      started(init.signal!);
      return new Promise<Response>(() => {});
    });
    const rejection = assert.rejects(uploadCustomerPortalDemandImage(client, VALID_TOKEN, noticePng, { mode: 'add' }, controller.signal),
      timeout ? /连接超时/ : { name: 'AbortError' });
    const transport = await sending;
    if (timeout) t.mock.timers.tick(60_000);
    else controller.abort();
    await rejection;
    assert.ok(transport.aborted);
  });
}

test('sign and discard batch only requested images, omit unsafe URLs, and handle rejected links and offline cleanup', async t => {
  const mock = imageClient();
  let failure = 0;
  const batches: string[][] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    assert.equal(url, imageEndpoint);
    assert.equal(new Headers(init.headers).get('x-customer-portal-token'), VALID_TOKEN);
    const { action, paths }: { action: string; paths: string[] } = JSON.parse(String(init.body));
    batches.push(paths);
    if (failure === -1) throw new Error('offline');
    if (failure) return Response.json({ code: 'access_denied' }, { status: failure });
    if (action === 'discard') return Response.json({ discarded: [...paths, 'invalid', imagePaths[52]] });
    const urls = Object.fromEntries(paths.map(path => [path, signedImage(path)]));
    urls[imagePaths[0]] = signedImage(imagePaths[1]);
    urls[imagePaths[1]] = signedImage(imagePaths[1], 'https://untrusted.test');
    urls[imagePaths[52]] = signedImage(imagePaths[52]);
    return Response.json({ urls, expiresAt: paths.length === 50 ? '2099-01-02T00:00:00Z' : imageExpiry });
  });
  const sign = (paths: string[]) => signCustomerPortalDemandImages(mock.client, UPPER_TOKEN, paths, signal);
  const discard = (paths: string[]) => discardCustomerPortalDemandImages(mock.client, UPPER_TOKEN, paths, signal);
  assert.deepEqual((await sign(['bad'])).urls, {});
  assert.deepEqual(await discard([]), []);
  assert.deepEqual(await discardCustomerPortalDemandImages(mock.client, 'invalid', imagePaths), []);
  assert.deepEqual(await discardCustomerPortalDemandImages(mock.client, VALID_TOKEN, imagePaths, AbortSignal.abort()), []);
  assert.equal(batches.length, 0);
  const result = await sign([...imagePaths.slice(0,52), imagePaths[3], 'invalid']);
  assert.deepEqual(Object.keys(result.urls), imagePaths.slice(2,52));
  assert.equal(result.expiresAt, imageExpiry);
  assert.deepEqual(batches.map(chunk => chunk.length), [50,2]);
  batches.length = 0;
  assert.deepEqual(await discard([...imagePaths.slice(0,42), imagePaths[0], 'invalid']), imagePaths.slice(0,42));
  assert.deepEqual(batches.map(chunk => chunk.length), [20,20,2]);
  failure = 403;
  await assert.rejects(sign(imagePaths), CustomerPortalAccessError);
  assert.deepEqual(await discard(imagePaths), []);
  failure = -1;
  assert.deepEqual(await discard(imagePaths), []);
  assert.equal(mock.state.authCalls, 0);
});

// Node 24 strips the handler's type-only npm: import. Its Deno adapter is inactive here.
const edgeModule = new URL('../supabase/functions/customer-portal-demand-images/index.ts', import.meta.url);
const { createDemandImagesHandler }: {
  createDemandImagesHandler: (getClient: () => unknown) => (request: Request) => Promise<Response>;
} = await import(edgeModule.href);
const edgeToken = 'x-customer-portal-token';
const serviceSecret = 'fixture-service-secret';
const magic = {
  'image/jpeg': [255,216,255], 'image/png': [137,80,78,71,13,10,26,10],
  'image/webp': [82,73,70,70,0,0,0,0,87,69,66,80], 'image/gif': [71,73,70,56,57,97],
};

function edgeFixture(rejectUpload = false, rejectAbort = false) {
  const calls: { name: string; args: unknown }[] = [];
  const errors = new Map<string, { code: string; message: string }>();
  const authorized = [imagePaths[0]];
  const pendingCleanup: string[] = [];
  const preparations: { status: 'cleanup_required'; cleanupPaths: string[] }[] = [];
  const path = imagePaths[0];
  function record(name: string, args: unknown, data: unknown) {
    calls.push({ name, args });
    return { data, error: errors.get(name) ?? null };
  }
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      if (name === 'media_lookup_objects' || name === 'media_mark_discarded') return { data: { objects: [], fallbackPaths: args.p_paths }, error: null };
      const rpc = name.replace(/^customer_portal_/, '');
      if (rejectAbort && rpc === 'abort_demand_image_upload') {
        calls.push({ name: rpc, args });
        return Promise.reject(new Error('Cleanup temporarily unavailable'));
      }
      const data: Record<string, unknown> = {
        prepare_demand_image_upload: { status: 'ready', uploadId: OP_ID, storagePath: path,
          bucket: CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET, cleanupPaths: pendingCleanup },
        finalize_demand_image_upload: { storagePath: path },
        authorize_demand_image_reads: { paths: authorized },
        claim_demand_image_discard: { discardPaths: authorized, cleanupPaths: [...authorized, ...pendingCleanup] },
        complete_demand_image_cleanup: 1,
      };
      return record(rpc, args, rpc === 'prepare_demand_image_upload' ? preparations.shift() ?? data[rpc] : data[rpc]);
    },
    storage: { from(bucket: string) {
      assert.equal(bucket, CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET);
      return {
        upload: async (...args: unknown[]) => {
          const result = record('upload', args, {});
          if (rejectUpload) throw new Error('Storage timed out after writing the object.');
          return result;
        },
        remove: (args: string[]) => record('remove', args, {}),
        createSignedUrl: (...args: unknown[]) => record('createSignedUrl', args, { signedUrl: signedImage(path) }),
        createSignedUrls: (...args: unknown[]) => record('createSignedUrls', args, [
          { path, signedUrl: signedImage(path), error: null },
          { path: imagePaths[1], signedUrl: '', error: 'unavailable' },
        ]),
      };
    } },
  };
  return { handler: createDemandImagesHandler(() => client), calls, errors, authorized, pendingCleanup, preparations };
}

function uploadBody(bytes: number[] | Uint8Array, name: string, type: string, fields: Record<string,string> = { mode: 'add' }) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(bytes)], name, { type }));
  for (const [key,value] of Object.entries(fields)) form.set(key,value);
  return form;
}

function edgePost(body: BodyInit, headers: Record<string,string> = {}) {
  return new Request(imageEndpoint, { method: 'POST', headers: { [edgeToken]: UPPER_TOKEN, ...headers }, body });
}

async function checkEdgeError(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const body = await response.json();
  assert.equal(body.code, code);
  assert.deepEqual(Object.keys(body).sort(), ['code','error']);
  for (const secret of [VALID_TOKEN, UPPER_TOKEN, serviceSecret, 'internal SQL']) assert.ok(!JSON.stringify(body).includes(secret));
}

test('Edge handler enforces method, token header, media type, bounded JSON and CORS', async () => {
  const { handler, calls } = edgeFixture();
  const preflight = await handler(new Request(imageEndpoint, { method: 'OPTIONS' }));
  assert.equal(preflight.status, 204);
  assert.equal(await preflight.text(), '');
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'content-type, apikey, authorization, x-client-info, x-customer-portal-token');
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  await checkEdgeError(await handler(new Request(imageEndpoint)), 405, 'method_not_allowed');
  for (const token of ['', 'short', 'z'.repeat(64)]) {
    await checkEdgeError(await handler(new Request(imageEndpoint + '?token=' + VALID_TOKEN, { method: 'POST',
      headers: token ? { [edgeToken]: token } : {} })), 403, 'access_denied');
  }
  await checkEdgeError(await createDemandImagesHandler(() => null)(edgePost('')), 503, 'unavailable');
  await checkEdgeError(await handler(edgePost('plain text')), 415, 'unsupported_media_type');
  for (const value of ['{','null','{}','{"action":"unknown"}',JSON.stringify({action:'sign',paths:[1]}),
    JSON.stringify({action:'sign',paths:imagePaths}),JSON.stringify({action:'discard',paths:imagePaths})]) {
    await checkEdgeError(await handler(edgePost(value, { 'Content-Type': 'application/json' })), 400, 'invalid_request');
  }
  await checkEdgeError(await handler(edgePost('x'.repeat(65_537), { 'Content-Type': 'application/json' })), 413, 'file_too_large');
  assert.equal(calls.length, 0);
});

test('Edge verifies real file headers, declared MIME and filename, and both size limits before preparing an upload', async () => {
  const { handler, calls } = edgeFixture();
  for (const data of ['<svg/>','<html>','%PDF-1.5','....ftypheic','RIFF','GIF89']) {
    await checkEdgeError(await handler(edgePost(uploadBody(new TextEncoder().encode(data), 'x.png', 'image/png'))), 415, 'unsupported_media_type');
  }
  await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/jpeg'))), 415, 'unsupported_media_type');
  await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.svg', 'image/png'))), 415, 'unsupported_media_type');
  await checkEdgeError(await handler(edgePost(uploadBody([], 'x.png', 'image/png'))), 400, 'invalid_request');
  await checkEdgeError(await handler(edgePost(uploadBody(new Uint8Array(8388609), 'x.png', 'image/png'))), 413, 'file_too_large');
  await checkEdgeError(await handler(edgePost('small', { 'Content-Type': 'multipart/form-data', 'Content-Length': String(9*1024*1024+1) })), 413, 'file_too_large');
  const chunks = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } });
  const chunked = new Request(imageEndpoint, { method: 'POST', headers: { [edgeToken]: VALID_TOKEN, 'Content-Type': 'multipart/form-data', 'Content-Length': '1' },
    body: chunks, duplex: 'half' } as RequestInit);
  await checkEdgeError(await handler(chunked), 413, 'file_too_large');
  for (const fields of [{ mode: 'edit' },{ mode: 'edit',taskId: 'bad' },{ mode: 'add',taskId: TASK_ID_1 },
    { mode: 'add',boothId: 'bad' },{ mode: 'edit',taskId: TASK_ID_1,boothId: BOOTH_ID_1 },{mode:'other'}]) {
    await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png', fields as Record<string,string>))), 400, 'invalid_request');
  }
  assert.equal(calls.length, 0);
});

test('Edge uploads canonical JPEG, PNG, WebP and GIF and signs for ten minutes after finalizing', async () => {
  for (const [mime, name, type, bytes] of [
    ['image/jpeg','x.jfif','image/jpg',magic['image/jpeg']], ['image/png','x.PNG','application/octet-stream',magic['image/png']],
    ['image/webp','clipboard','image/webp',magic['image/webp']], ['image/gif','x.gif','image/gif',magic['image/gif']],
    ['image/gif','x.gif','image/gif',[71,73,70,56,55,97]],
  ] as const) {
    const { handler, calls } = edgeFixture();
    const response = await handler(edgePost(uploadBody([...bytes],name,type,{ mode:'edit', taskId:TASK_ID_1 })));
    assert.equal(response.status, 200);
    const row = await response.json();
    assert.equal(row.path, imagePaths[0]);
    assert.equal(row.mimeType, mime);
    assert.equal(row.size, bytes.length);
    assert.equal(row.url, signedImage(imagePaths[0]));
    assert.ok(Math.abs(Date.parse(row.expiresAt) - Date.now() - 600_000) < 5000);
    assert.deepEqual(calls.map(c => c.name), ['prepare_demand_image_upload','upload','finalize_demand_image_upload','createSignedUrl']);
    assert.deepEqual(calls[0].args, { p_token: VALID_TOKEN, p_scope_mode:'edit',p_task_id:TASK_ID_1,p_booth_id:null,p_byte_size:bytes.length,p_mime_type:mime });
    assert.deepEqual(calls[1].args, [imagePaths[0],new Uint8Array(bytes),{ contentType:mime,upsert:false }]);
    assert.deepEqual(calls[2].args, { p_upload_id:OP_ID,p_token:VALID_TOKEN });
    assert.deepEqual(calls[3].args, [imagePaths[0],600]);
  }
});

test('Edge maps upload failures without exposing internals and cleans up each failed stage', async () => {
  for (const [stage, sqlstate, message, status, code, tail] of [
    ['prepare_demand_image_upload','23514','Portal demand image draft quota exceeded.',429,'quota_exceeded',[]],
    ['prepare_demand_image_upload','23514','Adding new demands is disabled for this share link.',403,'policy_disabled',[]],
    ['prepare_demand_image_upload','PT409','internal SQL',409,'conflict',[]],
    ['prepare_demand_image_upload','40001','internal SQL',409,'conflict',[]],
    ['upload','500',serviceSecret,503,'upload_failed',['abort_demand_image_upload','remove','abort_demand_image_upload']],
    ['finalize_demand_image_upload','42501',VALID_TOKEN,403,'access_denied',['abort_demand_image_upload','remove','abort_demand_image_upload']],
    ['finalize_demand_image_upload','42501','This share link is read-only.',403,'read_only',['abort_demand_image_upload','remove','abort_demand_image_upload']],
    ['finalize_demand_image_upload','23514','This task is locked.',403,'locked',['abort_demand_image_upload','remove','abort_demand_image_upload']],
    ['createSignedUrl','500',serviceSecret,503,'sign_failed',[]],
  ] as const) {
    const { handler, errors, calls } = edgeFixture();
    errors.set(stage, { code: sqlstate, message });
    await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'],'x.png','image/png'))),status,code);
    assert.deepEqual(calls.slice(calls.findIndex(c => c.name === stage) + 1).map(c => c.name),tail);
    for (const call of calls) {
      if (call.name === 'remove') assert.deepEqual(call.args,[imagePaths[0]]);
      if (call.name === 'abort_demand_image_upload') assert.deepEqual(call.args,{p_upload_id:OP_ID,p_storage_deleted:calls.indexOf(call) > calls.findIndex(c => c.name === 'remove')});
    }
  }
});

test('Edge claims the reserved object before cleanup when the Storage upload promise rejects', async () => {
  const { handler, calls } = edgeFixture(true);
  await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png'))), 503, 'upload_failed');
  assert.deepEqual(calls.slice(2), [
    { name: 'abort_demand_image_upload', args: { p_upload_id: OP_ID, p_storage_deleted: false } },
    { name: 'remove', args: [imagePaths[0]] },
    { name: 'abort_demand_image_upload', args: { p_upload_id: OP_ID, p_storage_deleted: true } },
  ]);
});

test('failed demand cleanup preserves the original finalize error and leaves bytes alone', async () => {
  const { handler, calls, errors } = edgeFixture(false, true);
  errors.set('finalize_demand_image_upload', { code: '42501', message: 'This share link is read-only.' });
  await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png'))), 403, 'read_only');
  assert.deepEqual(calls.at(-1), { name: 'abort_demand_image_upload', args: { p_upload_id: OP_ID, p_storage_deleted: false } });
  assert.ok(!calls.some(c => c.name === 'remove'));
});

test('Edge leaves quota pending when cleanup after upload or finalize failure cannot remove the object', async () => {
  for (const stage of ['upload', 'finalize_demand_image_upload']) {
    const { handler, errors, calls } = edgeFixture();
    errors.set(stage, { code: '500', message: serviceSecret });
    errors.set('remove', { code: '500', message: serviceSecret });
    await checkEdgeError(await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png'))),
      503, stage === 'upload' ? 'upload_failed' : 'unavailable');
    assert.deepEqual(calls.slice(-2), [
      { name: 'abort_demand_image_upload', args: { p_upload_id: OP_ID, p_storage_deleted: false } },
      { name: 'remove', args: [imagePaths[0]] },
    ]);
  }
});

test('Edge retries prepare once and only after Storage removal and database acknowledgement succeed', async () => {
  for (const outcome of ['ready', 'remove failed', 'acknowledgement failed', 'still full']) {
    const { handler, preparations, calls, errors } = edgeFixture();
    const cleanup = { status: 'cleanup_required' as const, cleanupPaths: [imagePaths[1]] };
    preparations.push(cleanup);
    if (outcome === 'still full') preparations.push(cleanup);
    if (outcome === 'remove failed') errors.set('remove', { code: '500', message: serviceSecret });
    if (outcome === 'acknowledgement failed') errors.set('complete_demand_image_cleanup', { code: '500', message: serviceSecret });
    const response = await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png')));
    const expected = ['prepare_demand_image_upload', 'remove'];
    assert.deepEqual(calls[1].args, cleanup.cleanupPaths);
    if (outcome !== 'remove failed') {
      expected.push('complete_demand_image_cleanup');
      assert.deepEqual(calls[2].args, { p_paths: cleanup.cleanupPaths });
    }
    if (outcome === 'ready' || outcome === 'still full') {
      expected.push('prepare_demand_image_upload');
      assert.deepEqual(calls[3].args, calls[0].args);
    }
    if (outcome === 'ready') {
      assert.equal(response.status, 200);
      expected.push('upload', 'finalize_demand_image_upload', 'createSignedUrl');
    } else {
      await checkEdgeError(response, 429, 'quota_exceeded');
    }
    assert.deepEqual(calls.map(call => call.name), expected);
  }
});

test('Edge attempts pending cleanup on a ready reservation without blocking the upload on removal failure', async () => {
  for (const fails of [false, true]) {
    const { handler, calls, pendingCleanup, errors } = edgeFixture();
    pendingCleanup.push(imagePaths[1]);
    if (fails) errors.set('remove', { code: '500', message: serviceSecret });
    const response = await handler(edgePost(uploadBody(magic['image/png'], 'x.png', 'image/png')));
    assert.equal(response.status, 200);
    assert.deepEqual(calls.map(call => call.name), ['prepare_demand_image_upload', 'remove',
      ...(fails ? [] : ['complete_demand_image_cleanup']), 'upload', 'finalize_demand_image_upload', 'createSignedUrl']);
  }
});

test('Edge signs only authorized paths and discards only newly claimed objects while retrying pending cleanup', async () => {
  const { handler, errors, calls, authorized, pendingCleanup } = edgeFixture();
  const send = (action: string, paths: string[]) => handler(edgePost(JSON.stringify({action,paths}),{'Content-Type':'application/json'}));
  const paths = imagePaths.slice(0, 2);
  assert.deepEqual((await (await send('sign',paths)).json()).urls, { [paths[0]]:signedImage(paths[0]) });
  assert.deepEqual(calls[0].args, { p_token:VALID_TOKEN,p_paths:paths });
  assert.deepEqual(calls[1].args, [[paths[0]],600]);
  pendingCleanup.push(imagePaths[2]);
  calls.length = 0;
  errors.set('remove', {code:'500',message:serviceSecret});
  assert.deepEqual(await (await send('discard',paths)).json(),{ discarded:[paths[0]] });
  assert.deepEqual(calls.map(call => call.name), ['claim_demand_image_discard', 'remove']);
  assert.deepEqual(calls[1].args, [paths[0], imagePaths[2]]);
  errors.delete('remove');
  pendingCleanup.unshift(paths[0]);
  authorized.length = 0;
  calls.length = 0;
  assert.deepEqual(await (await send('discard',[])).json(), { discarded: [] });
  assert.deepEqual(calls.map(call => call.name), ['claim_demand_image_discard', 'remove', 'complete_demand_image_cleanup']);
  assert.deepEqual(calls[1].args, pendingCleanup);
  assert.deepEqual(calls[2].args, { p_paths: pendingCleanup });
  pendingCleanup.length = 0;
  calls.length = 0;
  assert.deepEqual((await (await send('sign',[])).json()).urls,{});
  assert.deepEqual((await (await send('sign',paths)).json()).urls,{});
  assert.deepEqual(await (await send('discard',paths)).json(),{ discarded:[] });
  assert.deepEqual(calls.map(c=>c.name),['authorize_demand_image_reads','authorize_demand_image_reads','claim_demand_image_discard']);
  errors.set('authorize_demand_image_reads',{code:'42501',message:serviceSecret});
  await checkEdgeError(await send('sign',[]),403,'access_denied');
  errors.set('claim_demand_image_discard',{code:'42501',message:'This share link is read-only.'});
  await checkEdgeError(await send('discard',[]),403,'read_only');
});

test('Item 9 decodes rolling priority defaults, canonical link policies and restricted snapshots', async () => {
  const oldManager = await listPortalRows({});
  assert.equal(oldManager.supportsPriorityControls, false);
  assert.equal(oldManager.eventPriorityMode, 'three_tier');
  const manager = await listPortalRows({ eventPriorityMode: 'off' });
  assert.equal(manager.supportsPriorityControls, true);
  assert.equal(manager.eventPriorityMode, 'off');
  assert.equal((await readPortalSnapshot({ priorityMode: undefined, allowedPriorities: undefined })).portal.supportsBoothPriority, false);
  assert.equal((await readPortalSnapshot({ priorityMode: 'off', allowedPriorities: [] })).portal.supportsBoothPriority, true);
  const restricted = { ...policy, allowedPriorities: ['casual', 'must'] };
  const { portal } = await readPortalSnapshot({ priorityMode: 'five_tier', fieldPolicy: restricted, allowedPriorities: undefined });
  assert.deepEqual(portal.fieldPolicy.allowedPriorities, ['must', 'casual']);
  assert.deepEqual(portal.allowedPriorities, ['must', 'casual']);
  assert.deepEqual((await readPortalSnapshot({ priorityMode: 'off', allowedPriorities: undefined })).portal.allowedPriorities, []);
  for (const invalid of [null, {}, [], ['unknown'], ['must', 'must']]) {
    await assert.rejects(readPortalSnapshot({ fieldPolicy: { ...policy, allowedPriorities: invalid } }));
  }
  assert.ok(!sameCustomerPortalFieldPolicy(policy, portal.fieldPolicy));
  assert.ok(sameCustomerPortalFieldPolicy(portal.fieldPolicy, { ...policy, allowedPriorities: ['casual', 'must'] }));
  assert.match(summarizePortalFieldPolicy(portal.fieldPolicy, 'five_tier'), /必得／随缘/);
});

test('personal booth priority uses the supplied operation ID, checks returned versions and maps portal errors', async () => {
  const input = { operationId: OP_ID, eventBoothId: BOOTH_ID_1, eventDay: '2026-12-30', priority: 'must' as const,
    expectedVersions: { [TASK_ID_1]: '8' } };
  const result = { eventBoothId: BOOTH_ID_1, eventDay: input.eventDay, priority: 'must', updatedTaskVersions: { [TASK_ID_1]: '9' }, revision: '14' };
  const { client, calls } = createMockClient(() => ({ data: result, error: null }), { failOnAuthGetSession: true });
  assert.deepEqual(await updateCustomerPortalBoothPriority(client, VALID_TOKEN, input, signal), result);
  assert.equal(calls[0].name, 'customer_portal_update_booth_priority');
  assert.deepEqual(calls[0].args, { p_token: VALID_TOKEN, p_operation_id: OP_ID, p_command: {
    eventBoothId: BOOTH_ID_1, eventDay: input.eventDay, priority: 'must', expectedVersions: input.expectedVersions,
  } });
  for (const [code, expected] of [['42501', CustomerPortalAccessError], ['23514', CustomerPortalLockedError], ['PT409', CustomerPortalConflictError]] as const) {
    const rpc = createMockClient(() => ({ data: null, error: { code } }));
    await assert.rejects(updateCustomerPortalBoothPriority(rpc.client, VALID_TOKEN, input, signal), expected);
  }
  await assert.rejects(updateCustomerPortalBoothPriority(client, VALID_TOKEN, { ...input, expectedVersions: { [TASK_ID_1]: '9' } }, signal));
});
