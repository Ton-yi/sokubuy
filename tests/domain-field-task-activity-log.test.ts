import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { taskActivityFilters, type TaskActivityKind } from '../src/lib/field-task-activity-log.ts';
import {
  activityFilterOptions,
  classifyActivityEntry,
  commandLabels,
  formatJstTimeParts,
  formatLoadedCount,
  formatRemovedPurchaseAudit,
  formatTaskLocation,
  getActivityActionLabel,
  getActorInitial,
  getTaskMetaBadges,
  getTaskResultTone,
  groupEntriesByJstDate,
  invalidJstDateKey,
  summarizeEntryTasks,
  unknownActionLabel,
} from '../src/lib/field-task-activity-log-view.ts';

function readRepoFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

test('formatJstTimeParts converts UTC timestamps into Asia/Tokyo calendar dates and handles invalid input', () => {
  // 2026-12-07T15:30:05Z === 2026-12-08 00:30:05 JST (Tuesday)
  assert.deepEqual(formatJstTimeParts('2026-12-07T15:30:05Z'), {
    dateKey: '2026-12-08',
    dateLabel: '2026-12-08（周二）',
    timeText: '00:30:05',
    fullText: '2026-12-08 00:30:05 JST',
  });

  // 2026-12-07T14:59:59Z === 2026-12-07 23:59:59 JST (Monday)
  assert.deepEqual(formatJstTimeParts('2026-12-07T14:59:59Z'), {
    dateKey: '2026-12-07',
    dateLabel: '2026-12-07（周一）',
    timeText: '23:59:59',
    fullText: '2026-12-07 23:59:59 JST',
  });

  // Explicit offset timestamp preserved accurately in JST
  assert.equal(formatJstTimeParts('2026-12-06T09:05:01+09:00').dateLabel, '2026-12-06（周日）');
  assert.equal(formatJstTimeParts('2026-12-06T09:05:01+09:00').timeText, '09:05:01');

  for (const invalid of ['', '   ', 'not-a-date', null, undefined]) {
    assert.deepEqual(formatJstTimeParts(invalid), {
      dateKey: invalidJstDateKey,
      dateLabel: '日期未知',
      timeText: '--:--:--',
      fullText: '时间未知',
    });
  }
});

test('groupEntriesByJstDate buckets entries by JST date with unique group keys preserving order', () => {
  assert.deepEqual(groupEntriesByJstDate([]), []);

  const entries = [
    { id: 'a', occurredAt: '2026-12-08T01:00:00Z' }, // 2026-12-08 10:00 JST
    { id: 'b', occurredAt: '2026-12-07T15:00:00Z' }, // 2026-12-08 00:00 JST (same JST day)
    { id: 'c', occurredAt: '2026-12-07T14:59:59Z' }, // 2026-12-07 23:59 JST (prev JST day)
    { id: 'd', occurredAt: '2026-12-08T02:00:00Z' }, // non-contiguous 2026-12-08 -> coalesced into first group
    { id: 'e', occurredAt: 'invalid-ts' },
  ];

  const groups = groupEntriesByJstDate(entries);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].dateKey, '2026-12-08');
  assert.equal(groups[0].dateLabel, '2026-12-08（周二）');
  assert.deepEqual(groups[0].entries.map(item => item.id), ['a', 'b', 'd']);

  assert.equal(groups[1].dateKey, '2026-12-07');
  assert.deepEqual(groups[1].entries.map(item => item.id), ['c']);

  assert.equal(groups[2].dateKey, invalidJstDateKey);
  assert.deepEqual(groups[2].entries.map(item => item.id), ['e']);
});

