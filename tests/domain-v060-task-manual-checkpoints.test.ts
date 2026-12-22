import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import {
  TASK_CHECKPOINT_FORMAT,
  buildCheckpointExportFilename,
  buildCheckpointTasks,
  collectCheckpointDays,
  createTaskCheckpoint,
  diffCheckpointAgainstCurrent,
  filterCheckpointDiffByDay,
  parseTaskCheckpointJson,
  serializeTaskCheckpoint,
  type CheckpointTaskSnapshot,
} from '../src/lib/task-manual-checkpoints.ts';
import {
  TASK_CHECKPOINTS_DB_NAME,
  createMemoryTaskCheckpointStore,
} from '../src/lib/task-manual-checkpoints-store.ts';

function makeDemandTask(taskId: string, overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId,
    requestId: `req-${taskId}`,
    eventMapId: 'map-1',
    eventBoothId: `booth-${taskId}`,
    eventDay: '2026-12-30',
    venueName: '东京国际展示场',
    hallName: '东1展厅',
    boothCode: 'A-01a',
    boothName: '示例社团',
    customerRef: `cust-${taskId}`,
    customerName: '客户甲',
    itemName: '新刊套装',
    quantityRequested: 2,
    unitLabel: '件',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'normal',
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

function makeFieldState(taskId: string, overrides: Partial<FieldTaskState> = {}): FieldTaskState {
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

function makeSnapshot(taskId: string, overrides: Partial<CheckpointTaskSnapshot> = {}): CheckpointTaskSnapshot {
  return {
    taskId,
    eventDay: '2026-12-30',
    venueName: '东京国际展示场',
    hallName: '东1展厅',
    boothCode: 'A-01a',
    boothName: '示例社团',
    customerName: '客户甲',
    itemName: '新刊套装',
    quantityRequested: 2,
    unitLabel: '件',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'normal',
    note: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    purchasedQuantity: null,
    actualUnitPriceMinor: null,
    actualAmountMinor: null,
    recordedAt: null,
    ...overrides,
  };
}

test('buildCheckpointTasks preserves ¥0 freebie prices vs null, blank productless itemName, and actual purchase data', () => {
  const demandTasks: CloudDemandTask[] = [
    makeDemandTask('t-freebie', {
      itemName: '無料配布折页',
      referenceUnitPriceMinor: 0,
      maxUnitPriceMinor: 0,
      quantityRequested: 1,
      priority: 'high',
    }),
    makeDemandTask('t-productless', {
      itemName: '',
      boothName: '  纯摊位社团  ',
      referenceUnitPriceMinor: null,
      maxUnitPriceMinor: null,
      quantityRequested: 3,
      unitLabel: '份',
    }),
    makeDemandTask('t-purchased', {
      itemName: '限定画集',
      referenceUnitPriceMinor: 2500,
      maxUnitPriceMinor: 3000,
      quantityRequested: 2,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    }),
  ];

  const fieldStates: FieldTaskState[] = [
    makeFieldState('t-freebie', {
      executionStatus: 'queuing',
      resultStatus: 'not_recorded',
    }),
    makeFieldState('t-purchased', {
      executionStatus: 'done',
      resultStatus: 'partial',
      purchase: {
        id: 'pur-1',
        quantity: 1,
        unitPriceMinor: 2600,
        amountMinor: 2600,
        note: '限购一本',
        resultStatus: 'partial',
        recordedBy: 'runner-1',
        recordedAt: '2026-12-30T02:15:00Z',
      },
    }),
  ];

  const snapshots = buildCheckpointTasks(demandTasks, fieldStates);
  const byId = new Map(snapshots.map(item => [item.taskId, item]));

  const freebie = byId.get('t-freebie')!;
  assert.equal(freebie.referenceUnitPriceMinor, 0);
  assert.equal(freebie.maxUnitPriceMinor, 0);
  assert.equal(freebie.executionStatus, 'queuing');
  assert.equal(freebie.purchasedQuantity, null);
  assert.equal(freebie.actualAmountMinor, null);

  const productless = byId.get('t-productless')!;
  assert.equal(productless.itemName, '');
  assert.equal(productless.boothName, '纯摊位社团');
  assert.equal(productless.referenceUnitPriceMinor, null);
  assert.equal(productless.maxUnitPriceMinor, null);
  assert.equal(productless.unitLabel, '份');

  const purchased = byId.get('t-purchased')!;
  assert.equal(purchased.executionStatus, 'done');
  assert.equal(purchased.resultStatus, 'partial');
  assert.equal(purchased.purchasedQuantity, 1);
  assert.equal(purchased.actualUnitPriceMinor, 2600);
  assert.equal(purchased.actualAmountMinor, 2600);
  assert.equal(purchased.recordedAt, '2026-12-30T02:15:00Z');
});

test('diffCheckpointAgainstCurrent accurately classifies added, removed, spec changed, purchaseProgress, combined, and unchanged tasks', () => {
  const baseline: CheckpointTaskSnapshot[] = [
    makeSnapshot('t-unchanged'),
    makeSnapshot('t-removed', { boothCode: 'B-09b', itemName: '已撤回周边' }),
    makeSnapshot('t-spec-only', {
      eventDay: '2026-12-30',
      hallName: '东1展厅',
      boothCode: 'A-01a',
      boothName: '旧社团名',
      customerName: '客户甲',
      itemName: '新刊A',
      quantityRequested: 1,
      referenceUnitPriceMinor: 0,
      maxUnitPriceMinor: null,
      priority: 'normal',
    }),
    makeSnapshot('t-price-zero-to-null', {
      referenceUnitPriceMinor: 0,
      maxUnitPriceMinor: 500,
    }),
    makeSnapshot('t-purchase-only', {
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      purchasedQuantity: null,
      actualUnitPriceMinor: null,
      actualAmountMinor: null,
    }),
    makeSnapshot('t-both', {
      quantityRequested: 2,
      referenceUnitPriceMinor: 1000,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      purchasedQuantity: null,
      actualUnitPriceMinor: null,
      actualAmountMinor: null,
    }),
  ];

  const current: CheckpointTaskSnapshot[] = [
    makeSnapshot('t-unchanged'),
    makeSnapshot('t-added', { eventDay: '2026-12-31', boothCode: '西C-05a', itemName: '临时加单' }),
    makeSnapshot('t-spec-only', {
      eventDay: '2026-12-31',
      hallName: '东2展厅',
      boothCode: 'A-02b',
      boothName: '新社团名',
      customerName: '客户乙',
      itemName: '新刊A 豪华版',
      quantityRequested: 3,
      referenceUnitPriceMinor: 500,
      maxUnitPriceMinor: 800,
      priority: 'must',
    }),
    makeSnapshot('t-price-zero-to-null', {
      referenceUnitPriceMinor: null,
      maxUnitPriceMinor: 0,
    }),
    makeSnapshot('t-purchase-only', {
      executionStatus: 'done',
      resultStatus: 'purchased',
      purchasedQuantity: 2,
      actualUnitPriceMinor: 1500,
      actualAmountMinor: 3000,
      recordedAt: '2026-12-30T04:00:00Z',
    }),
    makeSnapshot('t-both', {
      quantityRequested: 4,
      referenceUnitPriceMinor: 1200,
      executionStatus: 'done',
      resultStatus: 'partial',
      purchasedQuantity: 2,
      actualUnitPriceMinor: 1200,
      actualAmountMinor: 2400,
      recordedAt: '2026-12-30T05:00:00Z',
    }),
  ];

  const diff = diffCheckpointAgainstCurrent(baseline, current);

  assert.deepEqual(diff.added.map(t => t.taskId), ['t-added']);
  assert.deepEqual(diff.removed.map(t => t.taskId), ['t-removed']);
  assert.equal(diff.unchangedCount, 1);

  assert.deepEqual(diff.changed.map(item => item.taskId).sort(), ['t-both', 't-price-zero-to-null', 't-spec-only']);
  assert.deepEqual(diff.purchaseProgress.map(item => item.taskId).sort(), ['t-both', 't-purchase-only']);

  // Verify every single spec field delta on t-spec-only
  const specOnly = diff.changed.find(item => item.taskId === 't-spec-only')!;
  assert.equal(specOnly.hasBothSpecAndPurchaseChanges, false);
  const specFields = new Map(specOnly.deltas.map(d => [d.field, d]));
  assert.equal(specFields.get('eventDay')?.beforeRaw, '2026-12-30');
  assert.equal(specFields.get('eventDay')?.afterRaw, '2026-12-31');
  assert.equal(specFields.get('hallName')?.afterRaw, '东2展厅');
  assert.equal(specFields.get('boothCode')?.afterRaw, 'A-02b');
  assert.equal(specFields.get('boothName')?.afterRaw, '新社团名');
  assert.equal(specFields.get('customerName')?.afterRaw, '客户乙');
  assert.equal(specFields.get('itemName')?.afterRaw, '新刊A 豪华版');
  assert.equal(specFields.get('quantityRequested')?.beforeRaw, 1);
  assert.equal(specFields.get('quantityRequested')?.afterRaw, 3);
  assert.equal(specFields.get('referenceUnitPriceMinor')?.beforeRaw, 0);
  assert.equal(specFields.get('referenceUnitPriceMinor')?.afterRaw, 500);
  assert.equal(specFields.get('maxUnitPriceMinor')?.beforeRaw, null);
  assert.equal(specFields.get('maxUnitPriceMinor')?.afterRaw, 800);
  assert.equal(specFields.get('priority')?.beforeRaw, 'normal');
  assert.equal(specFields.get('priority')?.afterRaw, 'must');

  // Verify ¥0 vs null is strictly distinguished both ways
  const zeroToNull = diff.changed.find(item => item.taskId === 't-price-zero-to-null')!;
  const zeroRefDelta = zeroToNull.deltas.find(d => d.field === 'referenceUnitPriceMinor')!;
  assert.equal(zeroRefDelta.beforeRaw, 0);
  assert.equal(zeroRefDelta.afterRaw, null);
  assert.notEqual(zeroRefDelta.beforeText, zeroRefDelta.afterText);
  const maxToZeroDelta = zeroToNull.deltas.find(d => d.field === 'maxUnitPriceMinor')!;
  assert.equal(maxToZeroDelta.beforeRaw, 500);
  assert.equal(maxToZeroDelta.afterRaw, 0);

  // Verify purchaseProgress deltas
  const purchaseOnly = diff.purchaseProgress.find(item => item.taskId === 't-purchase-only')!;
  assert.equal(purchaseOnly.hasBothSpecAndPurchaseChanges, false);
  const purFields = new Map(purchaseOnly.deltas.map(d => [d.field, d]));
  assert.equal(purFields.get('resultStatus')?.beforeRaw, 'not_recorded');
  assert.equal(purFields.get('resultStatus')?.afterRaw, 'purchased');
  assert.equal(purFields.get('executionStatus')?.beforeRaw, 'assigned');
  assert.equal(purFields.get('executionStatus')?.afterRaw, 'done');
  assert.equal(purFields.get('purchasedQuantity')?.beforeRaw, null);
  assert.equal(purFields.get('purchasedQuantity')?.afterRaw, 2);
  assert.equal(purFields.get('actualUnitPriceMinor')?.afterRaw, 1500);
  assert.equal(purFields.get('actualAmountMinor')?.afterRaw, 3000);

  // Verify combined spec + purchase change flagged in both lists
  const bothChanged = diff.changed.find(item => item.taskId === 't-both')!;
  const bothPurchase = diff.purchaseProgress.find(item => item.taskId === 't-both')!;
  assert.equal(bothChanged.hasBothSpecAndPurchaseChanges, true);
  assert.equal(bothPurchase.hasBothSpecAndPurchaseChanges, true);

  // Summary counts
  assert.deepEqual(diff.summary, {
    baselineCount: 6,
    currentCount: 6,
    addedCount: 1,
    removedCount: 1,
    changedCount: 3,
    purchaseProgressCount: 2,
    unchangedCount: 1,
    totalDiffItems: 7,
  });

  // Identical snapshots yield zero diffs
  const identical = diffCheckpointAgainstCurrent(baseline, baseline);
  assert.equal(identical.summary.totalDiffItems, 0);
  assert.equal(identical.unchangedCount, baseline.length);
  assert.equal(identical.added.length, 0);
  assert.equal(identical.removed.length, 0);
  assert.equal(identical.changed.length, 0);
  assert.equal(identical.purchaseProgress.length, 0);

  // Day filter preserves cross-day relocation inside both origin and destination day
  const days = collectCheckpointDays(baseline, current);
  assert.deepEqual(days, ['2026-12-30', '2026-12-31']);
  const day2Diff = filterCheckpointDiffByDay(diff, '2026-12-31');
  assert.deepEqual(day2Diff.added.map(t => t.taskId), ['t-added']);
  assert.equal(day2Diff.changed.some(item => item.taskId === 't-spec-only'), true);
});

test('checkpoint JSON export/import round-trips strictly, rejects malformed payloads, and warns on cross-event import', () => {
  const checkpoint = createTaskCheckpoint({
    checkpointId: 'cp-12345678-abcd',
    teamId: 'team-alpha',
    eventId: 'event-c109',
    createdAt: '2026-12-29T14:30:00Z',
    createdBy: 'user-owner',
    note: '截单锁定前核对',
    tasks: [makeSnapshot('t1', { referenceUnitPriceMinor: 0, itemName: '' })],
  });

  assert.equal(checkpoint.format, TASK_CHECKPOINT_FORMAT);
  assert.equal(checkpoint.taskCount, 1);

  const filename = buildCheckpointExportFilename(checkpoint);
  assert.match(filename, /^sokubuy-checkpoint-\d{8}-\d{4}-cp-12345\.json$/i);

  const json = serializeTaskCheckpoint(checkpoint);
  const sameEvent = parseTaskCheckpointJson(json, { teamId: 'team-alpha', eventId: 'event-c109' });
  assert.equal(sameEvent.ok, true);
  if (sameEvent.ok) {
    assert.deepEqual(sameEvent.checkpoint, checkpoint);
    assert.equal(sameEvent.crossEventWarning, null);
  }

  const crossEvent = parseTaskCheckpointJson(json, { teamId: 'team-alpha', eventId: 'event-other' });
  assert.equal(crossEvent.ok, true);
  if (crossEvent.ok) {
    assert.ok(crossEvent.crossEventWarning && crossEvent.crossEventWarning.length > 0);
  }

  // Malformed payloads must be rejected cleanly
  for (const bad of [
    '',
    '{not json',
    '[]',
    JSON.stringify({ format: 'wrong.v1', tasks: [] }),
    JSON.stringify({ ...checkpoint, taskCount: 99 }),
    JSON.stringify({ ...checkpoint, createdAt: 'not-a-date' }),
    JSON.stringify({ ...checkpoint, tasks: [{ ...checkpoint.tasks[0], quantityRequested: -1 }] }),
    JSON.stringify({ ...checkpoint, tasks: [{ ...checkpoint.tasks[0], referenceUnitPriceMinor: -10 }] }),
    JSON.stringify({ ...checkpoint, tasks: [checkpoint.tasks[0], checkpoint.tasks[0]] }),
  ]) {
    const res = parseTaskCheckpointJson(bad, { teamId: 'team-alpha', eventId: 'event-c109' });
    assert.equal(res.ok, false, `Expected failure for payload: ${bad.slice(0, 80)}`);
  }
});

test('local checkpoint store isolates checkpoints strictly by (teamId, eventId) on list and delete', async () => {
  assert.equal(TASK_CHECKPOINTS_DB_NAME, 'sokubuy-task-manual-checkpoints');
  const store = createMemoryTaskCheckpointStore();

  const cpA1 = createTaskCheckpoint({
    checkpointId: 'cp-a1',
    teamId: 'team-1',
    eventId: 'event-a',
    createdAt: '2026-12-29T01:00:00Z',
    createdBy: 'u1',
    note: 'A 第一次',
    tasks: [makeSnapshot('a1')],
  });
  const cpA2 = createTaskCheckpoint({
    checkpointId: 'cp-a2',
    teamId: 'team-1',
    eventId: 'event-a',
    createdAt: '2026-12-29T02:00:00Z',
    createdBy: 'u1',
    note: 'A 第二次',
    tasks: [makeSnapshot('a1'), makeSnapshot('a2')],
  });
  const cpB1 = createTaskCheckpoint({
    checkpointId: 'cp-b1',
    teamId: 'team-1',
    eventId: 'event-b',
    createdAt: '2026-12-29T03:00:00Z',
    createdBy: 'u1',
    note: 'B 独立活动',
    tasks: [makeSnapshot('b1')],
  });

  await store.save({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' }, cpA1);
  await store.save({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' }, cpA2);
  await store.save({ userId: 'u1', teamId: 'team-1', eventId: 'event-b' }, cpB1);

  const listA = await store.list({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' });
  const listB = await store.list({ userId: 'u1', teamId: 'team-1', eventId: 'event-b' });
  const listOtherTeam = await store.list({ userId: 'u1', teamId: 'team-2', eventId: 'event-a' });
  const listOtherUser = await store.list({ userId: 'u2', teamId: 'team-1', eventId: 'event-a' });

  // Newest first and strictly scoped by (userId, teamId, eventId)
  assert.deepEqual(listA.map(c => c.checkpointId), ['cp-a2', 'cp-a1']);
  assert.deepEqual(listB.map(c => c.checkpointId), ['cp-b1']);
  assert.deepEqual(listOtherTeam, []);
  assert.deepEqual(listOtherUser, [], 'Different account on same browser must not read prior account checkpoints');

  // Cross-event and cross-account delete must be ignored
  const wrongDelete = await store.remove({ userId: 'u1', teamId: 'team-1', eventId: 'event-b' }, 'cp-a1');
  assert.equal(wrongDelete, false);
  const wrongUserDelete = await store.remove({ userId: 'u2', teamId: 'team-1', eventId: 'event-a' }, 'cp-a1');
  assert.equal(wrongUserDelete, false);
  assert.equal((await store.list({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' })).length, 2);

  // Scoped delete removes only target checkpoint in matching account + event
  const okDelete = await store.remove({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' }, 'cp-a1');
  assert.equal(okDelete, true);
  assert.deepEqual((await store.list({ userId: 'u1', teamId: 'team-1', eventId: 'event-a' })).map(c => c.checkpointId), ['cp-a2']);
  assert.deepEqual((await store.list({ userId: 'u1', teamId: 'team-1', eventId: 'event-b' })).map(c => c.checkpointId), ['cp-b1']);
});

test('SSR red-line guard: TaskManualCheckpoints renders zero rollback/overwrite controls and respects canManage; FieldTaskActivityLog hides tabs when taskId is set', async () => {
  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  try {
    const [{ default: TaskManualCheckpoints }, { default: FieldTaskActivityLog }] = await Promise.all([
      server.ssrLoadModule('/src/components/TaskManualCheckpoints.tsx'),
      server.ssrLoadModule('/src/components/FieldTaskActivityLog.tsx'),
    ]);

    const fakeScope = {
      client: {} as never,
      userId: 'u-1',
      teamId: 'team-1',
      eventId: 'event-1',
    };
    const savedCheckpoint = createTaskCheckpoint({
      checkpointId: 'cp-ssr-1',
      teamId: 'team-1',
      eventId: 'event-1',
      createdAt: '2026-12-30T01:00:00Z',
      createdBy: 'u-1',
      note: '开场前核对',
      tasks: [makeSnapshot('t1', { quantityRequested: 1 })],
    });
    const currentTasks = [
      makeSnapshot('t1', { quantityRequested: 3, resultStatus: 'purchased', purchasedQuantity: 3, actualAmountMinor: 4500 }),
      makeSnapshot('t2', { boothCode: 'B-02b', itemName: '新增挂件' }),
    ];

    // 1. Manager view: shows save button, checkpoint card, diff categories, read-only badge, and ZERO rollback/restore buttons
    const managerHtml = renderToStaticMarkup(createElement(TaskManualCheckpoints, {
      ...fakeScope,
      canManage: true,
      onTask: () => {},
      initialCheckpoints: [savedCheckpoint],
      initialCurrentTasks: currentTasks,
    }));
    assert.match(managerHtml, /保存当前检查点/);
    assert.match(managerHtml, /导入 JSON/);
    assert.match(managerHtml, /开场前核对/);
    assert.match(managerHtml, /只读/);
    assert.match(managerHtml, /新增任务/);
    assert.match(managerHtml, /摊位／数量／价格/);
    assert.match(managerHtml, /实购进展/);
    assert.match(managerHtml, /B-02b/);
    assert.match(managerHtml, /查看任务/);
    const buttonTexts = [...managerHtml.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/giu)].map(m =>
      m[1].replace(/<[^>]+>/gu, '').trim(),
    );
    for (const label of buttonTexts) {
      assert.doesNotMatch(label, /恢复|回滚|覆写|还原|覆盖|restore|rollback|overwrite/iu, `Forbidden mutation button detected: ${label}`);
    }

    // 2. Non-manager view: hides save & delete buttons while still allowing read-only diff & JSON import
    const memberHtml = renderToStaticMarkup(createElement(TaskManualCheckpoints, {
      ...fakeScope,
      canManage: false,
      initialCheckpoints: [savedCheckpoint],
      initialCurrentTasks: currentTasks,
    }));
    assert.doesNotMatch(memberHtml, /保存当前检查点/);
    assert.doesNotMatch(memberHtml, />删除</);
    assert.match(memberHtml, /导入 JSON/);
    assert.match(memberHtml, /开场前核对/);

    // 3. FieldTaskActivityLog shows [变更流水 | 手动检查点] tabs when !taskId, hides them when taskId is set, and lazy-loads TaskManualCheckpoints
    const activityLogSource = readFileSync(join(process.cwd(), 'src', 'components', 'FieldTaskActivityLog.tsx'), 'utf8');
    assert.match(activityLogSource, /lazy\(\(\)\s*=>\s*import\(['"]\.\/TaskManualCheckpoints\.tsx['"]\)\)/);
    const eventLogHtml = renderToStaticMarkup(createElement(FieldTaskActivityLog, fakeScope));
    assert.match(eventLogHtml, /role="tablist"/);
    assert.match(eventLogHtml, /变更流水/);
    assert.match(eventLogHtml, /手动检查点/);

    const singleTaskLogHtml = renderToStaticMarkup(createElement(FieldTaskActivityLog, {
      ...fakeScope,
      taskId: 'task-single-1',
    }));
    assert.doesNotMatch(singleTaskLogHtml, /role="tablist"/);
    assert.doesNotMatch(singleTaskLogHtml, /手动检查点/);
  } finally {
    await server.close();
  }
});

test('all newly created checkpoint source files stay <= 350 lines and contain no write RPCs', () => {
  const libDir = join(process.cwd(), 'src', 'lib');
  const compDir = join(process.cwd(), 'src', 'components');
  const libFiles = readdirSync(libDir).filter(name => /^task-manual-checkpoints.*\.ts$/u.test(name));
  const compFiles = readdirSync(compDir).filter(name => /^TaskManualCheckpoints.*\.tsx$/u.test(name));

  assert.ok(libFiles.length >= 1, 'Expected at least one src/lib/task-manual-checkpoints*.ts file');
  assert.ok(compFiles.length >= 1, 'Expected at least one src/components/TaskManualCheckpoints*.tsx file');

  for (const [dir, files] of [[libDir, libFiles], [compDir, compFiles]] as const) {
    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      const lineCount = content.split(/\r?\n/u).length;
      assert.ok(lineCount <= 350, `${file} has ${lineCount} lines (must be <= 350)`);
      assert.doesNotMatch(content, /executeFieldOperation|commitCloudDemand|\.rpc\s*\(/u, `${file} must not invoke write RPCs`);
    }
  }
});

test('diff tracks venueName/unitLabel changes, formats per-side units, and labels null actual prices by purchasedQuantity', () => {
  const baseTask = buildCheckpointTasks(
    [makeDemandTask('t-vu', { venueName: '東京ビッグサイト', hallName: '東1ホール', unitLabel: '册', quantityRequested: 2 })],
    [makeFieldState('t-vu', { resultStatus: 'not_recorded', executionStatus: 'assigned', purchase: null })],
  );
  const currTask = buildCheckpointTasks(
    [makeDemandTask('t-vu', { venueName: '有明GYM-EX', hallName: '東1ホール', unitLabel: '套', quantityRequested: 3 })],
    [makeFieldState('t-vu', {
      resultStatus: 'purchased',
      executionStatus: 'done',
      purchase: {
        id: 'p-vu', quantity: 3, unitPriceMinor: 500, amountMinor: 1500,
        note: '', resultStatus: 'purchased', recordedBy: 'u1', recordedAt: '2026-12-30T03:00:00Z',
      },
    })],
  );
  const diff1 = diffCheckpointAgainstCurrent(baseTask, currTask);
  assert.equal(diff1.changed.length, 1);
  const specFields = new Map(diff1.changed[0]!.deltas.map(d => [d.field, d]));
  assert.equal(specFields.get('venueName')?.beforeText, '東京ビッグサイト');
  assert.equal(specFields.get('venueName')?.afterText, '有明GYM-EX');
  assert.equal(specFields.get('unitLabel')?.beforeText, '册');
  assert.equal(specFields.get('unitLabel')?.afterText, '套');
  assert.equal(specFields.get('quantityRequested')?.beforeText, '2 册');
  assert.equal(specFields.get('quantityRequested')?.afterText, '3 套');

  const purFields1 = new Map(diff1.purchaseProgress[0]!.deltas.map(d => [d.field, d]));
  assert.equal(purFields1.get('actualUnitPriceMinor')?.beforeText, '未记录');
  assert.equal(purFields1.get('actualUnitPriceMinor')?.afterText, '¥500');

  // Sold-out correction (qty 0, null price) must display '—', while bought-without-price (qty > 0, null price) shows '待补价'
  const soldOutTask = buildCheckpointTasks(
    [makeDemandTask('t-vu', { venueName: '有明GYM-EX', hallName: '東1ホール', unitLabel: '套', quantityRequested: 3 })],
    [makeFieldState('t-vu', {
      resultStatus: 'unavailable',
      executionStatus: 'done',
      purchase: {
        id: 'p-vu2', quantity: 0, unitPriceMinor: null, amountMinor: null,
        note: '', resultStatus: 'unavailable', recordedBy: 'u1', recordedAt: '2026-12-30T03:10:00Z',
      },
    })],
  );
  const diff2 = diffCheckpointAgainstCurrent(currTask, soldOutTask);
  const purFields2 = new Map(diff2.purchaseProgress[0]!.deltas.map(d => [d.field, d]));
  assert.equal(purFields2.get('actualUnitPriceMinor')?.beforeText, '¥500');
  assert.equal(purFields2.get('actualUnitPriceMinor')?.afterText, '—');

  const pendingPriceTask = buildCheckpointTasks(
    [makeDemandTask('t-vu', { venueName: '有明GYM-EX', hallName: '東1ホール', unitLabel: '套', quantityRequested: 3 })],
    [makeFieldState('t-vu', {
      resultStatus: 'purchased',
      executionStatus: 'done',
      purchase: {
        id: 'p-vu3', quantity: 2, unitPriceMinor: null, amountMinor: null,
        note: '', resultStatus: 'purchased', recordedBy: 'u1', recordedAt: '2026-12-30T03:15:00Z',
      },
    })],
  );
  const diff3 = diffCheckpointAgainstCurrent(currTask, pendingPriceTask);
  const purFields3 = new Map(diff3.purchaseProgress[0]!.deltas.map(d => [d.field, d]));
  assert.equal(purFields3.get('actualUnitPriceMinor')?.afterText, '待补价');

  // Rehearsal reset IDB purge list must include sokubuy-task-manual-checkpoints
  const rehearsalClientSource = readFileSync(join(process.cwd(), 'src', 'lib', 'rehearsal-field-client.ts'), 'utf8');
  assert.match(rehearsalClientSource, /dbName:\s*'sokubuy-task-manual-checkpoints'/);
});
