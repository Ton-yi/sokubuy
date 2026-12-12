import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServer } from 'vite';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import {
  executeFieldBoothAction,
  inspectFieldBoothQuickRemove,
  isFieldTaskTransacted,
} from '../src/lib/field-booth-actions.ts';
import { FieldWriteRejectedError, type FieldTaskState } from '../src/lib/field-operations.ts';

function makeState(overrides: Partial<FieldTaskState> = {}): FieldTaskState {
  return {
    taskId: overrides.taskId ?? 'task-1',
    version: overrides.version ?? '1',
    executionStatus: overrides.executionStatus ?? 'assigned',
    resultStatus: overrides.resultStatus ?? 'not_recorded',
    provisional: overrides.provisional ?? null,
    purchase: overrides.purchase ?? null,
    ...overrides,
  };
}

test('isFieldTaskTransacted matches purchase, boothPurchase, recorded result, and done execution status', () => {
  assert.equal(isFieldTaskTransacted(makeState()), false);
  assert.equal(isFieldTaskTransacted(makeState({ executionStatus: 'queuing' })), false);

  assert.equal(isFieldTaskTransacted(makeState({
    purchase: {
      id: 'p1', quantity: 1, unitPriceMinor: 1000, amountMinor: 1000,
      note: '', resultStatus: 'purchased', recordedBy: 'u1', recordedAt: '2026-12-30T01:00:00Z',
    },
  })), true);
  assert.equal(isFieldTaskTransacted(makeState({
    boothPurchase: { id: 'bp1', outcome: 'purchased', amountMinor: 1000, note: '', products: [], pendingAllocation: false },
  })), true);
  assert.equal(isFieldTaskTransacted(makeState({ resultStatus: 'unavailable' })), true);
  assert.equal(isFieldTaskTransacted(makeState({ executionStatus: 'done' })), true);
});

test('inspectFieldBoothQuickRemove enforces missing > settlement_locked > pending_allocation > transacted precedence', () => {
  const plain = makeState({ taskId: 'plain' });
  const doneOnly = makeState({ taskId: 'done', executionStatus: 'done' });
  const purchased = makeState({
    taskId: 'bought',
    purchase: {
      id: 'p1', quantity: 2, unitPriceMinor: 500, amountMinor: 1000,
      note: '', resultStatus: 'purchased', recordedBy: 'u1', recordedAt: '2026-12-30T01:00:00Z',
    },
  });
  const pendingAlloc = makeState({
    taskId: 'pending',
    boothPurchase: { id: 'bp1', outcome: 'partial', amountMinor: 1000, note: '', products: [], pendingAllocation: true },
  });
  const frozenBought = makeState({
    taskId: 'frozen',
    settlementFrozen: true,
    purchase: purchased.purchase,
  });
  const locationLocked = makeState({
    taskId: 'loc-locked',
    settlementLocationLocked: true,
    boothPurchase: pendingAlloc.boothPurchase,
  });

  // Allowed when every member is plain untouched
  assert.deepEqual(inspectFieldBoothQuickRemove([plain]), { allowed: true, reason: null, message: null });

  // Empty array or missing state -> missing
  assert.equal(inspectFieldBoothQuickRemove([]).reason, 'missing');
  assert.equal(inspectFieldBoothQuickRemove([plain, undefined]).reason, 'missing');
  assert.equal(inspectFieldBoothQuickRemove([frozenBought, undefined]).reason, 'missing');

  // Settlement lock wins over pendingAllocation and transacted
  const frozenRes = inspectFieldBoothQuickRemove([plain, purchased, frozenBought]);
  assert.equal(frozenRes.allowed, false);
  assert.equal(frozenRes.reason, 'settlement_locked');
  assert.match(frozenRes.message ?? '', /对照/);

  const locLockedRes = inspectFieldBoothQuickRemove([pendingAlloc, locationLocked]);
  assert.equal(locLockedRes.allowed, false);
  assert.equal(locLockedRes.reason, 'settlement_locked');

  // Pending allocation wins over plain transacted
  const pendingRes = inspectFieldBoothQuickRemove([plain, purchased, pendingAlloc]);
  assert.equal(pendingRes.allowed, false);
  assert.equal(pendingRes.reason, 'pending_allocation');
  assert.match(pendingRes.message ?? '', /任务管理/);

  // Unlocked transacted (done or purchased) blocks quick remove and directs to 任务管理
  for (const state of [doneOnly, purchased]) {
    const res = inspectFieldBoothQuickRemove([plain, state]);
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'transacted');
    assert.match(res.message ?? '', /任务管理/);
  }
});

