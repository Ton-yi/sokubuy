import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  TEAM_CUSTOMER_PRESET_MAX_COUNT,
  TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH,
  TeamCustomerPresetAccessError,
  TeamCustomerPresetConflictError,
  TeamCustomerPresetDuplicateError,
  TeamCustomerPresetLimitError,
  classifyCustomerCandidateSource,
  listTeamCustomerPresets,
  reorderTeamCustomerPresets,
  saveTeamCustomerPresets,
  validateTeamCustomerPresetList,
  validateTeamCustomerPresetName,
} from '../src/lib/team-customer-presets.ts';
import { sortCustomerCandidates } from '../src/lib/customer-selection-memory.ts';
import { patchTaskEntryCatalog, type TaskEntryCatalog } from '../src/lib/task-entry.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-000000000201';
const PRESET_1 = '00000000-0000-4000-8000-000000000301';
const PRESET_2 = '00000000-0000-4000-8000-000000000302';

function mockSupabaseRpc(
  handler: (fn: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>,
): SupabaseClient {
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: USER_ID }, access_token: 'mock-token' } },
        error: null,
      }),
    },
    rpc(fn: string, params: Record<string, unknown>) {
      const chain = {
        setHeader() { return chain; },
        abortSignal() { return handler(fn, params); },
      };
      return chain;
    },
  };
  return client as unknown as SupabaseClient;
}

test('validateTeamCustomerPresetName enforces trimming, length, and control character rules', () => {
  assert.deepEqual(validateTeamCustomerPresetName('  常客 A  '), { ok: true, value: '常客 A' });
  assert.deepEqual(validateTeamCustomerPresetName('\u3000全角空格客户\u3000'), { ok: true, value: '全角空格客户' });
  assert.equal(validateTeamCustomerPresetName('').ok, false);
  assert.equal(validateTeamCustomerPresetName('   \u3000  ').ok, false);
  assert.equal(validateTeamCustomerPresetName('line1\nline2').ok, false);
  assert.equal(validateTeamCustomerPresetName('tab\tname').ok, false);
  assert.equal(validateTeamCustomerPresetName('あ'.repeat(TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH)).ok, true);
  assert.equal(validateTeamCustomerPresetName('あ'.repeat(TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH + 1)).ok, false);
});

test('validateTeamCustomerPresetList rejects case-insensitive duplicates and enforces cap', () => {
  const valid = validateTeamCustomerPresetList([
    { id: PRESET_1, displayName: '  Alpha  ' },
    { displayName: 'Beta' },
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.items, [
      { id: PRESET_1, displayName: 'Alpha' },
      { displayName: 'Beta' },
    ]);
  }

  const dup = validateTeamCustomerPresetList([
    { displayName: 'Alice' },
    { displayName: '  alice ' },
  ]);
  assert.equal(dup.ok, false);

  const overCap = validateTeamCustomerPresetList(
    Array.from({ length: TEAM_CUSTOMER_PRESET_MAX_COUNT + 1 }, (_, i) => ({ displayName: `Client ${i}` })),
  );
  assert.equal(overCap.ok, false);
});

test('reorderTeamCustomerPresets moves items safely without mutating source', () => {
  const src = ['A', 'B', 'C'];
  assert.deepEqual(reorderTeamCustomerPresets(src, 0, 2), ['B', 'C', 'A']);
  assert.deepEqual(reorderTeamCustomerPresets(src, 2, 0), ['C', 'A', 'B']);
  assert.deepEqual(reorderTeamCustomerPresets(src, -1, 1), ['A', 'B', 'C']);
  assert.deepEqual(src, ['A', 'B', 'C']);
});

test('sortCustomerCandidates respects team preset sort order for unused candidates while ranking event frequency first', () => {
  const candidates = ['EventOnly', 'TeamZ', 'TeamA', 'TeamMid'];
  const teamOrder = ['TeamZ', 'TeamMid', 'TeamA'];
  const counts = new Map<string, number>([['EventOnly', 3]]);

  const sorted = sortCustomerCandidates(candidates, counts, null, teamOrder);
  assert.deepEqual(sorted, ['EventOnly', 'TeamZ', 'TeamMid', 'TeamA']);

  // Last selected is still pinned first
  const pinned = sortCustomerCandidates(candidates, counts, 'TeamA', teamOrder);
  assert.deepEqual(pinned, ['TeamA', 'EventOnly', 'TeamZ', 'TeamMid']);
});

