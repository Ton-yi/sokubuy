import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';
import { loadCloudDemandTasks, type CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { loadFieldOperations, type FieldTaskState } from '../src/lib/field-operations.ts';
import { correctionResultStatus, loadReconciliation, saveReconciliation } from '../src/lib/field-reconciliation.ts';
import { loadFormalSettlement, submitFormalSettlement } from '../src/lib/field-formal-settlement.ts';
import {
  fieldBoothProductGroups,
  groupFieldBoothTodos,
  summarizeFieldBoothTodos,
} from '../src/lib/field-booth-todos.ts';
import {
  boothAmountInput,
  editBoothProduct,
  boothPurchaseSubmission,
  initialBoothPurchaseInput,
  migrateBoothPurchaseInput,
  preparePartialBoothPurchaseInput,
  productQuantityInput,
  type BoothPurchaseInput,
} from '../src/lib/field-booth-purchase-draft.ts';
import { loadBoothPurchaseAllocations, prepareBoothPurchasePayload, saveBoothPurchase } from '../src/lib/field-booth-purchase.ts';
import { matchesBoothPurchaseFilter } from '../src/lib/field-task-search.ts';
import { summarizeTaskEntryProducts } from '../src/lib/task-entry-ux.ts';
import { groupReconciliationItems } from '../src/lib/reconciliation-grouped-view.ts';
import {
  computeSummaryStats,
  groupSummaryBooths,
  measureSummaryImageLayout,
  type SummaryImageRow,
} from '../src/lib/reconciliation-summary-image.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { REHEARSAL_DAY_1, REHEARSAL_DAY_2 } from '../src/lib/rehearsal-field-dataset.ts';
import { decodePortalSnapshot } from '../src/lib/customer-portal/decode-snapshot.ts';
import { summarizePortalTasks } from '../src/lib/customer-portal/format.ts';

const verifyUrl = new URL('../database/verify-v060-wave2b.sql', import.meta.url);
const verifySql = await readFile(verifyUrl, 'utf8');
const [setup, ...cases] = verifySql.split(/^-- case: /m);
assert.ok(cases.length >= 6);
assert.match(setup, /^begin;/m);
assert.match(cases.at(-1)!, /\brollback;\s*$/i);

test('Wave 2-B standalone SQL runs in one transaction and rolls back the entire fixture', async () => {
  const db: PGlite = await openFullMigratedDatabase();
  try {
    const check = `select to_regclass('pg_temp.wave2b_fixture') is null as clean,
      (select count(*)::int from public.teams where name = 'Wave 2-B Team') as teams`;
    await db.exec(verifySql);
    assert.deepEqual((await db.query(check)).rows, [{ clean: true, teams: 0 }]);
  } finally {
    await db.close();
  }
});

describe('Wave 2-B SQL PGlite verification (database/verify-v060-wave2b.sql)', () => {
  let db: PGlite;
  before(async () => {
    db = await openFullMigratedDatabase();
    await db.exec(setup);
  });
  after(async () => {
    if (db) {
      try {
        await db.exec('rollback');
      } finally {
        await db.close();
      }
    }
  });

  for (const section of cases) {
    const line = section.indexOf('\n');
    test(section.slice(0, line).trim(), async () => {
      await db.exec('savepoint acceptance_case');
      try {
        await db.exec(section.slice(line + 1).replace(/\brollback;\s*$/i, ''));
      } finally {
        await db.exec('rollback to acceptance_case; release savepoint acceptance_case');
      }
    });
  }
});

test('Wave 2-B migration exists with strictly monotonic name, LF UTF-8, lock_timeout, and PostgREST reload', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261218050000_v060_wave2b_zero_price_partial_and_productless_tasks.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /^begin;\nset local lock_timeout = '5s';/);
  assert.doesNotMatch(migration, /\r|\uFFFD/);
  assert.match(migration, /notify pgrst, 'reload schema';\ncommit;\s*$/);
});

const baseTask: CloudDemandTask = {
  taskId: '00000000-0000-4000-8000-000000000001',
  requestId: '00000000-0000-4000-8000-000000000101',
  eventMapId: '00000000-0000-4000-8000-000000000201',
  eventBoothId: '00000000-0000-4000-8000-000000000301',
  boothCode: 'A-01',
  boothName: 'テスト社团',
  venueName: 'Big Sight',
  hallName: '東4',
  eventDay: '2026-12-30',
  customerRef: 'C1',
  customerName: '甲',
  itemName: '新刊',
  quantityRequested: 2,
  unitLabel: '件',
  referenceUnitPriceMinor: 500,
  maxUnitPriceMinor: null,
  priority: 'normal',
  note: null,
  boothCustomerNote: null,
  boothURL: null,
  executionStatus: 'assigned',
  resultStatus: 'not_recorded',
};