test('classifyActivityEntry distinguishes customer portal, removal, settlement, comment, demand, purchase and field ops', () => {
  // Customer portal actions (distinct portal badge; remove is destructive)
  assert.deepEqual(classifyActivityEntry({ command: 'customer_portal_add', kind: 'created' }), {
    category: 'portal',
    label: '客户自主',
    tone: 'portal',
    isCustomerPortal: true,
    isDestructive: false,
  });
  assert.deepEqual(classifyActivityEntry({ command: 'customer_portal_edit', kind: 'created' }), {
    category: 'portal',
    label: '客户自主',
    tone: 'portal',
    isCustomerPortal: true,
    isDestructive: false,
  });
  assert.deepEqual(classifyActivityEntry({ command: 'customer_portal_remove', kind: 'removed' }), {
    category: 'portal',
    label: '客户自主',
    tone: 'portal',
    isCustomerPortal: true,
    isDestructive: true,
  });

  // Removals
  assert.deepEqual(classifyActivityEntry({ command: 'field_task_remove', kind: 'removed' }), {
    category: 'removed',
    label: '删除',
    tone: 'danger',
    isCustomerPortal: false,
    isDestructive: true,
  });
  assert.deepEqual(classifyActivityEntry({ command: 'field_comment_remove', kind: 'comment' }), {
    category: 'removed',
    label: '删除',
    tone: 'danger',
    isCustomerPortal: false,
    isDestructive: true,
  });

  // Settlement & comments
  assert.equal(classifyActivityEntry({ command: 'field_formal_settlement_freeze', kind: 'settlement' }).category, 'settlement');
  assert.equal(classifyActivityEntry({ command: 'field_formal_settlement_freeze', kind: 'settlement' }).tone, 'warn');
  assert.equal(classifyActivityEntry({ command: 'field_comment_add', kind: 'comment' }).category, 'comment');
  assert.equal(classifyActivityEntry({ command: 'field_comment_add', kind: 'comment' }).tone, 'neutral');

  // Demand creation & edits
  for (const command of ['commit_demand_import', 'task_entry_add', 'task_booth_edit', 'field_add', 'field_task_edit']) {
    const res = classifyActivityEntry({ command, kind: 'location' });
    assert.equal(res.category, 'demand');
    assert.equal(res.tone, 'accent');
    assert.equal(res.isCustomerPortal, false);
    assert.equal(res.isDestructive, false);
  }

  // Purchase vs other field operations
  assert.equal(classifyActivityEntry({ command: 'field_booth_purchase', kind: 'purchase' }).category, 'purchase');
  assert.equal(classifyActivityEntry({ command: 'field_booth_purchase', kind: 'purchase' }).tone, 'ok');

  assert.equal(classifyActivityEntry({ command: 'field_task_assign', kind: 'assignment' }).label, '任务指派');
  assert.equal(classifyActivityEntry({ command: 'field_mark', kind: 'mark' }).label, '状态标记');
  assert.equal(classifyActivityEntry({ command: 'field_task_relocate', kind: 'location' }).label, '调整位置');
  assert.equal(classifyActivityEntry({ command: 'field_task_images', kind: 'images' }).label, '任务图片');

  // Unknown kind fallback (prototype-safe)
  const fallback = classifyActivityEntry({ command: 'constructor', kind: 'toString' as TaskActivityKind });
  assert.equal(fallback.category, 'field');
  assert.equal(fallback.tone, 'info');
  assert.equal(fallback.label, '现场操作');
});

test('getActivityActionLabel covers all known commands and falls back safely', () => {
  assert.equal(Object.keys(commandLabels).length, 31);
  assert.equal(getActivityActionLabel({ command: 'customer_portal_remove', kind: 'removed' }), '客户自主撤回需求');
  assert.equal(getActivityActionLabel({ command: 'field_formal_settlement_freeze', kind: 'settlement' }), '确认并冻结当日结算');
  assert.equal(getActivityActionLabel({ command: 'unknown_future_cmd', kind: 'purchase' }), taskActivityFilters.purchase);
  assert.equal(getActivityActionLabel({ command: 'constructor', kind: 'toString' as TaskActivityKind }), unknownActionLabel);
});

test('formatTaskLocation detects booth/day relocations and formats single contexts cleanly', () => {
  assert.deepEqual(formatTaskLocation({
    eventDay: 'Day1',
    boothCode: '东A-01a',
    toEventDay: 'Day2',
    toBoothCode: '西B-12b',
  }), {
    from: 'Day1 · 东A-01a',
    to: 'Day2 · 西B-12b',
    isRelocated: true,
    display: 'Day1 · 东A-01a → Day2 · 西B-12b',
  });

  // Same origin & destination is NOT a relocation
  assert.deepEqual(formatTaskLocation({
    eventDay: 'Day1',
    boothCode: '东A-01a',
    toEventDay: 'Day1',
    toBoothCode: '东A-01a',
  }), {
    from: 'Day1 · 东A-01a',
    to: 'Day1 · 东A-01a',
    isRelocated: false,
    display: 'Day1 · 东A-01a',
  });

  // Partial fields
  assert.equal(formatTaskLocation({ boothCode: '南1-03' }).display, '南1-03');
  assert.equal(formatTaskLocation({ toEventDay: 'Day2' }).display, 'Day2');
  assert.equal(formatTaskLocation({}).display, '');
});