test('executeFieldBoothAction remove surfaces accurate 23514 guidance mentioning transacted records and 任务管理', async () => {
  const userId = crypto.randomUUID();
  const teamId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const row = {
    taskId: 'task-1',
    eventBoothId: 'booth-1',
    eventDay: '2026-12-30',
  } as CloudDemandTask;
  const state = makeState({ taskId: 'task-1', version: '3' });
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: userId } } } }) },
    rpc: () => ({
      setHeader: () => ({
        abortSignal: async () => ({ data: null, error: { code: '23514', message: 'transacted' } }),
      }),
    }),
  } as unknown as SupabaseClient;

  await assert.rejects(
    executeFieldBoothAction(
      client,
      { teamId, eventId, userId },
      'op-1',
      [row],
      new Map([[row.taskId, state]]),
      { type: 'remove' },
      new AbortController().signal,
    ),
    err => err instanceof FieldWriteRejectedError
      && err.message.includes('已有购买或执行记录')
      && err.message.includes('任务管理')
      && err.message.includes('对照'),
  );
});

test('FieldTaskLocationEditor disables quick remove with visible guidance when removeBlockedReason is set', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());

  const { default: FieldTaskLocationEditor } = await server.ssrLoadModule('/src/components/FieldTaskLocationEditor.tsx') as
    typeof import('../src/components/FieldTaskLocationEditor.tsx');

  const baseProps = {
    client: {} as SupabaseClient,
    teamId: 'team-1',
    eventId: 'event-1',
    userId: 'user-1',
    items: [{ taskId: 'task-1', version: '1' }],
    sourceDay: '2026-12-30',
    dates: ['2026-12-30'],
    boothCode: 'A-01a',
    allowRemove: true,
    onSaved: () => {},
    onCancel: () => {},
  };

  const blockedReason = '此摊位已有购买或执行记录，请到「任务管理」进行二次确认删除。';
  const blockedHtml = renderToStaticMarkup(
    createElement(FieldTaskLocationEditor, { ...baseProps, removeBlockedReason: blockedReason }),
  );
  assert.match(blockedHtml, /此摊位已有购买或执行记录，请到「任务管理」进行二次确认删除。/);
  assert.match(blockedHtml, /<button[^>]*field-task-location-delete[^>]*disabled=""[^>]*>删除摊位<\/button>/);

  const allowedHtml = renderToStaticMarkup(createElement(FieldTaskLocationEditor, baseProps));
  assert.doesNotMatch(allowedHtml, /进行二次确认删除/);
  assert.match(allowedHtml, /<button[^>]*field-task-location-delete[^>]*>删除摊位<\/button>/);
  assert.doesNotMatch(allowedHtml, /<button[^>]*field-task-location-delete[^>]*disabled/);

  const liveFieldTsx = readFileSync(new URL('../src/components/LiveFieldPage.tsx', import.meta.url), 'utf8');
  assert.ok(
    (liveFieldTsx.match(/inspectFieldBoothQuickRemove\(/g)?.length ?? 0) >= 2,
    'LiveFieldPage should guard both quick-remove menu and FieldTaskLocationEditor with inspectFieldBoothQuickRemove',
  );
});