describe('Wave 2-B Pillar 1: Price 0 (¥0) vs null (待补价 / —)', () => {
  test('summarizeTaskEntryProducts distinguishes single ¥0 item from all-blank items', () => {
    const freeSingle = summarizeTaskEntryProducts([
      { name: '无料折页', price: '0', quantity: '2' },
    ]);
    assert.deepEqual(freeSingle, {
      itemCount: 1,
      namedCount: 1,
      knownTotalMinor: 0,
      totalOverflow: false,
      unknownPriceCount: 0,
    });

    const allBlank = summarizeTaskEntryProducts([
      { name: '画册A', price: '', quantity: '1' },
      { name: '画册B', price: '', quantity: '2' },
    ]);
    assert.equal(allBlank.knownTotalMinor, null, 'All-blank rows must return knownTotalMinor: null, never 0');
    assert.equal(allBlank.unknownPriceCount, 2);
  });

  test('TaskEntryPanel and ManagedTaskEditor show summary for ¥0 and do not show ¥0 for all-blank items', async () => {
    const [entrySrc, editorSrc] = await Promise.all([
      readFile(new URL('../src/components/TaskEntryPanel.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/components/ManagedTaskEditor.tsx', import.meta.url), 'utf8'),
    ]);
    assert.doesNotMatch(entrySrc, /\(productSummary\.knownTotalMinor \?\? 0\) > 0/);
    assert.doesNotMatch(editorSrc, /\(productSummary\.knownTotalMinor \?\? 0\) > 0/);
  });

  test('reconciliation summary image distinguishes ¥0 booth from all-unpriced booth and counts unpriced expenses', () => {
    const measure = (text: string) => text.length * 10;
    const freeRow: SummaryImageRow = {
      key: 'free-1',
      kind: 'product',
      hallName: '東4',
      boothCode: 'A-01',
      boothName: '无料社团',
      itemName: '无料小册子',
      customerName: '甲',
      plannedQty: 1,
      actualQty: 1,
      plannedUnitMinor: 0,
      actualUnitMinor: 0,
      plannedMinor: 0,
      actualMinor: 0,
      result: 'purchased',
      confirmed: true,
    };
    const unpricedRow: SummaryImageRow = {
      key: 'unpriced-1',
      kind: 'product',
      hallName: '東4',
      boothCode: 'A-02',
      boothName: '待定社团',
      itemName: '画集',
      customerName: '甲',
      plannedQty: 1,
      actualQty: 1,
      plannedUnitMinor: null,
      actualUnitMinor: null,
      plannedMinor: null,
      actualMinor: null,
      result: 'purchased',
      confirmed: false,
    };
    const unpricedExpense: SummaryImageRow = {
      key: 'expense-1',
      kind: 'expense',
      hallName: '東4',
      boothCode: 'A-03',
      boothName: '杂费摊',
      itemName: '摊位费用',
      customerName: '整摊',
      plannedQty: null,
      actualQty: null,
      plannedUnitMinor: null,
      actualUnitMinor: null,
      plannedMinor: null,
      actualMinor: null,
      result: 'unavailable',
      confirmed: false,
    };

    const booths = groupSummaryBooths([freeRow, unpricedRow, unpricedExpense]);
    assert.equal(booths[0].subtotalMinor, 0, 'Free ¥0 booth must have subtotalMinor === 0');
    assert.equal(booths[1].subtotalMinor, null, 'All-unpriced booth must have subtotalMinor === null, not 0');
    assert.equal(booths[2].subtotalMinor, null, 'Unpriced-expense booth must have subtotalMinor === null, not 0');

    const stats = computeSummaryStats([freeRow, unpricedRow, unpricedExpense]);
    assert.equal(stats.unknownAmountCount, 2, 'Both unpriced product and unpriced booth expense must count in unknownAmountCount');

    const unpricedLayout = measureSummaryImageLayout({
      eventName: '测试活动',
      dayLabel: 'Day 1',
      rows: [unpricedRow],
    }, measure);
    const unpricedTexts = unpricedLayout.pages[0].ops
      .filter((op): op is Extract<typeof op, { op: 'text' }> => op.op === 'text')
      .map(op => op.text);
    assert.ok(!unpricedTexts.some(text => text.includes('摊位小计') && text.includes('¥0')),
      'All-unpriced booth must not render 摊位小计 ¥0: ' + JSON.stringify(unpricedTexts));
  });

  test('rehearsal client preserves ¥0 and does not fall back to reference price when actualUnitPriceMinor is explicitly null', async () => {
    const sandbox = createRehearsalSupabaseClient();
    const { client, teamId, eventId, userId } = sandbox;
    const signal = new AbortController().signal;
    const initialTasks = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const targetRow = initialTasks.find(t => t.eventDay === REHEARSAL_DAY_1 && t.executionStatus !== 'done' && t.referenceUnitPriceMinor != null)!;
    assert.ok(targetRow, 'Expected open priced task on day 1');

    const addZero = await client.rpc('field_command', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: crypto.randomUUID(),
      p_command: {
        type: 'add',
        boothId: targetRow.eventBoothId,
        customerName: '无料客户',
        itemName: '无料明信片',
        quantity: 2,
        referenceUnitPriceMinor: 0,
        unitPriceMinor: 0,
        note: '',
      },
    });
    assert.equal(addZero.error, null);
    const zeroTaskId = addZero.data.taskId as string;

    const list = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const zeroRow = list.find(t => t.taskId === zeroTaskId)!;
    assert.equal(zeroRow.referenceUnitPriceMinor, 0);
    assert.equal(zeroRow.maxUnitPriceMinor, 0);

    // Record explicitly cleared actualUnitPriceMinor: null on a priced product -> must stay null, NOT revert to reference price
    const sameBooth = list.filter(t => t.eventBoothId === targetRow.eventBoothId && t.eventDay === targetRow.eventDay);
    const freshSnap = await loadFieldOperations(client, teamId, eventId, signal, userId);
    const stateMap = new Map(freshSnap.tasks.map(t => [t.taskId, t]));
    const openBooth = sameBooth.filter(t => (stateMap.get(t.taskId)?.executionStatus ?? t.executionStatus) !== 'done');
    const groups = fieldBoothProductGroups(openBooth);
    const payload = prepareBoothPurchasePayload(
      { teamId, eventId, userId },
      openBooth,
      stateMap,
      {
        outcome: 'purchased',
        amountSource: 'products',
        amountMinor: null,
        note: '现场价未定',
        images: [],
        products: groups.map(g => ({
          key: g.key,
          quantity: g.quantity,
          actualUnitPriceMinor: g.name === '无料明信片' ? 0 : null,
        })),
      },
    );
    const rec = await client.rpc('record_field_booth_purchase', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_expected_user_id: userId,
      p_operation_id: crypto.randomUUID(),
      p_anchor_task_id: payload.anchorTaskId,
      p_record: payload.record,
    });
    assert.equal(rec.error, null);
    const report = await loadReconciliation(client, teamId, eventId, REHEARSAL_DAY_1, signal, userId);
    const zeroLine = report.lines.find(l => l.taskId === zeroTaskId)!;
    const clearedLine = report.lines.find(l => l.taskId === targetRow.taskId)!;
    assert.equal(zeroLine.unitPriceMinor, 0);
    assert.equal(zeroLine.actualMinor, 0n);
    assert.equal(clearedLine.unitPriceMinor, null, 'Explicitly cleared null price must not revert to reference price');
    assert.equal(clearedLine.actualMinor, null);
  });

  test('portal helper summarizePortalTasks handles ¥0 distinctly from null', () => {
    const summary = summarizePortalTasks([
      {
        quantityRequested: 2,
        referenceUnitPriceMinor: 0,
        maxUnitPriceMinor: 0,
        executionStatus: 'done',
        resultStatus: 'purchased',
        pendingAllocation: false,
        purchase: { quantity: 2, unitPriceMinor: 0, amountMinor: 0, resultStatus: 'purchased' },
      },
    ]);
    assert.equal(summary.plannedMinor, 0n);
    assert.equal(summary.actualMinor, 0n);
    assert.equal(summary.actualUnknown, 0);
  });
});