test('classifyCustomerCandidateSource distinguishes team global presets vs event-local customers', () => {
  const teamSet = new Set(['teamvip', 'shared']);
  const eventCounts = new Map<string, number>([['shared', 2], ['localonly', 1]]);

  assert.equal(classifyCustomerCandidateSource('TeamVIP', teamSet, eventCounts), 'team');
  assert.equal(classifyCustomerCandidateSource('Shared', teamSet, eventCounts), 'both');
  assert.equal(classifyCustomerCandidateSource('LocalOnly', teamSet, eventCounts), 'event');
  assert.equal(classifyCustomerCandidateSource('AdHocFromPortal', teamSet, eventCounts), 'event');
});

test('patchTaskEntryCatalog preserves teamCustomers untouched while appending new event customers', () => {
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-30'],
    halls: [],
    customers: ['TeamVIP'],
    teamCustomers: ['TeamVIP'],
    canAdd: true,
  };
  const nextTask = {
    row: {
      taskId: 't-1',
      eventBoothId: 'b-1',
      boothIsMapped: false,
      customerName: 'EventLocalNew',
    },
  } as unknown as ManagedTask;

  const patched = patchTaskEntryCatalog(catalog, [], [nextTask]);
  assert.deepEqual(patched.customers, ['TeamVIP', 'EventLocalNew']);
  assert.deepEqual(patched.teamCustomers, ['TeamVIP']);
});

test('listTeamCustomerPresets decodes snapshot and falls back gracefully when RPC is not deployed', async () => {
  const client = mockSupabaseRpc(async fn => {
    assert.equal(fn, 'list_team_customer_presets');
    return {
      data: {
        teamId: TEAM_ID,
        revision: 3,
        canManage: true,
        presets: [
          {
            id: PRESET_1,
            displayName: 'VIP-1',
            sortOrder: 0,
            createdAt: '2026-12-22T01:00:00Z',
            updatedAt: '2026-12-22T01:00:00Z',
          },
          {
            id: PRESET_2,
            displayName: 'VIP-2',
            sortOrder: 1,
            createdAt: '2026-12-22T01:01:00Z',
            updatedAt: '2026-12-22T01:01:00Z',
          },
        ],
      },
      error: null,
    };
  });

  const snap = await listTeamCustomerPresets(client, { teamId: TEAM_ID, userId: USER_ID });
  assert.equal(snap.revision, 3);
  assert.equal(snap.canManage, true);
  assert.deepEqual(snap.presets.map(p => p.displayName), ['VIP-1', 'VIP-2']);

  const unsupportedClient = mockSupabaseRpc(async () => ({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function public.list_team_customer_presets' },
  }));
  const fallback = await listTeamCustomerPresets(unsupportedClient, { teamId: TEAM_ID, userId: USER_ID });
  assert.equal(fallback.unsupported, true);
  assert.deepEqual(fallback.presets, []);
});

test('saveTeamCustomerPresets maps PT409, 42501, 23505, and 23514 into typed errors', async () => {
  const cases: readonly [string, new (...args: never[]) => Error][] = [
    ['PT409', TeamCustomerPresetConflictError],
    ['42501', TeamCustomerPresetAccessError],
    ['23505', TeamCustomerPresetDuplicateError],
    ['23514', TeamCustomerPresetLimitError],
  ];

  for (const [code, ExpectedError] of cases) {
    const client = mockSupabaseRpc(async () => ({
      data: null,
      error: { code, message: `simulated ${code}` },
    }));
    await assert.rejects(
      () => saveTeamCustomerPresets(client, { teamId: TEAM_ID, userId: USER_ID }, {
        operationId: '00000000-0000-4000-8000-000000000999',
        expectedRevision: 1,
        presets: [{ displayName: 'Alice' }],
      }),
      ExpectedError,
    );
  }
});
