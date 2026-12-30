import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServer, type ViteDevServer } from 'vite';
import type { CloudDemandFile } from '../src/lib/cloud-demand-file.ts';
import {
  applyAllOccupiedHalfAlignments,
  applyOccupiedHalfAlignmentAction,
  buildCloudDemandPreviewDocument,
  buildOccupiedHalfAlignmentPlan,
  filterPendingOccupiedHalfPlan,
  previewCloudDemand,
  serializeCloudDemandOverrides,
  type CloudDemandBoothRewrite,
  type CloudDemandMatch,
  type CloudDemandPreview,
  type CloudDemandPreviewRow,
  type CloudDemandTask,
} from '../src/lib/cloud-demand.ts';
import { tasksImportEn } from '../src/i18n/tasks-import-en.ts';
import { tasksImportJa } from '../src/i18n/tasks-import-ja.ts';
import { tasksImportZh } from '../src/i18n/tasks-import-zh.ts';

const ID_Q10A = '11111111-1111-4111-8111-111111111111';
const ID_Q10B = '22222222-2222-4222-8222-222222222222';
const ID_R05A = '33333333-3333-4333-8333-333333333333';
const ID_R05B = '44444444-4444-4444-8444-444444444444';
const ID_R05_JOINED = '55555555-5555-4555-8555-555555555555';
const ID_S08A = '66666666-6666-4666-8666-666666666666';
const ID_S08B = '77777777-7777-4777-8777-777777777777';
const ID_A01 = '88888888-8888-4888-8888-888888888888';
const ID_A02 = '99999999-9999-4999-8999-999999999999';
const ID_A0102_JOINED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_U01 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeTask(overrides: Partial<CloudDemandTask> & Pick<CloudDemandTask, 'taskId' | 'eventBoothId' | 'boothCode'>): CloudDemandTask {
  return {
    requestId: `req-${overrides.taskId}`,
    eventMapId: 'map-1',
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: '東１２３',
    customerRef: 'cust-1',
    customerName: '既有客户',
    itemName: '既有新刊',
    quantityRequested: 1,
    unitLabel: '冊',
    maxUnitPriceMinor: 1000,
    priority: 'normal',
    boothIsMapped: true,
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

function makePreviewRow(
  overrides: Partial<CloudDemandPreviewRow> & Pick<CloudDemandPreviewRow, 'externalRequestId' | 'boothRef' | 'boothCode' | 'status'>,
): CloudDemandPreviewRow {
  return {
    day: 1,
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: '東１２３',
    customerName: '导入客户',
    itemName: '导入新刊',
    quantityRequested: 1,
    unitLabel: '冊',
    maxUnitPriceMinor: 1500,
    eventBoothId: null,
    candidates: [],
    ...overrides,
  };
}

function makeDemandDocument(): CloudDemandFile {
  return {
    format: 'stallrun.demand-import.v2',
    sourceSystem: 'external-hub',
    currency: 'JPY',
    customers: [{ customerRef: 'c1', displayName: '客户甲' }],
    booths: [
      { boothRef: 'ref-q10', day: 1, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'Q-10ab', boothImage: [], boothURL: null },
      { boothRef: 'ref-r05', day: 1, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05a', boothImage: [], boothURL: null },
      { boothRef: 'ref-s08', day: 1, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'S-08ab', boothImage: [], boothURL: null },
    ],
    boothCustomerNotes: [],
    requests: [
      { externalRequestId: 'ext-q10-1', boothRef: 'ref-q10', customerRef: 'c1', itemName: '新刊A', quantityRequested: 1, unitLabel: '冊', maxUnitPriceMinor: 1000, requestImage: [], priority: 'normal', note: '' },
      { externalRequestId: 'ext-q10-2', boothRef: 'ref-q10', customerRef: 'c1', itemName: '新刊B', quantityRequested: 2, unitLabel: '冊', maxUnitPriceMinor: 500, requestImage: [], priority: 'normal', note: '' },
      { externalRequestId: 'ext-r05-1', boothRef: 'ref-r05', customerRef: 'c1', itemName: '画集', quantityRequested: 1, unitLabel: '冊', maxUnitPriceMinor: 2000, requestImage: [], priority: 'normal', note: '' },
      { externalRequestId: 'ext-s08-1', boothRef: 'ref-s08', customerRef: 'c1', itemName: '立牌', quantityRequested: 1, unitLabel: '件', maxUnitPriceMinor: null, requestImage: [], priority: 'normal', note: '' },
    ],
  };
}

let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});
after(() => server.close());

test('bidirectional occupied_half alignment resolves ab->a, ab->b, and a->ab (including increment-split joined codes)', () => {
  const existingTasks: CloudDemandTask[] = [
    // Two independent tasks on Q-10a (should deduplicate to one occupied half Q-10a)
    makeTask({ taskId: 't-q10a-1', eventBoothId: ID_Q10A, boothCode: 'Q-10a' }),
    makeTask({ taskId: 't-q10a-2', eventBoothId: ID_Q10A, boothCode: 'Q-10a', customerRef: 'cust-2', customerName: '客户二' }),
    // Joined task on R-05ab covering [R-05a, R-05b]
    makeTask({
      taskId: 't-r05ab',
      eventBoothId: ID_R05_JOINED,
      boothCode: 'R-05ab',
      joinedBoothIds: [ID_R05A, ID_R05B],
      joinedBoothCodes: ['R-05a', 'R-05b'],
    }),
    // Increment-split joined task A-01·02 covering [A-01, A-02]
    makeTask({
      taskId: 't-a0102',
      eventBoothId: ID_A0102_JOINED,
      boothCode: 'A-01·02',
      joinedBoothIds: [ID_A01, ID_A02],
      joinedBoothCodes: ['A-01', 'A-02'],
    }),
  ];

  const rows: CloudDemandPreviewRow[] = [
    makePreviewRow({
      externalRequestId: 'ext-q10-1',
      boothRef: 'ref-q10',
      boothCode: 'Q-10ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_Q10A,
      joinedBoothBId: ID_Q10B,
      candidates: [{ eventBoothId: ID_Q10A, joinedBoothBId: ID_Q10B, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'Q-10ab' }],
    }),
    // Second request sharing ref-q10 (same boothRef)
    makePreviewRow({
      externalRequestId: 'ext-q10-2',
      boothRef: 'ref-q10',
      boothCode: 'Q-10ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_Q10A,
      joinedBoothBId: ID_Q10B,
      candidates: [{ eventBoothId: ID_Q10A, joinedBoothBId: ID_Q10B, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'Q-10ab' }],
    }),
    makePreviewRow({
      externalRequestId: 'ext-r05-1',
      boothRef: 'ref-r05',
      boothCode: 'R-05a',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_R05A,
      candidates: [{ eventBoothId: ID_R05A, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05a' }],
    }),
    makePreviewRow({
      externalRequestId: 'ext-a02-1',
      boothRef: 'ref-a02',
      boothCode: 'A-02',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_A02,
      candidates: [{ eventBoothId: ID_A02, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'A-02' }],
    }),
  ];

  const plan = buildOccupiedHalfAlignmentPlan(rows, existingTasks);
  assert.equal(plan.alignableBoothCount, 3);
  assert.equal(plan.hasUnresolvedInLoadedTasks, false);

  const q10Info = plan.byExternalRequestId.get('ext-q10-1');
  assert.ok(q10Info && q10Info.direction === 'joined_to_single');
  assert.equal(q10Info.importingBoothCode, 'Q-10ab');
  assert.deepEqual(q10Info.occupiedHalves.map(h => h.boothCode), ['Q-10a']);
  assert.equal(q10Info.uniqueTarget?.eventBoothId, ID_Q10A);
  assert.equal(q10Info.uniqueTarget?.joinedBoothBId, undefined);

  const r05Info = plan.byExternalRequestId.get('ext-r05-1');
  assert.ok(r05Info && r05Info.direction === 'single_to_joined');
  assert.equal(r05Info.importingBoothCode, 'R-05a');
  assert.equal(r05Info.existingJoined?.boothCode, 'R-05ab');
  assert.equal(r05Info.uniqueTarget?.boothCode, 'R-05ab');
  assert.equal(r05Info.collidesInBatch, false);

  const a02Info = plan.byExternalRequestId.get('ext-a02-1');
  assert.ok(a02Info && a02Info.direction === 'single_to_joined');
  assert.equal(a02Info.uniqueTarget?.boothCode, 'A-01·02');

  // Verify ab->b when only the B half is occupied
  const onlyBTasks = [makeTask({ taskId: 't-q10b', eventBoothId: ID_Q10B, boothCode: 'Q-10b' })];
  const onlyBPlan = buildOccupiedHalfAlignmentPlan([rows[0]!], onlyBTasks);
  const onlyBInfo = onlyBPlan.byExternalRequestId.get('ext-q10-1');
  assert.ok(onlyBInfo && onlyBInfo.direction === 'joined_to_single');
  assert.deepEqual(onlyBInfo.occupiedHalves.map(h => h.boothCode), ['Q-10b']);
  assert.equal(onlyBInfo.uniqueTarget?.eventBoothId, ID_Q10B);
});

test('both halves occupied, missing cloud tasks, non-occupied_half conflicts, and cross-boothRef collisions are excluded from auto-align', () => {
  const existingTasks: CloudDemandTask[] = [
    makeTask({ taskId: 't-s08a', eventBoothId: ID_S08A, boothCode: 'S-08a' }),
    makeTask({ taskId: 't-s08b', eventBoothId: ID_S08B, boothCode: 'S-08b' }),
    makeTask({
      taskId: 't-r05ab',
      eventBoothId: ID_R05_JOINED,
      boothCode: 'R-05ab',
      joinedBoothIds: [ID_R05A, ID_R05B],
      joinedBoothCodes: ['R-05a', 'R-05b'],
    }),
  ];

  const rows: CloudDemandPreviewRow[] = [
    // Both S-08a and S-08b occupied -> not uniquely alignable
    makePreviewRow({
      externalRequestId: 'ext-both',
      boothRef: 'ref-s08',
      boothCode: 'S-08ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_S08A,
      joinedBoothBId: ID_S08B,
    }),
    // Two separate boothRefs in the same file pointing at R-05a and R-05b while cloud has R-05ab
    makePreviewRow({
      externalRequestId: 'ext-r05-a',
      boothRef: 'ref-r05-a',
      boothCode: 'R-05a',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_R05A,
    }),
    makePreviewRow({
      externalRequestId: 'ext-r05-b',
      boothRef: 'ref-r05-b',
      boothCode: 'R-05b',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_R05B,
    }),
    // Unresolved because Q-10a is not yet in loaded tasks
    makePreviewRow({
      externalRequestId: 'ext-stale',
      boothRef: 'ref-q10',
      boothCode: 'Q-10ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_Q10A,
      joinedBoothBId: ID_Q10B,
    }),
    // Generic conflict (no conflictReason: 'occupied_half')
    makePreviewRow({
      externalRequestId: 'ext-generic',
      boothRef: 'ref-generic',
      boothCode: 'C-01a',
      status: 'conflict',
      eventBoothId: ID_U01,
    }),
  ];

  const plan = buildOccupiedHalfAlignmentPlan(rows, existingTasks);
  assert.equal(plan.alignableBoothCount, 0);
  assert.equal(plan.actionsByBoothRef.size, 0);
  assert.equal(plan.hasUnresolvedInLoadedTasks, true);

  const bothInfo = plan.byExternalRequestId.get('ext-both');
  assert.ok(bothInfo && bothInfo.direction === 'joined_to_single');
  assert.deepEqual(bothInfo.occupiedHalves.map(h => h.boothCode), ['S-08a', 'S-08b']);
  assert.equal(bothInfo.uniqueTarget, null);

  const r05aInfo = plan.byExternalRequestId.get('ext-r05-a');
  assert.ok(r05aInfo && r05aInfo.direction === 'single_to_joined');
  assert.equal(r05aInfo.collidesInBatch, true);
  assert.equal(r05aInfo.uniqueTarget, null);

  assert.equal(plan.byExternalRequestId.has('ext-generic'), false);
});

test('applying alignments preserves unrelated overrides, clears conflicting overrides on a->ab, and never mutates source document', async () => {
  const originalDoc = makeDemandDocument();
  const originalSnapshot = structuredClone(originalDoc);

  const existingTasks: CloudDemandTask[] = [
    makeTask({ taskId: 't-q10a', eventBoothId: ID_Q10A, boothCode: 'Q-10a' }),
    makeTask({
      taskId: 't-r05ab',
      eventBoothId: ID_R05_JOINED,
      boothCode: 'R-05ab',
      joinedBoothIds: [ID_R05A, ID_R05B],
      joinedBoothCodes: ['R-05a', 'R-05b'],
    }),
    makeTask({ taskId: 't-s08a', eventBoothId: ID_S08A, boothCode: 'S-08a' }),
    makeTask({ taskId: 't-s08b', eventBoothId: ID_S08B, boothCode: 'S-08b' }),
  ];

  const previewRows: CloudDemandPreviewRow[] = [
    makePreviewRow({
      externalRequestId: 'ext-q10-1',
      boothRef: 'ref-q10',
      boothCode: 'Q-10ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_Q10A,
      joinedBoothBId: ID_Q10B,
    }),
    makePreviewRow({
      externalRequestId: 'ext-r05-1',
      boothRef: 'ref-r05',
      boothCode: 'R-05a',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_R05A,
    }),
    makePreviewRow({
      externalRequestId: 'ext-s08-1',
      boothRef: 'ref-s08',
      boothCode: 'S-08ab',
      status: 'conflict',
      conflictReason: 'occupied_half',
      eventBoothId: ID_S08A,
      joinedBoothBId: ID_S08B,
    }),
  ];

  const plan = buildOccupiedHalfAlignmentPlan(previewRows, existingTasks);
  assert.equal(plan.alignableBoothCount, 2);

  // Pre-existing manual override on an unrelated boothRef + a stale manual override on ref-r05
  const initialOverrides = new Map<string, CloudDemandMatch>([
    ['ref-other', { eventBoothId: ID_U01, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'U-01a' }],
    ['ref-r05', { eventBoothId: ID_R05A, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05a' }],
  ]);
  const initialRewrites = new Map<string, CloudDemandBoothRewrite>();

  // Test single-action application first
  const singleHalf = applyOccupiedHalfAlignmentAction(plan.actionsByBoothRef.get('ref-q10')!, initialOverrides, initialRewrites);
  assert.equal(singleHalf.overrides.get('ref-q10')?.eventBoothId, ID_Q10A);
  assert.equal(singleHalf.overrides.get('ref-other')?.eventBoothId, ID_U01);
  assert.equal(singleHalf.rewrites.has('ref-q10'), false);

  // Test batch application of all uniquely alignable actions
  const batch = applyAllOccupiedHalfAlignments(plan, initialOverrides, initialRewrites);
  assert.equal(batch.overrides.get('ref-q10')?.eventBoothId, ID_Q10A);
  assert.equal(batch.overrides.get('ref-other')?.eventBoothId, ID_U01);
  assert.equal(batch.overrides.has('ref-r05'), false, 'a->ab rewrite must clear stale single-booth override so backend resolves joined boothCode');
  assert.equal(batch.rewrites.get('ref-r05')?.boothCode, 'R-05ab');
  assert.equal(batch.overrides.has('ref-s08'), false);
  assert.equal(batch.rewrites.has('ref-s08'), false);

  const previewDoc = buildCloudDemandPreviewDocument(originalDoc, { rewrites: batch.rewrites });
  const serializedOverrides = serializeCloudDemandOverrides(batch.overrides);

  assert.equal(previewDoc.booths.find(b => b.boothRef === 'ref-q10')?.boothCode, 'Q-10ab');
  assert.equal(previewDoc.booths.find(b => b.boothRef === 'ref-r05')?.boothCode, 'R-05ab');
  assert.equal(previewDoc.booths.find(b => b.boothRef === 'ref-s08')?.boothCode, 'S-08ab');
  assert.deepEqual(serializedOverrides, {
    'ref-other': ID_U01,
    'ref-q10': ID_Q10A,
  });

  // Original document must remain completely untouched
  assert.deepEqual(originalDoc, originalSnapshot);

  // End-to-end RPC call check through previewCloudDemand
  let capturedRpcName = '';
  let capturedParams: Record<string, unknown> | undefined;
  const fakeClient = {
    rpc(name: string, params: Record<string, unknown>) {
      capturedRpcName = name;
      capturedParams = params;
      return {
        abortSignal() {
          return Promise.resolve({
            data: {
              batchId: 'batch-aligned',
              basedOnRevision: '12',
              expiresAt: '2026-12-30T12:00:00Z',
              canCommit: true,
              rows: [
                makePreviewRow({ externalRequestId: 'ext-q10-1', boothRef: 'ref-q10', boothCode: 'Q-10ab', status: 'ready', eventBoothId: ID_Q10A }),
                makePreviewRow({ externalRequestId: 'ext-r05-1', boothRef: 'ref-r05', boothCode: 'R-05ab', status: 'ready', eventBoothId: ID_R05A, joinedBoothBId: ID_R05B }),
              ],
            } satisfies CloudDemandPreview,
            error: null,
          });
        },
      };
    },
  } as unknown as SupabaseClient;

  const result = await previewCloudDemand(fakeClient, 'team-1', 'event-1', previewDoc, serializedOverrides, new AbortController().signal);
  assert.equal(capturedRpcName, 'preview_demand_import');
  assert.deepEqual(capturedParams?.p_overrides, { 'ref-other': ID_U01, 'ref-q10': ID_Q10A });
  assert.equal((capturedParams?.p_document as CloudDemandFile).booths.find(b => b.boothRef === 'ref-r05')?.boothCode, 'R-05ab');
  assert.equal(result.canCommit, true);
  assert.ok(result.rows.every(r => r.status === 'ready'));
  assert.deepEqual(originalDoc, originalSnapshot);
});

test('buildCloudDemandPreviewDocument combines legacyDayNumber and boothCodeRewrites without mutating input', () => {
  const legacyDoc: CloudDemandFile = {
    ...makeDemandDocument(),
    booths: [
      { boothRef: 'ref-r05', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05a', boothImage: [], boothURL: null },
    ],
    requests: [makeDemandDocument().requests[2]!],
  };
  const snapshot = structuredClone(legacyDoc);
  const rewrites = new Map<string, CloudDemandBoothRewrite>([
    ['ref-r05', {
      boothCode: 'R-05ab',
      match: { eventBoothId: ID_R05A, joinedBoothBId: ID_R05B, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05ab' },
    }],
  ]);

  const adjusted = buildCloudDemandPreviewDocument(legacyDoc, { legacyDayNumber: 2, rewrites });
  assert.equal(adjusted.booths[0]?.day, 2);
  assert.equal(adjusted.booths[0]?.boothCode, 'R-05ab');
  assert.deepEqual(legacyDoc, snapshot);
});

test('review regression fixes: repeated cross-hall a->ab preserves syncLocation, bulk skips diverged manual picks, unused booths are pruned on rewrite, and unsynced tasks withhold auto-align', async () => {
  // 1. Repeated a->ab alignment preserves syncLocation from prior cross-hall manual override
  const crossHallOverride = new Map<string, CloudDemandMatch>([
    ['ref-r05', { eventBoothId: ID_R05A, venueName: '東京ビッグサイト', hallName: '西１２', boothCode: 'R-05a' }],
  ]);
  const joinedAction = {
    kind: 'rewrite_joined_code' as const,
    boothRef: 'ref-r05',
    boothCode: 'R-05ab',
    target: { eventBoothId: ID_R05A, joinedBoothBId: ID_R05B, venueName: '東京ビッグサイト', hallName: '西１２', boothCode: 'R-05ab' },
  };
  const first = applyOccupiedHalfAlignmentAction(joinedAction, crossHallOverride, new Map());
  assert.equal(first.rewrites.get('ref-r05')?.syncLocation, true);
  assert.equal(first.overrides.has('ref-r05'), false);
  const repeated = applyOccupiedHalfAlignmentAction(joinedAction, first.overrides, first.rewrites);
  assert.equal(repeated.rewrites.get('ref-r05')?.syncLocation, true, 'repeated alignment must preserve syncLocation');
  const crossHallDoc = buildCloudDemandPreviewDocument(makeDemandDocument(), { rewrites: repeated.rewrites });
  assert.equal(crossHallDoc.booths.find(b => b.boothRef === 'ref-r05')?.hallName, '西１２');
  assert.equal(crossHallDoc.booths.find(b => b.boothRef === 'ref-r05')?.boothCode, 'R-05ab');

  // 2. Unused booth definitions occupying the other half are omitted on rewrite without mutating source document
  const docWithUnusedHalf: CloudDemandFile = {
    ...makeDemandDocument(),
    booths: [
      ...makeDemandDocument().booths,
      { boothRef: 'ref-r05-unused-b', day: 1, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05b', boothImage: [], boothURL: null },
    ],
  };
  const unusedSnapshot = structuredClone(docWithUnusedHalf);
  const rewrittenDoc = buildCloudDemandPreviewDocument(docWithUnusedHalf, { rewrites: repeated.rewrites });
  assert.equal(rewrittenDoc.booths.some(b => b.boothRef === 'ref-r05-unused-b'), false);
  assert.equal(rewrittenDoc.booths.find(b => b.boothRef === 'ref-r05')?.boothCode, 'R-05ab');
  assert.deepEqual(docWithUnusedHalf, unusedSnapshot);

  // 3. Bulk alignment excludes boothRefs whose pending adjustment was manually redirected via BoothPicker
  const existingTasks: CloudDemandTask[] = [
    makeTask({ taskId: 't-q10a', eventBoothId: ID_Q10A, boothCode: 'Q-10a' }),
    makeTask({
      taskId: 't-r05ab',
      eventBoothId: ID_R05_JOINED,
      boothCode: 'R-05ab',
      joinedBoothIds: [ID_R05A, ID_R05B],
      joinedBoothCodes: ['R-05a', 'R-05b'],
    }),
  ];
  const rows: CloudDemandPreviewRow[] = [
    makePreviewRow({ externalRequestId: 'ext-q10', boothRef: 'ref-q10', boothCode: 'Q-10ab', status: 'conflict', conflictReason: 'occupied_half', eventBoothId: ID_Q10A, joinedBoothBId: ID_Q10B }),
    makePreviewRow({ externalRequestId: 'ext-r05', boothRef: 'ref-r05', boothCode: 'R-05a', status: 'conflict', conflictReason: 'occupied_half', eventBoothId: ID_R05A }),
  ];
  const plan = buildOccupiedHalfAlignmentPlan(rows, existingTasks);
  const reviewedOverrides = new Map<string, CloudDemandMatch>();
  const reviewedRewrites = new Map<string, CloudDemandBoothRewrite>();
  const manualPickOverrides = new Map<string, CloudDemandMatch>([
    ['ref-q10', { eventBoothId: ID_U01, venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'U-01a' }],
  ]);
  const filteredPlan = filterPendingOccupiedHalfPlan(plan, reviewedOverrides, reviewedRewrites, manualPickOverrides, new Map());
  assert.equal(filteredPlan.alignableBoothCount, 1);
  assert.equal(filteredPlan.actionsByBoothRef.has('ref-q10'), false);
  assert.equal(filteredPlan.actionsByBoothRef.has('ref-r05'), true);
  const applied = applyAllOccupiedHalfAlignments(filteredPlan, manualPickOverrides, new Map());
  assert.equal(applied.overrides.get('ref-q10')?.eventBoothId, ID_U01, 'manual BoothPicker choice must be preserved');
  assert.equal(applied.rewrites.get('ref-r05')?.boothCode, 'R-05ab');

  // 4. When tasksSynced is false (task refresh failed), UI withholds auto-align buttons to avoid stale-cache mistakes
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { CloudDemandPreviewReview } = await server.ssrLoadModule('/src/components/CloudDemandImport.tsx') as
    typeof import('../src/components/CloudDemandImport.tsx');
  try {
    i18n.setLocale('zh-CN');
    const html = renderToStaticMarkup(createElement(CloudDemandPreviewReview, {
      client: {} as SupabaseClient,
      teamId: 'team-1',
      eventId: 'event-1',
      review: {
        result: { batchId: 'b-unsynced', basedOnRevision: '7', expiresAt: '2026-12-30T12:00:00Z', canCommit: false, rows },
        overrides: new Map(),
        rewrites: new Map(),
        tasksSynced: false,
      },
      draftDocument: makeDemandDocument(),
      existingTasks,
      overrides: new Map(),
      rewrites: new Map(),
      picker: undefined,
      controlsDisabled: false,
      onSelectBooth() {},
      onClearAdjustment() {},
      onApplyOccupiedHalfAction() {},
      onAlignAllOccupiedHalf() {},
      onTogglePicker() {},
      onConfirm() {},
    }));
    assert.equal(html.includes('改用既有半摊'), false, 'unsynced tasks must withhold single half auto-align');
    assert.equal(html.includes('改用既有合摊'), false, 'unsynced tasks must withhold joined auto-align');
    assert.equal(html.includes('一键对齐全部半摊／合摊冲突'), false, 'unsynced tasks must withhold bulk auto-align');
    assert.ok(html.includes('请刷新共享待办或手动选择摊位'));
    assert.ok(html.includes('手动选择摊位'));
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('CloudDemandPreviewReview renders distinct occupied_half conflict messages, single-row align actions, manual picker, and bulk align button', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { CloudDemandPreviewReview } = await server.ssrLoadModule('/src/components/CloudDemandImport.tsx') as
    typeof import('../src/components/CloudDemandImport.tsx');

  const existingTasks: CloudDemandTask[] = [
    makeTask({ taskId: 't-q10a', eventBoothId: ID_Q10A, boothCode: 'Q-10a' }),
    makeTask({
      taskId: 't-r05ab',
      eventBoothId: ID_R05_JOINED,
      boothCode: 'R-05ab',
      joinedBoothIds: [ID_R05A, ID_R05B],
      joinedBoothCodes: ['R-05a', 'R-05b'],
    }),
  ];

  const reviewResult: CloudDemandPreview = {
    batchId: 'batch-1',
    basedOnRevision: '5',
    expiresAt: '2026-12-30T12:00:00Z',
    canCommit: false,
    rows: [
      makePreviewRow({
        externalRequestId: 'ext-q10',
        boothRef: 'ref-q10',
        boothCode: 'Q-10ab',
        status: 'conflict',
        conflictReason: 'occupied_half',
        eventBoothId: ID_Q10A,
        joinedBoothBId: ID_Q10B,
        candidates: [{ eventBoothId: ID_Q10A, joinedBoothBId: ID_Q10B, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'Q-10ab' }],
      }),
      makePreviewRow({
        externalRequestId: 'ext-r05',
        boothRef: 'ref-r05',
        boothCode: 'R-05a',
        status: 'conflict',
        conflictReason: 'occupied_half',
        eventBoothId: ID_R05A,
        candidates: [{ eventBoothId: ID_R05A, eventDay: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'R-05a' }],
      }),
    ],
  };

  try {
    i18n.setLocale('zh-CN');
    const html = renderToStaticMarkup(createElement(CloudDemandPreviewReview, {
      client: {} as SupabaseClient,
      teamId: 'team-1',
      eventId: 'event-1',
      review: { result: reviewResult, overrides: new Map(), rewrites: new Map() },
      draftDocument: makeDemandDocument(),
      existingTasks,
      overrides: new Map(),
      rewrites: new Map(),
      picker: undefined,
      controlsDisabled: false,
      onSelectBooth() {},
      onClearAdjustment() {},
      onApplyOccupiedHalfAction() {},
      onAlignAllOccupiedHalf() {},
      onTogglePicker() {},
      onConfirm() {},
    }));

    assert.ok(html.includes('云端已有单半格 Q-10a 独立任务，无法同时按合摊 Q-10ab 导入'), 'must render ab->a specific conflict message');
    assert.ok(html.includes('云端已按合摊 R-05ab 建有任务，无法再按单半格 R-05a 导入'), 'must render a->ab specific conflict message');
    assert.equal(html.includes('客户、需求或摊位资料与云端记录不同'), false, 'occupied_half rows must not show generic conflict hint');
    assert.ok(html.includes('改用既有半摊 Q-10a'), 'must show one-click align button for ab->a');
    assert.ok(html.includes('改用既有合摊 R-05ab'), 'must show one-click align button for a->ab');
    assert.ok(html.includes('手动选择摊位'), 'must expose manual booth picker on occupied_half rows');
    assert.ok(html.includes('一键对齐全部半摊／合摊冲突（2 处）并重新预览'), 'must show bulk align primary action in summary bar');

    // Also verify Japanese and English rendering without Chinese leakage
    i18n.setLocale('ja');
    const jaHtml = renderToStaticMarkup(createElement(CloudDemandPreviewReview, {
      client: {} as SupabaseClient,
      teamId: 'team-1',
      eventId: 'event-1',
      review: { result: reviewResult, overrides: new Map(), rewrites: new Map() },
      draftDocument: makeDemandDocument(),
      existingTasks,
      overrides: new Map(),
      rewrites: new Map(),
      picker: undefined,
      controlsDisabled: false,
      onSelectBooth() {},
      onClearAdjustment() {},
      onApplyOccupiedHalfAction() {},
      onAlignAllOccupiedHalf() {},
      onTogglePicker() {},
      onConfirm() {},
    }));
    assert.ok(jaHtml.includes('Q-10a') && jaHtml.includes('Q-10ab'));
    assert.ok(jaHtml.includes('R-05ab') && jaHtml.includes('R-05a'));
    assert.ok(jaHtml.includes('半スペース') && jaHtml.includes('合体スペース'));
    assert.equal(jaHtml.includes('ブース'), false);
    assert.equal(jaHtml.includes('云端已有'), false);

    i18n.setLocale('en');
    const enHtml = renderToStaticMarkup(createElement(CloudDemandPreviewReview, {
      client: {} as SupabaseClient,
      teamId: 'team-1',
      eventId: 'event-1',
      review: { result: reviewResult, overrides: new Map(), rewrites: new Map() },
      draftDocument: makeDemandDocument(),
      existingTasks,
      overrides: new Map(),
      rewrites: new Map(),
      picker: undefined,
      controlsDisabled: false,
      onSelectBooth() {},
      onClearAdjustment() {},
      onApplyOccupiedHalfAction() {},
      onAlignAllOccupiedHalf() {},
      onTogglePicker() {},
      onConfirm() {},
    }));
    assert.ok(enHtml.includes('Q-10a') && enHtml.includes('Q-10ab'));
    assert.ok(enHtml.includes('R-05ab') && enHtml.includes('R-05a'));
    assert.equal(enHtml.includes('云端已有'), false);
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('CloudDemandPreviewReview hides single/bulk auto-align when both halves are occupied and preserves generic conflict hint for non-occupied_half conflicts', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { CloudDemandPreviewReview } = await server.ssrLoadModule('/src/components/CloudDemandImport.tsx') as
    typeof import('../src/components/CloudDemandImport.tsx');

  const existingTasks: CloudDemandTask[] = [
    makeTask({ taskId: 't-s08a', eventBoothId: ID_S08A, boothCode: 'S-08a' }),
    makeTask({ taskId: 't-s08b', eventBoothId: ID_S08B, boothCode: 'S-08b' }),
  ];

  const reviewResult: CloudDemandPreview = {
    batchId: 'batch-2',
    basedOnRevision: '6',
    expiresAt: '2026-12-30T12:00:00Z',
    canCommit: false,
    rows: [
      makePreviewRow({
        externalRequestId: 'ext-s08',
        boothRef: 'ref-s08',
        boothCode: 'S-08ab',
        status: 'conflict',
        conflictReason: 'occupied_half',
        eventBoothId: ID_S08A,
        joinedBoothBId: ID_S08B,
      }),
      makePreviewRow({
        externalRequestId: 'ext-generic',
        boothRef: 'ref-generic',
        boothCode: 'C-01a',
        status: 'conflict',
        eventBoothId: ID_U01,
      }),
    ],
  };

  try {
    i18n.setLocale('zh-CN');
    const html = renderToStaticMarkup(createElement(CloudDemandPreviewReview, {
      client: {} as SupabaseClient,
      teamId: 'team-1',
      eventId: 'event-1',
      review: { result: reviewResult, overrides: new Map(), rewrites: new Map() },
      draftDocument: makeDemandDocument(),
      existingTasks,
      overrides: new Map(),
      rewrites: new Map(),
      picker: undefined,
      controlsDisabled: false,
      onSelectBooth() {},
      onClearAdjustment() {},
      onApplyOccupiedHalfAction() {},
      onAlignAllOccupiedHalf() {},
      onTogglePicker() {},
      onConfirm() {},
    }));

    assert.ok(html.includes('S-08a') && html.includes('S-08b') && html.includes('S-08ab'));
    assert.ok(html.includes('手动选择摊位'));
    assert.equal(html.includes('改用既有半摊'), false, 'must not offer single auto-align button when both halves are occupied');
    assert.equal(html.includes('改用既有合摊'), false);
    assert.equal(html.includes('一键对齐全部半摊／合摊冲突'), false, 'must hide bulk align button when no uniquely alignable rows exist');
    assert.ok(html.includes('客户、需求或摊位资料与云端记录不同'), 'non-occupied_half conflict row must retain generic conflict hint');
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('tasks-import i18n keys for occupied_half exist in zh/ja/en with identical placeholders', () => {
  const requiredKeys = [
    'cdiConflictOccupiedHalfToSingle',
    'cdiConflictOccupiedBothHalves',
    'cdiConflictOccupiedHalfUnknownSingle',
    'cdiConflictOccupiedHalfToJoined',
    'cdiConflictOccupiedHalfBatchCollision',
    'cdiConflictOccupiedHalfUnknownJoined',
    'cdiAlignUseExistingHalf',
    'cdiAlignUseExistingJoined',
    'cdiAlignAllOccupiedHalfBtn',
  ] as const;

  const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
  for (const key of requiredKeys) {
    const zhVal = (tasksImportZh as Record<string, string>)[key];
    const jaVal = (tasksImportJa as Record<string, string>)[key];
    const enVal = (tasksImportEn as Record<string, string>)[key];
    assert.ok(zhVal && zhVal.trim().length > 0, `missing zh key ${key}`);
    assert.ok(jaVal && jaVal.trim().length > 0, `missing ja key ${key}`);
    assert.ok(enVal && enVal.trim().length > 0, `missing en key ${key}`);
    assert.deepEqual(placeholders(jaVal), placeholders(zhVal), `ja placeholder mismatch on ${key}`);
    assert.deepEqual(placeholders(enVal), placeholders(zhVal), `en placeholder mismatch on ${key}`);
  }
});