describe('Wave 2-B Pillar 2: Decoupled partial status & pendingAllocation rules', () => {
  test('boothPurchaseSubmission, migrateBoothPurchaseInput, and initialBoothPurchaseInput preserve partial when quantities meet/exceed demand', () => {
    const products = fieldBoothProductGroups([baseTask]);
    const [product] = products;
    const versions = { [baseTask.taskId]: '1' };

    const exactPartial: BoothPurchaseInput = {
      outcome: 'partial',
      amount: '1000',
      amountSource: 'products',
      unitPrices: { [product.key]: '500' },
      counts: { [product.key]: '2' },
      note: '缺特典',
      images: [],
      versions,
    };
    const submitted = boothPurchaseSubmission(exactPartial, products);
    assert.equal(submitted.outcome, 'partial');
    assert.equal(submitted.amountMinor, 1000);
    assert.equal(submitted.products[0].quantity, 2);

    const overPartial: BoothPurchaseInput = {
      ...exactPartial,
      amount: '1500',
      counts: { [product.key]: '3' },
    };
    const submittedOver = boothPurchaseSubmission(overPartial, products);
    assert.equal(submittedOver.outcome, 'partial');
    assert.equal(submittedOver.amountMinor, 1500);
    assert.equal(submittedOver.products[0].quantity, 3);

    const migrated = migrateBoothPurchaseInput(
      { ...exactPartial, counts: { '["新刊",null,"件"]': '2' }, unitPrices: { '["新刊",null,"件"]': '500' } },
      products,
    );
    assert.equal(migrated.outcome, 'partial', 'Migration must preserve explicit partial outcome even when all quantities reached');

    const states = new Map<string, FieldTaskState>([[baseTask.taskId, {
      taskId: baseTask.taskId,
      version: '2',
      executionStatus: 'done',
      resultStatus: 'partial',
      provisional: null,
      purchase: {
        id: 'p1', quantity: 2, unitPriceMinor: 500, amountMinor: 1000, resultStatus: 'partial',
        note: '缺特典', recordedBy: 'runner', recordedAt: '2026-12-30T01:00:00Z',
      },
      boothPurchase: {
        id: 'r1', outcome: 'partial', amountMinor: 1000, amountSource: 'products', note: '缺特典',
        pendingAllocation: false, memberPendingAllocation: false,
        products: [{ key: product.key, quantity: 2, requestedQuantity: 2, actualUnitPriceMinor: 500, amountMinor: 1000 }],
      },
    }]]);
    const reopened = initialBoothPurchaseInput([baseTask], products, states, versions);
    assert.equal(reopened.outcome, 'partial');

    // Unrecorded provisional partial and quick-partial transitions keep demanded quantities & optional actual amount.
    const provisionalStates = new Map<string, FieldTaskState>([[baseTask.taskId, {
      taskId: baseTask.taskId,
      version: '1',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: 'partial',
      purchase: null,
    }]]);
    const provisionalInitial = initialBoothPurchaseInput([baseTask], products, provisionalStates, versions);
    assert.equal(provisionalInitial.outcome, 'partial');
    assert.equal(productQuantityInput(provisionalInitial, product), '2');
    assert.equal(boothAmountInput(provisionalInitial, products), '1000');
    const provisionalSubmission = boothPurchaseSubmission(provisionalInitial, products);
    assert.equal(provisionalSubmission.outcome, 'partial');
    assert.equal(provisionalSubmission.amountMinor, 1000);
    assert.equal(provisionalSubmission.products[0].quantity, 2);

    const preparedFromUnavailable = preparePartialBoothPurchaseInput({
      outcome: 'unavailable',
      amount: '0',
      amountSource: 'products',
      note: '',
      counts: { [product.key]: '0' },
      images: [],
      versions,
    }, products);
    assert.equal(preparedFromUnavailable.outcome, 'partial');
    assert.equal(preparedFromUnavailable.counts[product.key], '2');
    assert.equal(boothPurchaseSubmission(preparedFromUnavailable, products).amountMinor, 1000);

    const productlessGroups = fieldBoothProductGroups([{
      ...baseTask,
      itemName: '',
      quantityRequested: 1,
      unitLabel: '件',
      referenceUnitPriceMinor: null,
    }]);
    const preparedProductlessFromUnavailable = preparePartialBoothPurchaseInput({
      outcome: 'unavailable',
      amount: '0',
      amountSource: 'manual',
      note: '',
      counts: { [productlessGroups[0].key]: '0' },
      images: [],
      versions,
    }, productlessGroups);
    assert.equal(preparedProductlessFromUnavailable.outcome, 'partial');
    assert.equal(preparedProductlessFromUnavailable.amount, '');
    assert.equal(boothPurchaseSubmission(preparedProductlessFromUnavailable, productlessGroups).amountMinor, null);
  });

  test('matchesBoothPurchaseFilter and groupReconciliationItems respect decoupled partial status when qty === requested', () => {
    const states = new Map<string, FieldTaskState>([[baseTask.taskId, {
      taskId: baseTask.taskId,
      version: '2',
      executionStatus: 'done',
      resultStatus: 'partial',
      provisional: null,
      purchase: {
        id: 'p1', quantity: 2, unitPriceMinor: 500, amountMinor: 1000, resultStatus: 'partial',
        note: '缺特典', recordedBy: 'runner', recordedAt: '2026-12-30T01:00:00Z',
      },
      boothPurchase: {
        id: 'r1', outcome: 'partial', amountMinor: 1000, note: '缺特典',
        pendingAllocation: false, memberPendingAllocation: false, products: [],
      },
    }]]);
    const group = { rows: [baseTask] };
    assert.equal(matchesBoothPurchaseFilter(group, states, 'partial'), true, 'Decoupled partial booth must match partial filter');
    assert.equal(matchesBoothPurchaseFilter(group, states, 'purchased'), false, 'Decoupled partial booth must not match purchased filter');

    const grouped = groupReconciliationItems([{
      id: baseTask.taskId,
      kind: 'task',
      hallName: '東4',
      boothCode: 'A-01',
      boothName: 'テスト社团',
      customerName: '甲',
      itemName: '新刊',
      quantityRequested: 2,
      quantityActual: 2,
      plannedUnitMinor: 500,
      actualUnitMinor: 500,
      plannedMinor: 1000,
      actualMinor: 1000,
      resultStatus: 'partial',
      pendingAllocation: false,
      confirmed: false,
      hasCorrection: false,
    }], 'booth');
    assert.equal(grouped[0].shortageCount, 1, 'Grouped reconciliation must count decoupled partial rows in shortageCount');
  });

  test('rehearsal client decouples partial, limits pendingAllocation to multi-customer real shortage, and unblocks settlement', async () => {
    const sandbox = createRehearsalSupabaseClient();
    const { client, teamId, eventId, userId } = sandbox;
    const signal = new AbortController().signal;
    const list = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const openRow = list.find(t => t.eventDay === REHEARSAL_DAY_1 && t.executionStatus !== 'done')!;
    const boothId = openRow.eventBoothId;

    // Add 2 distinct customers for same product on a booth
    const addA = await client.rpc('field_command', {
      p_team_id: teamId, p_event_id: eventId, p_operation_id: crypto.randomUUID(),
      p_command: { type: 'add', boothId, customerName: '解耦客户A', itemName: '解耦套装', quantity: 1, referenceUnitPriceMinor: 1000, unitPriceMinor: 1000, note: '' },
    });
    const addB = await client.rpc('field_command', {
      p_team_id: teamId, p_event_id: eventId, p_operation_id: crypto.randomUUID(),
      p_command: { type: 'add', boothId, customerName: '解耦客户B', itemName: '解耦套装', quantity: 1, referenceUnitPriceMinor: 1000, unitPriceMinor: 1000, note: '' },
    });
    assert.equal(addA.error, null);
    assert.equal(addB.error, null);

    // Record exact quantity=2 with outcome='partial' across all open tasks on that booth
    const allTasks = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const snap = await loadFieldOperations(client, teamId, eventId, signal, userId);
    const stateMap = new Map(snap.tasks.map(t => [t.taskId, t]));
    const boothRows = allTasks.filter(t => t.eventBoothId === boothId && t.eventDay === REHEARSAL_DAY_1);
    const openRows = boothRows.filter(t => (stateMap.get(t.taskId)?.executionStatus ?? t.executionStatus) !== 'done');
    const groups = fieldBoothProductGroups(openRows);
    const payload = prepareBoothPurchasePayload({ teamId, eventId, userId }, openRows, stateMap, {
      outcome: 'partial',
      amountSource: 'products',
      amountMinor: groups.reduce((s, g) => s + (g.unitPriceMinor ?? 0) * g.quantity, 0),
      note: '少特典',
      images: [],
      products: groups.map(g => ({ key: g.key, quantity: g.quantity, actualUnitPriceMinor: g.unitPriceMinor ?? 0 })),
    });
    const res = await client.rpc('record_field_booth_purchase', {
      p_team_id: teamId, p_event_id: eventId, p_expected_user_id: userId,
      p_operation_id: crypto.randomUUID(), p_anchor_task_id: payload.anchorTaskId, p_record: payload.record,
    });
    assert.equal(res.error, null);

    const afterSnap = await loadFieldOperations(client, teamId, eventId, signal, userId);
    const stA = afterSnap.tasks.find(t => t.taskId === addA.data.taskId)!;
    const stB = afterSnap.tasks.find(t => t.taskId === addB.data.taskId)!;
    assert.equal(stA.purchase?.resultStatus, 'partial');
    assert.equal(stB.purchase?.resultStatus, 'partial');
    assert.equal(stA.boothPurchase?.pendingAllocation, false);
    assert.equal(stB.boothPurchase?.pendingAllocation, false);

    const allocs = await loadBoothPurchaseAllocations(client, { teamId, eventId, userId }, REHEARSAL_DAY_1, signal);
    assert.ok(!allocs.some(a => a.id === stA.boothPurchase?.id), 'Decoupled exact-qty partial receipt must not appear in pending allocations');

    const report = await loadReconciliation(client, teamId, eventId, REHEARSAL_DAY_1, signal, userId);
    const lineA = report.lines.find(l => l.taskId === addA.data.taskId)!;
    const lineB = report.lines.find(l => l.taskId === addB.data.taskId)!;
    assert.equal(lineA.resultStatus, 'partial');
    assert.equal(lineA.actualMinor, 1000n);
    assert.equal(lineA.boothPricing?.pendingAllocation ?? false, false);
    assert.equal(lineB.resultStatus, 'partial');
    assert.equal(lineB.actualMinor, 1000n);
    assert.equal(lineB.boothPricing?.pendingAllocation ?? false, false);
  });
});