test('getTaskResultTone and getTaskMetaBadges map purchase results and ignore non-finite counts', () => {
  assert.deepEqual(getTaskResultTone('purchased'), { label: '买全', tone: 'ok' });
  assert.deepEqual(getTaskResultTone('partial'), { label: '少货', tone: 'warn' });
  assert.deepEqual(getTaskResultTone('unavailable'), { label: '无货', tone: 'danger' });
  assert.deepEqual(getTaskResultTone('cancelled'), { label: '取消', tone: 'muted' });
  assert.equal(getTaskResultTone('constructor'), null);
  assert.equal(getTaskResultTone(undefined), null);

  assert.deepEqual(getTaskMetaBadges({
    markCleared: true,
    quantity: 3,
    assigneeCount: 2,
    imageCount: 4,
  }), [
    { key: 'markCleared', label: '清除购买标记', tone: 'muted' },
    { key: 'quantity', label: '数量 3', tone: 'neutral' },
    { key: 'assigneeCount', label: '已指派 2 人', tone: 'neutral' },
    { key: 'imageCount', label: '4 张图片', tone: 'neutral' },
  ]);

  assert.deepEqual(getTaskMetaBadges({
    quantity: 0,
    assigneeCount: 0,
    imageCount: 0,
  }), [
    { key: 'quantity', label: '数量 0', tone: 'neutral' },
    { key: 'assigneeCount', label: '清除指派', tone: 'muted' },
    { key: 'imageCount', label: '0 张图片', tone: 'neutral' },
  ]);

  // Defensive check against unexpected null/NaN payloads
  assert.deepEqual(getTaskMetaBadges({
    quantity: null as unknown as number,
    assigneeCount: Number.NaN,
    imageCount: Number.POSITIVE_INFINITY,
  }), []);
});

test('summarizeEntryTasks shows 1-3 tasks inline, collapses >3 tasks to preview, and tracks unloaded batch remainder', () => {
  const three = summarizeEntryTasks({ tasks: ['t1', 't2', 't3'], taskCount: 3 }, false);
  assert.deepEqual(three, {
    visibleTasks: ['t1', 't2', 't3'],
    hiddenLoadedCount: 0,
    unloadedCount: 0,
    isCollapsible: false,
    totalCount: 3,
  });

  const batchCollapsed = summarizeEntryTasks({ tasks: ['t1', 't2', 't3', 't4', 't5'], taskCount: 12 }, false);
  assert.deepEqual(batchCollapsed, {
    visibleTasks: ['t1', 't2'],
    hiddenLoadedCount: 3,
    unloadedCount: 7,
    isCollapsible: true,
    totalCount: 12,
  });

  const batchExpanded = summarizeEntryTasks({ tasks: ['t1', 't2', 't3', 't4', 't5'], taskCount: 12 }, true);
  assert.deepEqual(batchExpanded, {
    visibleTasks: ['t1', 't2', 't3', 't4', 't5'],
    hiddenLoadedCount: 0,
    unloadedCount: 7,
    isCollapsible: true,
    totalCount: 12,
  });

  // 2 loaded items out of 8 total: non-collapsible loaded list, still reports 6 unloaded items
  const truncatedSmall = summarizeEntryTasks({ tasks: ['t1', 't2'], taskCount: 8 }, false);
  assert.deepEqual(truncatedSmall, {
    visibleTasks: ['t1', 't2'],
    hiddenLoadedCount: 0,
    unloadedCount: 6,
    isCollapsible: false,
    totalCount: 8,
  });
});