// Day 2 starts empty, so we can freeze it independently of the seeded shortages on day 1.
async function newRehearsalBooth() {
  const scope = createRehearsalSupabaseClient();
  const { client, teamId, eventId, userId } = scope;
  const day = REHEARSAL_DAY_2;
  const map = scope.maps.find(row => row.event_day === day)!;
  const boothId = scope.getActivity(map.id)!.map.units[0].id;
  const signal = new AbortController().signal;
  const tasks = async () => (await loadFieldOperations(client, teamId, eventId, signal, userId)).tasks;
  const add = async (customerName: string, name = '') => {
    const { data, error } = await client.rpc('task_entry_add', {
      p_team_id: teamId, p_event_id: eventId, p_operation_id: crypto.randomUUID(),
      p_command: { boothId, customerName, items: name ? [{ name, taskId: crypto.randomUUID(), quantity: 1,
        referenceUnitPriceMinor: 500, maxUnitPriceMinor: null, images: [] }] : [] },
    });
    assert.equal(error, null);
    return data.taskIds[0] as string;
  };
  return { scope, day, boothId, signal, tasks, add };
}

test('rehearsal preserves omitted partial and accepts status-only corrections in both ledgers', async () => {
  const { scope, day, signal, tasks, add } = await newRehearsalBooth();
  const { client, teamId, eventId, userId } = scope;
  const taskId = await add('顾客甲', '新刊');
  const row = (await loadCloudDemandTasks(client, teamId, eventId, signal, userId)).find(t => t.taskId === taskId)!;
  const states = new Map((await tasks()).map(t => [t.taskId, t]));
  const groups = fieldBoothProductGroups([row]);
  const initial = initialBoothPurchaseInput([row], groups, states, {});
  await saveBoothPurchase(client, scope, crypto.randomUUID(), [row], states,
    boothPurchaseSubmission({ ...initial, outcome: 'partial', counts: { [groups[0].key]: '1' } }, groups), signal);

  const current = async () => (await loadReconciliation(scope, day, signal)).lines.find(l => l.taskId === taskId)!;
  const line = await current();
  assert.equal(line.resultStatus, 'partial');
  assert.equal(correctionResultStatus({ ...line, boothExpenseId: 'expense' }, 1, true), undefined);
  assert.equal(correctionResultStatus({ ...line, unallocatedItemId: 'excess' }, 1, true), undefined);
  assert.equal(correctionResultStatus({ ...line, quantityRequested: 2 }, 1, false), undefined);
  for (const mark of [undefined, false, true]) {
    const before = await current();
    const base = { taskId, purchaseId: before.purchaseId!, reviewRevision: before.reviewRevision };
    const reviewRevision = await saveReconciliation(scope, { ...base, type: 'propose', quantity: 1,
      unitPriceMinor: 600, note: '核对实购', cancelled: false,
      ...(mark !== undefined && { resultStatus: correctionResultStatus(before, 1, mark) }) }, crypto.randomUUID(), signal);
    await saveReconciliation(scope, { ...base, type: 'confirm', reviewRevision }, crypto.randomUUID(), signal);
    assert.equal((await current()).resultStatus, mark === false ? 'purchased' : 'partial');
  }

  const formal = () => loadFormalSettlement(scope, day, null, signal);
  await submitFormalSettlement(scope, { type: 'freeze', day, expectedRevision: (await formal()).revision }, crypto.randomUUID(), signal);
  for (const mark of [undefined, false, true]) {
    const version = (await formal()).version!;
    const { proposalId } = await submitFormalSettlement(scope, { type: 'propose', taskId, day, baseVersionId: version.id,
      quantity: 1, unitPriceMinor: 650, cancelled: false, reason: '核对实购',
      ...(mark !== undefined && { resultStatus: correctionResultStatus(version.lines[0], 1, mark) }) }, crypto.randomUUID(), signal);
    assert.ok(proposalId);
    await submitFormalSettlement(scope, { type: 'approve', proposalId }, crypto.randomUUID(), signal);
    const corrected = (await formal()).version!.lines[0];
    assert.equal(corrected.resultStatus, mark === false ? 'purchased' : 'partial');
    assert.equal(corrected.actualMinor, '650');
  }
});

describe('Wave 2-B Pillar 3: events.require_task_products = false & Productless booth tasks', () => {
  const productlessRow: CloudDemandTask = {
    ...baseTask,
    taskId: '00000000-0000-4000-8000-000000000099',
    requestId: '00000000-0000-4000-8000-000000000199',
    itemName: '',
    quantityRequested: 1,
    referenceUnitPriceMinor: null,
    maxUnitPriceMinor: null,
  };

  test('EventPreferenceSwitches removes outdated placeholder copy and requireTaskProducts propagates through task and field editors', async () => {
    const server = await createServer({
      configFile: false, appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const { EventPreferenceSwitches } = await server.ssrLoadModule('/src/components/EventPreferenceSwitches.tsx') as typeof import('../src/components/EventPreferenceSwitches.tsx');
      const markup = renderToStaticMarkup(createElement(EventPreferenceSwitches, {
        preferences: { assignmentEnabled: true, aiBoothNoteEnabled: false, dualDeferralEnabled: false, requireTaskProducts: false, mapBoothHyphenated: true },
        disabled: false,
        onToggle() {},
      }));
      assert.doesNotMatch(markup, /建单校验将在后续版本接入/);
      assert.match(markup, /添加任务必填购买商品/);
    } finally {
      await server.close();
    }

    for (const rel of [
      '../src/components/TaskManagementPage.tsx',
      '../src/components/TaskEntryPanel.tsx',
      '../src/components/BoothManagementEditor.tsx',
      '../src/components/ManagedTaskEditor.tsx',
      '../src/components/ManagedProductFields.tsx',
      '../src/components/LiveFieldPage.tsx',
      '../src/components/FieldTemporaryOrder.tsx',
    ]) {
      const src = await readFile(new URL(rel, import.meta.url), 'utf8');
      assert.match(src, /requireTaskProducts/, `${rel} must wire requireTaskProducts`);
    }
  });

  test('mixed booths expose the productless price and keep exact amounts for ¥0 and ¥300', async () => {
    const rows = [{ ...baseTask, quantityRequested: 1 }, productlessRow];
    const groups = fieldBoothProductGroups(rows);
    const blank = groups.find(group => group.name === '')!;
    assert.equal(blank.key, '["",null,"件"]');
    const states = new Map<string, FieldTaskState>(rows.map(({ taskId }) => [taskId, {
      taskId, version: '1', executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null,
    }]));
    const input = initialBoothPurchaseInput(rows, groups, states, {});
    const scope = { client: {} as never, teamId: 't1', eventId: 'e1', userId: 'u1' };
    const server = await createServer({ configFile: false, appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
    try {
      const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx');
      const { default: PurchaseProducts } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx');
      const detail = renderToStaticMarkup(createElement(FieldBoothProducts, { rows, scope, states, onEdit() {} }));
      assert.match(detail, /编辑纯摊位任务的实际单价/);
      const editor = renderToStaticMarkup(createElement(PurchaseProducts, {
        products: groups, input, scope, disabled: false, onFocus() {}, onBlur() {}, onChange() {},
      }));
      assert.match(editor, /aria-label="纯摊位任务实际单价"/);
      assert.match(editor, /aria-label="新刊实际单价"/);
    } finally {
      await server.close();
    }
    for (const price of [0, 300]) {
      const edited = editBoothProduct(input, groups, blank.key, 'price', String(price));
      assert.equal(boothAmountInput(edited, groups), String(500 + price));
      const draft = boothPurchaseSubmission(edited, groups);
      assert.equal(draft.amountMinor, 500 + price);
      const { record } = prepareBoothPurchasePayload(scope, rows, states, draft);
      assert.equal(record.amountMinor, 500 + price);
      assert.equal(record.products.find(p => p.key === blank.key)?.amountMinor, price);
      assert.equal(record.products.find(p => p.key !== blank.key)?.amountMinor, 500);
    }
  });

  test('productless checkbox honors provisional marks and rejects ambiguous unavailability without recording', async () => {
    for (const mark of ['partial', 'unavailable'] as const) {
      const { scope, day, boothId, tasks, add } = await newRehearsalBooth();
      const { client, teamId, eventId, userId } = scope;
      const toggled = await client.rpc('update_event_preferences', {
        p_team_id: teamId, p_event_id: eventId, p_preferences: { requireTaskProducts: false },
      });
      assert.equal(toggled.error, null);
      const ids = [await add('顾客甲')];
      async function act(action: object) {
        const roster = (await tasks()).filter(t => ids.includes(t.taskId));
        return client.rpc('execute_field_booth_action', {
          p_team_id: teamId, p_event_id: eventId, p_expected_user_id: userId, p_operation_id: crypto.randomUUID(),
          p_booth_id: boothId, p_event_day: day, p_versions: Object.fromEntries(roster.map(t => [t.taskId, t.version])),
          p_action: action,
        });
      }
      const complete = { type: 'complete_purchase', completed: true };
      assert.equal((await act({ type: 'mark', mark: 'unavailable' })).error, null);
      ids.push(await add('顾客乙'));
      assert.equal((await act(complete)).error?.code, 'SR101');
      assert.ok((await tasks()).filter(t => ids.includes(t.taskId)).every(t => !t.purchase));
      assert.equal((await act({ type: 'mark', mark })).error, null);
      assert.equal((await act(complete)).error, null);
      for (const id of ids) {
        const state = (await tasks()).find(t => t.taskId === id)!;
        assert.equal(state.purchase?.resultStatus, mark);
        assert.equal(state.purchase?.amountMinor, mark === 'partial' ? null : 0);
      }
    }
  });

  test('productless booth tasks hide product list in summary, card, detail drawer, and support manual paid amount + all 3 outcomes', async () => {
    const summary = summarizeFieldBoothTodos([productlessRow]);
    assert.deepEqual(summary.products, [], 'Productless booth summary must have no named products');
    assert.equal(summary.unpricedCount, 0, 'Productless booth must not be flagged as invalid/unpriced');

    const groups = fieldBoothProductGroups([productlessRow]);
    assert.equal(groups.length, 1, 'Wire product grouping must still keep task lines for receipt RPC');

    const states = new Map<string, FieldTaskState>([[productlessRow.taskId, {
      taskId: productlessRow.taskId,
      version: '1',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    }]]);
    const initial = initialBoothPurchaseInput([productlessRow], groups, states, { [productlessRow.taskId]: '1' });
    assert.equal(initial.outcome, 'purchased');
    assert.equal(boothAmountInput(initial, groups), '', 'Unrecorded productless booth must not prefill ¥0');

    const fullDraft = boothPurchaseSubmission({ ...initial, outcome: 'purchased', amountSource: 'manual', amount: '1500' }, groups);
    assert.equal(fullDraft.outcome, 'purchased');
    assert.equal(fullDraft.amountMinor, 1500);
    assert.equal(fullDraft.products[0].quantity, 1);

    const partialZeroDraft = boothPurchaseSubmission({ ...initial, outcome: 'partial', amountSource: 'manual', amount: '0' }, groups);
    assert.equal(partialZeroDraft.outcome, 'partial');
    assert.equal(partialZeroDraft.amountMinor, 0);
    assert.equal(partialZeroDraft.products[0].quantity, 1);

    const unavailDraft = boothPurchaseSubmission({ ...initial, outcome: 'unavailable', amountSource: 'manual', amount: '' }, groups);
    assert.equal(unavailDraft.outcome, 'unavailable');
    assert.equal(unavailDraft.amountMinor, 0);
    assert.equal(unavailDraft.products[0].quantity, 0);
    const reopened = { ...initial, counts: { [groups[0].key]: '0' }, outcome: 'partial' as const };
    assert.equal(boothPurchaseSubmission(reopened, groups).products[0].quantity, 1);

    const prepared = prepareBoothPurchasePayload(
      { teamId: 't1', eventId: 'e1', userId: 'u1' },
      [productlessRow],
      states,
      partialZeroDraft,
    );
    assert.equal(prepared.record.lines.length, 1);
    assert.equal(prepared.record.amountMinor, 0);
    assert.equal(prepared.record.outcome, 'partial');

    const server = await createServer({
      configFile: false, appType: 'custom',
      server: { middlewareMode: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as typeof import('../src/components/FieldBoothDetailSections.tsx');
      const productsMarkup = renderToStaticMarkup(createElement(FieldBoothProducts, {
        rows: [productlessRow],
        scope: { client: {} as never, teamId: 't1', eventId: 'e1', userId: 'u1' },
        states,
        onEdit() {},
      }));
      assert.equal(productsMarkup, '', 'FieldBoothProducts must auto-hide (render null) for productless booths');

      const { default: LiveFieldTaskCard } = await server.ssrLoadModule('/src/components/LiveFieldTaskCard.tsx') as typeof import('../src/components/LiveFieldTaskCard.tsx');
      const [todoGroup] = groupFieldBoothTodos([productlessRow]);
      const cardMarkup = renderToStaticMarkup(createElement(LiveFieldTaskCard, {
        group: todoGroup,
        states,
        status: 'pending',
        selected: false,
        canWrite: true,
        compact: false,
        onToggleComplete() {},
        onOpen() {},
      }));
      assert.doesNotMatch(cardMarkup, /live-field-task__products/, 'Todo card must hide product details block when no named products exist');
    } finally {
      await server.close();
    }
  });

  test('rehearsal client enforces requireTaskProducts on task_entry_add and supports productless booth lifecycle when false', async () => {
    const sandbox = createRehearsalSupabaseClient();
    const { client, teamId, eventId, userId } = sandbox;
    const signal = new AbortController().signal;
    const list = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const openRow = list.find(t => t.eventDay === REHEARSAL_DAY_1 && t.executionStatus !== 'done')!;
    const boothId = openRow.eventBoothId;

    // Default requireTaskProducts = true rejects empty items
    const blocked = await client.rpc('task_entry_add', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: crypto.randomUUID(),
      p_command: { boothId, customerName: '纯摊客户', items: [] },
    });
    assert.equal(blocked.error?.code, '22023');

    // Switch requireTaskProducts to false
    const toggled = await client.rpc('update_event_preferences', {
      p_team_id: teamId, p_event_id: eventId, p_preferences: { requireTaskProducts: false },
    });
    assert.equal(toggled.error, null);

    // Create productless task
    const added = await client.rpc('task_entry_add', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: crypto.randomUUID(),
      p_command: {
        boothId,
        boothName: '纯摊位测试社团',
        customerName: '纯摊客户',
        items: [{
          taskId: crypto.randomUUID(),
          name: '',
          quantity: 1,
          referenceUnitPriceMinor: null,
          maxUnitPriceMinor: null,
          images: [],
        }],
      },
    });
    assert.equal(added.error, null);
    assert.equal(added.data.taskIds.length, 1);
    const createdTaskId = added.data.taskIds[0] as string;

    // Record partial with ¥800 booth spend
    const updatedList = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
    const createdRow = updatedList.find(t => t.taskId === createdTaskId)!;
    assert.equal(createdRow.itemName, '');
    const snap = await loadFieldOperations(client, teamId, eventId, signal, userId);
    const stateMap = new Map(snap.tasks.map(t => [t.taskId, t]));
    const boothRows = updatedList.filter(t => t.eventBoothId === boothId && t.eventDay === REHEARSAL_DAY_1);
    const openRows = boothRows.filter(t => (stateMap.get(t.taskId)?.executionStatus ?? t.executionStatus) !== 'done');
    const groups = fieldBoothProductGroups(openRows);
    const payload = prepareBoothPurchasePayload({ teamId, eventId, userId }, openRows, stateMap, {
      outcome: 'partial',
      amountSource: 'manual',
      amountMinor: 800,
      note: '现场补货',
      images: [],
      products: groups.map(g => ({
        key: g.key,
        quantity: g.quantity,
        actualUnitPriceMinor: g.name.trim() ? g.unitPriceMinor : null,
      })),
    });
    const rec = await client.rpc('record_field_booth_purchase', {
      p_team_id: teamId, p_event_id: eventId, p_expected_user_id: userId,
      p_operation_id: crypto.randomUUID(), p_anchor_task_id: payload.anchorTaskId, p_record: payload.record,
    });
    assert.equal(rec.error, null);
  });

  test('decodePortalSnapshot accepts productless task with empty itemName', () => {
    const decoded = decodePortalSnapshot({
      portal: {
        linkId: '00000000-0000-4000-8000-000000000001',
        eventName: 'Comiket',
        eventStatus: 'active',
        eventClosed: false,
        eventFinalized: false,
        customerName: '甲',
        accessMode: 'read_only',
        effectiveCanEdit: false,
        allowRealtimeImport: false,
        cutoffLocked: false,
        writeLockReason: null,
        expiresAt: null,
        tokenHint: 'abab',
        revision: '1',
        days: ['2026-12-30'],
        frozenDays: [],
        priorityMode: 'off',
        notice: null,
        chatRooms: [],
      },
      tasks: [{
        taskId: '00000000-0000-4000-8000-000000000010',
        taskVersion: '1',
        requestId: '00000000-0000-4000-8000-000000000011',
        eventBoothId: '00000000-0000-4000-8000-000000000012',
        eventMapId: '00000000-0000-4000-8000-000000000013',
        boothIsMapped: true,
        eventDay: '2026-12-30',
        venueName: 'Big Sight',
        hallName: '東4',
        boothCode: 'A-01',
        boothName: '无商品社团',
        boothInfoUrl: null,
        itemName: '',
        quantityRequested: 1,
        unitLabel: '件',
        referenceUnitPriceMinor: null,
        maxUnitPriceMinor: null,
        priority: 'normal',
        note: null,
        demandImages: [],
        externalImages: [],
        executionStatus: 'done',
        resultStatus: 'partial',
        provisional: null,
        pendingAllocation: false,
        settlementFrozen: false,
        settlementLocationLocked: false,
        locked: false,
        lockReason: null,
        purchase: { quantity: 1, unitPriceMinor: 0, amountMinor: 0, resultStatus: 'partial' },
      }],
      catalog: null,
    });
    assert.equal(decoded.tasks.length, 1);
    assert.equal(decoded.tasks[0].itemName, '');
    assert.equal(decoded.tasks[0].purchase?.amountMinor, 0);
  });
});

describe('Wave 2-B Pillar 4: CI debounce on domain-comiket-30k-portal-sparse.test.ts', () => {
  test('30k portal sparse lookup asserts reads <= 10100, mean < 2 ms, and max < 25 ms', async () => {
    const src = await readFile(new URL('./domain-comiket-30k-portal-sparse.test.ts', import.meta.url), 'utf8');
    assert.match(src, /assert\.ok\(reads <= 10100\)/);
    assert.match(src, /mean < 2/);
    assert.match(src, /max < 25/);
  });
});