test('getActorInitial, activityFilterOptions, and formatLoadedCount handle edge cases', () => {
  assert.equal(getActorInitial('林晓明'), '林');
  assert.equal(getActorInitial('  alex '), 'A');
  assert.equal(getActorInitial('【客户】佐藤'), '客');
  assert.equal(getActorInitial('   '), '?');
  assert.equal(getActorInitial(null), '?');

  assert.equal(activityFilterOptions[0].value, null);
  assert.equal(activityFilterOptions[0].label, '全部');
  assert.equal(activityFilterOptions.length, 1 + Object.keys(taskActivityFilters).length);

  assert.equal(formatLoadedCount(5, false), '已载入 5 条');
  assert.equal(formatLoadedCount(20, true), '已载入 20 条+');
});

test('formatRemovedPurchaseAudit formats voided and unallocated-transfer purchase audit lines', () => {
  // No purchase recorded -> null
  assert.equal(formatRemovedPurchaseAudit({}), null);
  assert.equal(formatRemovedPurchaseAudit({ hadPurchase: false, removedQuantity: 2, removedAmountMinor: 2000 }), null);

  // Transferred to booth unallocated goods (with and without amount)
  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    purchaseHandling: 'to_unallocated',
    removedQuantity: 2,
    removedAmountMinor: 2000,
    removedResultStatus: 'purchased',
    transferredToUnallocated: true,
  }), {
    label: '原已购 2 件 · ¥2,000 已转为摊位未分配商品',
    tone: 'warn',
    transferred: true,
  });

  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    purchaseHandling: 'to_unallocated',
    removedQuantity: 3,
    transferredToUnallocated: true,
  }), {
    label: '原已购 3 件已转为摊位未分配商品',
    tone: 'warn',
    transferred: true,
  });

  // Voided with purchased quantity (with and without amount)
  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    purchaseHandling: 'void',
    removedQuantity: 2,
    removedAmountMinor: 2000,
    removedResultStatus: 'purchased',
    transferredToUnallocated: false,
  }), {
    label: '原已购 2 件 · ¥2,000 已作废',
    tone: 'danger',
    transferred: false,
  });

  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    purchaseHandling: 'void',
    removedQuantity: 1,
    transferredToUnallocated: false,
  }), {
    label: '原已购 1 件已作废',
    tone: 'danger',
    transferred: false,
  });

  // Voided with 0 purchased quantity (unavailable, cancelled, done, pending allocation / fallback)
  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    purchaseHandling: 'void',
    removedQuantity: 0,
    removedResultStatus: 'unavailable',
    transferredToUnallocated: false,
  }), {
    label: '原记录（无货）已作废',
    tone: 'danger',
    transferred: false,
  });

  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    removedResultStatus: 'cancelled',
    transferredToUnallocated: false,
  }), {
    label: '原记录（取消）已作废',
    tone: 'danger',
    transferred: false,
  });

  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    removedResultStatus: 'done',
    transferredToUnallocated: false,
  }), {
    label: '原已完成记录已作废',
    tone: 'danger',
    transferred: false,
  });

  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    removedQuantity: 0,
    removedAmountMinor: 1500,
    removedResultStatus: 'partial',
    transferredToUnallocated: false,
  }), {
    label: '原购买记录（少货）· ¥1,500 已作废',
    tone: 'danger',
    transferred: false,
  });

  // Prototype-safe & fractional edge case (< 1 treated as no positive count)
  assert.deepEqual(formatRemovedPurchaseAudit({
    hadPurchase: true,
    removedQuantity: 0.5,
    removedResultStatus: 'constructor',
    transferredToUnallocated: false,
  }), {
    label: '原购买记录已作废',
    tone: 'danger',
    transferred: false,
  });
});

test('FieldTaskActivityLog isolates from legacy task-management.css selectors and preserves exported contract', () => {
  const tsx = readRepoFile('src/components/FieldTaskActivityLog.tsx');
  const css = readRepoFile('src/components/field-task-activity-log.css');

  assert.match(tsx, /export default function FieldTaskActivityLog\(/);
  assert.match(tsx, /formatRemovedPurchaseAudit/);
  assert.match(tsx, /fal-audit/);
  assert.doesNotMatch(tsx, /field-activity-log-entry/);
  assert.doesNotMatch(tsx, /<select\b/);
  assert.match(css, /container-type:\s*inline-size/);
  assert.match(css, /container-name:\s*activity-log/);
  assert.match(css, /\.fal-audit\b/);
});
