import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServer, type ViteDevServer } from 'vite';
import * as folderDomain from '../src/lib/activity-folder-domain.ts';
import * as folderApi from '../src/lib/activity-folders.ts';
import { MemberRpcFailure } from '../src/lib/member-operations.ts';
import type {
  PersonalActivityFolder,
  TeamActivityFolder,
} from '../src/lib/activity-folder-domain.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const teamId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const f1 = '11111111-1111-4111-8111-111111111111';
const f2 = '22222222-2222-4222-8222-222222222222';
const f3 = '33333333-3333-4333-8333-333333333333';
const f4 = '44444444-4444-4444-8444-444444444444';
const f5 = '55555555-5555-4555-8555-555555555555';
const f6 = '66666666-6666-4666-8666-666666666666';
const e1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const e2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const e3 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
const ts = '2026-12-21T10:00:00Z';

type AssignMode = 'set' | 'add' | 'remove';

function makeTeamFolder(
  id: string,
  name: string,
  sortOrder: number,
  eventIds: string[] = [],
  overrides: Partial<TeamActivityFolder> = {},
): TeamActivityFolder {
  return {
    id,
    scope: 'team',
    teamId,
    parentId: null,
    name,
    colorTone: 'pine',
    icon: { kind: 'folder' },
    sortOrder,
    revision: 1,
    eventIds,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function makePersonalFolder(
  id: string,
  name: string,
  sortOrder: number,
  parentId: string | null = null,
  eventIds: string[] = [],
  overrides: Partial<PersonalActivityFolder> = {},
): PersonalActivityFolder {
  return {
    id,
    scope: 'personal',
    parentId,
    name,
    colorTone: 'sakura',
    icon: { kind: 'folder' },
    sortOrder,
    revision: 1,
    eventIds,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function createMockClient() {
  const session = { user: { id: userId, is_anonymous: false }, access_token: 'test-token' };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const hooks = {
    rpc(_name: string, _args: Record<string, unknown>): {
      data: unknown;
      error: { code: string; message?: string } | null;
      status: number;
    } {
      return { data: null, error: null, status: 200 };
    },
  };
  const client = {
    auth: { getSession: () => ({ data: { session }, error: null }) },
    rpc(name: string, args: Record<string, unknown>) {
      return {
        setHeader() {
          calls.push({ name, args });
          const reply = hooks.rpc(name, args);
          return { ...reply, abortSignal: () => reply };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { client, hooks, calls };
}

function assertNoNestedInteractiveButtons(html: string, label: string): void {
  const tokenRe = /<\/?(?:button|a)\b[^>]*>/gi;
  let buttonDepth = 0;
  for (const match of html.matchAll(tokenRe)) {
    const raw = match[0];
    const lower = raw.toLowerCase();
    if (lower.startsWith('<button')) {
      assert.equal(buttonDepth, 0, `${label}: nested <button> detected near ${raw}`);
      buttonDepth += 1;
    } else if (lower.startsWith('</button')) {
      buttonDepth = Math.max(0, buttonDepth - 1);
    } else if (lower.startsWith('<a')) {
      assert.equal(buttonDepth, 0, `${label}: <a> nested inside <button> detected near ${raw}`);
    }
  }
  assert.equal(buttonDepth, 0, `${label}: unbalanced <button> tags`);
}

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  await server.close();
});

// ============================================================================
// 1. Multi-membership & 5-folder cap
// ============================================================================

test('1. Multi-folder assignment supports 1..5 folders per event, rejects 6th without mutation, and handles add/remove/set/clear', () => {
  const domain = folderDomain as Record<string, unknown>;
  assert.equal(domain.MAX_FOLDERS_PER_EVENT, 5);

  const findActivityFolders = domain.findActivityFolders as <T extends { eventIds: string[] }>(
    folders: readonly T[],
    eventId: string,
  ) => T[];
  const applyMulti = domain.applyActivityFolderMultiAssignment as <T extends TeamActivityFolder>(
    folders: readonly T[],
    input: {
      eventIds: readonly string[];
      folderIds: readonly string[];
      mode: AssignMode;
      maxFoldersPerEvent?: number;
      updatedFolderRevisions?: Readonly<Record<string, number>>;
    },
  ) => T[];

  assert.equal(typeof findActivityFolders, 'function', 'findActivityFolders must be exported');
  assert.equal(typeof applyMulti, 'function', 'applyActivityFolderMultiAssignment must be exported');

  let folders: TeamActivityFolder[] = [
    makeTeamFolder(f1, 'コミケ', 0, []),
    makeTeamFolder(f2, '音系', 1, []),
    makeTeamFolder(f3, 'イラスト', 2, []),
    makeTeamFolder(f4, '東京', 3, []),
    makeTeamFolder(f5, '冬場', 4, []),
    makeTeamFolder(f6, '予備', 5, []),
  ];

  // Add folders 1 -> 5 incrementally
  for (const [idx, fid] of [f1, f2, f3, f4, f5].entries()) {
    folders = applyMulti(folders, { eventIds: [e1], folderIds: [fid], mode: 'add' });
    const assigned = findActivityFolders(folders, e1);
    assert.equal(assigned.length, idx + 1);
    assert.equal(folderDomain.findActivityFolder(folders, e1)?.id, f1);
  }
  assert.deepEqual(findActivityFolders(folders, e1).map(f => f.id), [f1, f2, f3, f4, f5]);

  // Idempotent re-adding an already-assigned folder at cap 5 succeeds cleanly
  const idempotent = applyMulti(folders, { eventIds: [e1], folderIds: [f3], mode: 'add' });
  assert.deepEqual(findActivityFolders(idempotent, e1).map(f => f.id), [f1, f2, f3, f4, f5]);

  // Rejecting 6th folder throws clear max-5 guard error without mutating original state
  const beforeSnapshot = JSON.stringify(folders);
  assert.throws(
    () => applyMulti(folders, { eventIds: [e1, e2], folderIds: [f6], mode: 'add' }),
    /最多归属 5 个文件夹|5/,
  );
  assert.equal(JSON.stringify(folders), beforeSnapshot, 'failed add must not mutate state');

  // Set with 6 folders also rejected
  assert.throws(
    () => applyMulti(folders, { eventIds: [e2], folderIds: [f1, f2, f3, f4, f5, f6], mode: 'set' }),
    /最多归属 5 个文件夹|5/,
  );

  // 'remove' drops only target folder(s), keeping remaining intact
  const afterRemove = applyMulti(folders, { eventIds: [e1], folderIds: [f2, f4], mode: 'remove' });
  assert.deepEqual(findActivityFolders(afterRemove, e1).map(f => f.id), [f1, f3, f5]);

  // 'set' with [singleFolderId] replaces all existing memberships with that single folder
  const singleSet = applyMulti(afterRemove, { eventIds: [e1], folderIds: [f6], mode: 'set' });
  assert.deepEqual(findActivityFolders(singleSet, e1).map(f => f.id), [f6]);

  // 'set' with [] clears all memberships -> event becomes unfiled
  const cleared = applyMulti(singleSet, { eventIds: [e1], folderIds: [], mode: 'set' });
  assert.deepEqual(findActivityFolders(cleared, e1), []);
  assert.equal(folderDomain.countUnfiledActivities([e1], cleared), 1);

  // Non-exclusive upsert preserves multi-folder memberships when editing folder metadata
  const shared = applyMulti(folders, { eventIds: [e2], folderIds: [f1, f2], mode: 'set' });
  const renamed = (folderDomain.upsertActivityFolder as (
    list: readonly TeamActivityFolder[],
    folder: TeamActivityFolder,
    revs?: Readonly<Record<string, number>>,
    opts?: { exclusive?: boolean },
  ) => TeamActivityFolder[])(shared, { ...shared[0], name: 'コミケ改', revision: 2 }, undefined, { exclusive: false });
  assert.deepEqual(findActivityFolders(renamed, e2).map(f => f.id), [f1, f2]);
});

// ============================================================================
// 2. Counting invariants (NO DOUBLE COUNTING!)
// ============================================================================

test('2. Counting invariants prevent double counting across unfiled, all events, and nested personal folder trees', () => {
  const domain = folderDomain as Record<string, unknown>;
  const applyMulti = domain.applyActivityFolderMultiAssignment as <T extends PersonalActivityFolder>(
    folders: readonly T[],
    input: { eventIds: readonly string[]; folderIds: readonly string[]; mode: AssignMode },
  ) => T[];

  // Tree: parent(f1) -> childA(f2), childB(f3); standalone(f4)
  // e1 is in BOTH parent(f1) AND childA(f2) -> parent.count MUST be 1 (not 2)
  // e2 is in TWO sibling children childA(f2) AND childB(f3) -> parent.count MUST be 2 (e1 + e2, not 4!), each child = 1 or 2
  // e3 is unfiled (0 folders)
  const parent = makePersonalFolder(f1, '総合', 0, null, [e1]);
  const childA = makePersonalFolder(f2, '夏場', 1, f1, [e1, e2]);
  const childB = makePersonalFolder(f3, '冬場', 2, f1, [e2]);
  const standalone = makePersonalFolder(f4, '音系', 3, null, []);
  const folders = [parent, childA, childB, standalone];
  const allEvents = [{ id: e1 }, { id: e2 }, { id: e3 }];

  // Unfiled count: e1 (2 folders) & e2 (2 folders) -> 0 unfiled; e3 -> 1 unfiled
  assert.equal(folderDomain.countUnfiledActivities([e1, e2, e3], folders), 1);

  // Removing 1 of e1's 2 folders keeps e1 filed; removing last makes e1 unfiled
  const afterRemoveOne = applyMulti(folders, { eventIds: [e1], folderIds: [f1], mode: 'remove' });
  assert.equal(folderDomain.countUnfiledActivities([e1, e2, e3], afterRemoveOne), 1);
  const afterRemoveLast = applyMulti(afterRemoveOne, { eventIds: [e1], folderIds: [f2], mode: 'remove' });
  assert.equal(folderDomain.countUnfiledActivities([e1, e2, e3], afterRemoveLast), 2);

  // All events (null) never duplicates cards
  const allFiltered = folderDomain.filterActivitiesByFolder(allEvents, folders, null);
  assert.deepEqual(allFiltered.map(e => e.id), [e1, e2, e3]);

  // Parent + child overlap: test isolated case where ONLY e1 is in both parent & child
  const parentChildTree = folderDomain.buildActivityFolderTree(
    [
      makePersonalFolder(f1, 'Parent', 0, null, [e1]),
      makePersonalFolder(f2, 'Child', 1, f1, [e1]),
    ],
    [e1, e2],
  );
  assert.equal(parentChildTree[0].directCount, 1);
  assert.equal(parentChildTree[0].count, 1, 'event in both parent and child must count once on parent');
  assert.equal(parentChildTree[1].count, 1);

  // Sibling children overlap: e2 in BOTH childA & childB under empty parent -> parent.count = 1
  const siblingTree = folderDomain.buildActivityFolderTree(
    [
      makePersonalFolder(f1, 'Parent', 0, null, []),
      makePersonalFolder(f2, 'Child A', 1, f1, [e2]),
      makePersonalFolder(f3, 'Child B', 2, f1, [e2]),
    ],
    [e2],
  );
  assert.equal(siblingTree[0].directCount, 0);
  assert.equal(siblingTree[0].count, 1, 'event in two sibling child folders must count once on parent');
  assert.equal(siblingTree[1].count, 1);
  assert.equal(siblingTree[2].count, 1);

  // Combined tree counts & filterActivitiesByFolder deduplication on parent
  const combinedTree = folderDomain.buildActivityFolderTree(folders, [e1, e2, e3]);
  assert.equal(combinedTree.find(n => n.folder.id === f1)?.count, 2);
  assert.equal(combinedTree.find(n => n.folder.id === f2)?.count, 2);
  assert.equal(combinedTree.find(n => n.folder.id === f3)?.count, 1);
  const parentFiltered = folderDomain.filterActivitiesByFolder(allEvents, folders, f1);
  assert.deepEqual(parentFiltered.map(e => e.id), [e1, e2], 'filterActivitiesByFolder on parent must return each event once');

  // Deleting 1 of e1's 2 folders keeps e1 filed in the remaining folder
  const afterDeleteParent = folderDomain.removeActivityFolder(folders, f1);
  assert.equal(folderDomain.countUnfiledActivities([e1, e2, e3], afterDeleteParent), 1);
});

// ============================================================================
// 3. Wire parsing & optimistic revision concurrency
// ============================================================================

test('3. Wire parsing supports D1-Plus snapshots (maxFoldersPerEvent & eventFolderIds), legacy fallback, and assign_* RPCs', async () => {
  const domain = folderDomain as Record<string, unknown>;
  const api = folderApi as Record<string, unknown>;

  const buildExpected = domain.buildExpectedFolderRevisions as (
    folders: readonly Pick<TeamActivityFolder, 'id' | 'revision' | 'eventIds'>[],
    eventIds: readonly string[],
    targetFolderIds: readonly string[],
    mode: AssignMode,
  ) => Record<string, number>;
  const applyItems = domain.applyActivityFolderAssignmentItems as <T extends TeamActivityFolder>(
    folders: readonly T[],
    items: readonly { eventId: string; folderIds: readonly string[] }[],
    updatedFolderRevisions?: Readonly<Record<string, number>>,
  ) => T[];
  const assignTeamMulti = api.assignTeamActivityFolderItems as (
    client: SupabaseClient,
    uid: string,
    input: {
      teamId: string;
      eventIds: readonly string[];
      folderIds: readonly string[];
      mode?: AssignMode;
      expectedFolderRevisions?: Readonly<Record<string, number>> | null;
    },
  ) => Promise<{
    teamId: string;
    mode: AssignMode;
    eventIds: string[];
    folderIds: string[];
    affectedCount: number;
    updatedFolderRevisions: Record<string, number>;
    items: { eventId: string; folderIds: string[] }[];
  }>;
  const assignPersonalMulti = api.assignPersonalActivityFolderItems as (
    client: SupabaseClient,
    uid: string,
    input: {
      eventIds: readonly string[];
      folderIds: readonly string[];
      mode?: AssignMode;
      expectedFolderRevisions?: Readonly<Record<string, number>> | null;
    },
  ) => Promise<{
    mode: AssignMode;
    eventIds: string[];
    folderIds: string[];
    affectedCount: number;
    updatedFolderRevisions: Record<string, number>;
    items: { eventId: string; folderIds: string[] }[];
  }>;

  assert.equal(typeof buildExpected, 'function');
  assert.equal(typeof applyItems, 'function');
  assert.equal(typeof assignTeamMulti, 'function');
  assert.equal(typeof assignPersonalMulti, 'function');

  // Parse D1-Plus team snapshot with multi-folder membership, maxFoldersPerEvent & eventFolderIds
  const parsedTeam = folderApi.parseTeamActivityFolders({
    teamId,
    canManage: true,
    maxFoldersPerEvent: 5,
    folders: [
      makeTeamFolder(f1, 'A', 0, [e1]),
      makeTeamFolder(f2, 'B', 1, [e1, e2]),
      makeTeamFolder(f3, 'C', 2, [e1]),
    ],
    eventFolderIds: {
      [e1]: [f1, f2, f3],
      [e2]: [f2],
    },
  }, teamId) as unknown as {
    maxFoldersPerEvent: number;
    eventFolderIds: Record<string, string[]>;
    folders: TeamActivityFolder[];
  };
  assert.equal(parsedTeam.maxFoldersPerEvent, 5);
  assert.deepEqual(parsedTeam.eventFolderIds, { [e1]: [f1, f2, f3], [e2]: [f2] });

  // Graceful backward compat when older snapshot omits maxFoldersPerEvent & eventFolderIds (still allows up to 5)
  const legacyTeam = folderApi.parseTeamActivityFolders({
    teamId,
    canManage: true,
    folders: [
      makeTeamFolder(f1, 'Legacy 1', 0, [e1]),
      makeTeamFolder(f2, 'Legacy 2', 1, [e1]),
    ],
  }, teamId) as unknown as { maxFoldersPerEvent: number; eventFolderIds: Record<string, string[]> };
  assert.equal(legacyTeam.maxFoldersPerEvent, 5);
  assert.deepEqual(legacyTeam.eventFolderIds, { [e1]: [f1, f2] });

  // Reject >5 folders for one event in snapshot
  assert.throws(() => folderApi.parseTeamActivityFolders({
    teamId,
    canManage: true,
    maxFoldersPerEvent: 5,
    folders: [f1, f2, f3, f4, f5, f6].map((id, idx) => makeTeamFolder(id, `F${idx}`, idx, [e1])),
    eventFolderIds: { [e1]: [f1, f2, f3, f4, f5, f6] },
  }, teamId), /无法核对/);

  // Reject inconsistent eventFolderIds vs folders[*].eventIds
  assert.throws(() => folderApi.parsePersonalActivityFolders({
    maxFoldersPerEvent: 5,
    folders: [makePersonalFolder(f1, 'P1', 0, null, [e1])],
    eventFolderIds: { [e1]: [f1, f2] },
  }), /无法核对/);

  // Build expected folder revisions for touched folders
  const baseFolders = [
    makeTeamFolder(f1, 'A', 0, [e1], { revision: 3 }),
    makeTeamFolder(f2, 'B', 1, [e2], { revision: 4 }),
    makeTeamFolder(f3, 'C', 2, [], { revision: 2 }),
  ];
  assert.deepEqual(buildExpected(baseFolders, [e1], [f3], 'add'), { [f1]: 3, [f3]: 2 });
  assert.deepEqual(buildExpected(baseFolders, [e1], [f1], 'remove'), { [f1]: 3 });
  assert.deepEqual(buildExpected(baseFolders, [e1], [f2], 'set'), { [f1]: 3, [f2]: 4 });

  // Client pre-flight guards reject invalid multi-folder payloads without firing RPCs
  const { client, hooks, calls } = createMockClient();
  await assert.rejects(
    assignTeamMulti(client, userId, { teamId, eventIds: [e1], folderIds: [], mode: 'add' }),
    /至少选择/,
  );
  await assert.rejects(
    assignTeamMulti(client, userId, { teamId, eventIds: [e1], folderIds: [], mode: 'remove' }),
    /至少选择/,
  );
  await assert.rejects(
    assignTeamMulti(client, userId, { teamId, eventIds: [e1], folderIds: [f1, f2, f3, f4, f5, f6], mode: 'set' }),
    /最多归属 5 个文件夹/,
  );
  await assert.rejects(
    assignPersonalMulti(client, userId, {
      eventIds: [e1],
      folderIds: [f1],
      mode: 'add',
      expectedFolderRevisions: { [f1]: 2_147_483_648 },
    }),
    /版本号无效/,
  );
  assert.equal(calls.length, 0, 'invalid payloads must fail client-side before invoking RPC');

  // RPC call verification: team add + apply items & updatedFolderRevisions
  hooks.rpc = (name, args) => {
    assert.equal(name, 'assign_team_activity_folder_items');
    assert.deepEqual(args, {
      p_team_id: teamId,
      p_event_ids: [e1],
      p_folder_ids: [f3],
      p_mode: 'add',
      p_expected_folder_revisions: { [f1]: 3, [f3]: 2 },
    });
    return {
      data: {
        teamId,
        mode: 'add',
        eventIds: [e1],
        folderIds: [f3],
        affectedCount: 1,
        updatedFolderRevisions: { [f3]: 3 },
        items: [{ eventId: e1, folderIds: [f1, f3] }],
      },
      error: null,
      status: 200,
    };
  };
  const teamRes = await assignTeamMulti(client, userId, {
    teamId: teamId.toUpperCase(),
    eventIds: [e1.toUpperCase()],
    folderIds: [f3.toUpperCase()],
    mode: 'add',
    expectedFolderRevisions: buildExpected(baseFolders, [e1], [f3], 'add'),
  });
  assert.equal(teamRes.affectedCount, 1);
  assert.deepEqual(teamRes.items, [{ eventId: e1, folderIds: [f1, f3] }]);
  const nextFolders = applyItems(baseFolders, teamRes.items, teamRes.updatedFolderRevisions);
  assert.deepEqual(nextFolders.find(f => f.id === f1)?.eventIds, [e1]);
  assert.deepEqual(nextFolders.find(f => f.id === f3)?.eventIds, [e1]);
  assert.equal(nextFolders.find(f => f.id === f3)?.revision, 3);

  // Personal RPC: friendly error mapping on 23514 (>5 folders) & PT409 (stale revision)
  hooks.rpc = () => ({
    data: null,
    error: { code: '23514', message: 'An activity can belong to at most 5 personal folders.' },
    status: 400,
  });
  await assert.rejects(
    assignPersonalMulti(client, userId, { eventIds: [e1], folderIds: [f6], mode: 'add' }),
    err => err instanceof MemberRpcFailure && err.code === '23514' && /最多归属 5 个文件夹/.test(err.message),
  );

  hooks.rpc = () => ({
    data: null,
    error: { code: 'PT409', message: 'A personal folder changed.' },
    status: 409,
  });
  await assert.rejects(
    assignPersonalMulti(client, userId, {
      eventIds: [e1],
      folderIds: [f1],
      mode: 'remove',
      expectedFolderRevisions: { [f1]: 1 },
    }),
    err => err instanceof MemberRpcFailure && err.code === 'PT409' && /刷新/.test(err.message),
  );

  // Personal RPC: set [] clears all folders cleanly
  hooks.rpc = (name, args) => {
    assert.equal(name, 'assign_personal_activity_folder_items');
    assert.deepEqual(args, {
      p_event_ids: [e1],
      p_folder_ids: [],
      p_mode: 'set',
      p_expected_folder_revisions: { [f1]: 3 },
    });
    return {
      data: {
        mode: 'set',
        eventIds: [e1],
        folderIds: [],
        affectedCount: 1,
        updatedFolderRevisions: { [f1]: 4 },
        items: [{ eventId: e1, folderIds: [] }],
      },
      error: null,
      status: 200,
    };
  };
  const clearedRes = await assignPersonalMulti(client, userId, {
    eventIds: [e1],
    folderIds: [],
    mode: 'set',
    expectedFolderRevisions: { [f1]: 3 },
  });
  assert.deepEqual(clearedRes.items, [{ eventId: e1, folderIds: [] }]);
});

// ============================================================================
// 4. UI badge formatting, batch tri-state checkboxes, and dual-directory parity
// ============================================================================

test('4. Card badge formatting (+N), batch tri-state checkboxes, and Team + Personal directory UI wiring', async () => {
  const domain = folderDomain as Record<string, unknown>;
  const summarizeBadge = domain.summarizeActivityFolderBadge as (
    folders: readonly TeamActivityFolder[],
    eventId: string,
  ) => {
    primary: TeamActivityFolder;
    extraCount: number;
    folders: TeamActivityFolder[];
    tooltip: string;
  } | null;
  const computeStates = domain.computeFolderAssignStates as (
    folders: readonly Pick<TeamActivityFolder, 'id' | 'eventIds'>[],
    selectedEventIds: readonly string[],
    maxFoldersPerEvent?: number,
  ) => {
    statesByFolderId: Record<string, {
      folderId: string;
      checkState: 'checked' | 'unchecked' | 'indeterminate';
      assignedCount: number;
      totalCount: number;
      blockedByCap: boolean;
    }>;
    minAssignedFolders: number;
    maxAssignedFolders: number;
    hasAnyMembership: boolean;
  };

  assert.equal(typeof summarizeBadge, 'function', 'summarizeActivityFolderBadge must be exported');
  assert.equal(typeof computeStates, 'function', 'computeFolderAssignStates must be exported');

  const folders = [
    makeTeamFolder(f1, 'コミケ', 0, [e1, e2]),
    makeTeamFolder(f2, '音系', 1, [e1]),
    makeTeamFolder(f3, 'イラスト', 2, [e1]),
    makeTeamFolder(f4, '東京', 3, [e1]),
    makeTeamFolder(f5, '冬場', 4, [e1]),
    makeTeamFolder(f6, '予備', 5, []),
  ];

  // 0 folders -> null
  assert.equal(summarizeBadge(folders, e3), null);
  // 1 folder -> single badge, extraCount = 0
  const one = summarizeBadge(folders, e2);
  assert.ok(one);
  assert.equal(one.primary.id, f1);
  assert.equal(one.extraCount, 0);
  assert.equal(one.folders.length, 1);
  // 5 folders -> primary + extraCount = 4 + full tooltip
  const five = summarizeBadge(folders, e1);
  assert.ok(five);
  assert.equal(five.primary.id, f1);
  assert.equal(five.extraCount, 4);
  assert.equal(five.folders.length, 5);
  assert.match(five.tooltip, /コミケ/);
  assert.match(five.tooltip, /冬場/);

  // Batch tri-state across [e1 (5 folders), e2 (1 folder: f1)]
  const batch = computeStates(folders, [e1, e2], 5);
  assert.equal(batch.minAssignedFolders, 1);
  assert.equal(batch.maxAssignedFolders, 5);
  assert.equal(batch.hasAnyMembership, true);
  assert.equal(batch.statesByFolderId[f1].checkState, 'checked');
  assert.equal(batch.statesByFolderId[f1].blockedByCap, false);
  assert.equal(batch.statesByFolderId[f2].checkState, 'indeterminate');
  // Adding f2 to [e1, e2] is allowed: e1 already has f2, e2 only has 1 -> 2 <= 5!
  assert.equal(batch.statesByFolderId[f2].blockedByCap, false);
  assert.equal(batch.statesByFolderId[f6].checkState, 'unchecked');
  // Adding f6 to [e1, e2] would push e1 to 6 -> blockedByCap = true!
  assert.equal(batch.statesByFolderId[f6].blockedByCap, true);

  // SSR render DirectoryEventCard with 3 folders -> primary name + "+2" pill, zero nested buttons
  const cardMod = await server.ssrLoadModule('/src/components/directory/DirectoryEventCard.tsx');
  const tree = folderDomain.buildActivityFolderTree(folders.slice(0, 3), [e1, e2]);
  const threeFolders = folders.slice(0, 3);
  const cardHtml = renderToStaticMarkup(
    createElement(cardMod.DirectoryEventCard, {
      scope: 'team',
      item: {
        id: e1,
        teamId,
        name: 'C109 现场活动',
        status: 'active',
        startsAt: '2026-12-30T01:00:00Z',
        days: ['2026-12-30'],
        venueNames: ['Tokyo Big Sight'],
        openActionLabel: '进入活动',
      },
      viewMode: 'grid',
      folders: threeFolders,
      tree,
      canWriteFolders: true,
      onOpen() {},
      onAssignFolders() {},
    }),
  );
  assert.match(cardHtml, /コミケ/, 'card must show primary folder name');
  assert.match(cardHtml, /\+2/, 'card with 3 folders must show +2 overflow pill');
  assert.match(cardHtml, /音系/, 'card tooltip / label must list additional folders');
  assertNoNestedInteractiveButtons(cardHtml, 'DirectoryEventCard(multi-folder writable)');

  // Read-only card also shows +2 pill without writable trigger
  const readonlyHtml = renderToStaticMarkup(
    createElement(cardMod.DirectoryEventCard, {
      scope: 'personal',
      item: {
        id: e1,
        teamId,
        name: 'C109 现场活动',
        status: 'active',
        startsAt: '2026-12-30T01:00:00Z',
        days: ['2026-12-30'],
        venueNames: ['Tokyo Big Sight'],
      },
      viewMode: 'list',
      folders: threeFolders,
      tree,
      canWriteFolders: false,
      onOpen() {},
    }),
  );
  assert.match(readonlyHtml, /\+2/);
  assert.doesNotMatch(readonlyHtml, /归入文件夹/);
  assertNoNestedInteractiveButtons(readonlyHtml, 'DirectoryEventCard(multi-folder readonly)');

  // Batch toolbar SSR renders cleanly with selectedEventIds & multi-folder handler
  const batchMod = await server.ssrLoadModule('/src/components/directory/DirectoryBatchToolbar.tsx');
  const batchHtml = renderToStaticMarkup(
    createElement(batchMod.DirectoryBatchToolbar, {
      allSelected: false,
      selectableCount: 3,
      selectedCount: 2,
      selectedEventIds: [e1, e2],
      canBatchFolders: true,
      canBatchLifecycle: false,
      hasFiledSelection: true,
      manageableSelectedCount: 0,
      folders: threeFolders,
      tree,
      onToggleSelectAll() {},
      onBatchAssignFolders() {},
      onBatchAssign() {},
      onBatchCreateFolder() {},
      onBatchUnassign() {},
      onExit() {},
    }),
  );
  assert.match(batchHtml, /归入文件夹/);
  assert.match(batchHtml, /移出文件夹/);
  assertNoNestedInteractiveButtons(batchHtml, 'DirectoryBatchToolbar(multi-folder)');

  // Static source parity: shared FolderMultiAssignMenu used by BOTH Team & Personal directories
  const multiMenuSrc = readSource('src/components/directory/FolderMultiAssignMenu.tsx');
  const multiCssSrc = readSource('src/components/directory/folder-multi-assign.css');
  assert.match(multiMenuSrc, /role="checkbox"/, 'FolderMultiAssignMenu must render checkbox controls');
  assert.match(multiMenuSrc, /已达 5 个上限|已达 \$\{maxFoldersPerEvent\} 个上限/, 'must show 5-folder cap hint');
  assert.match(multiMenuSrc, /移出所有文件夹/, 'must include clear-all unfile action');
  assert.ok(multiMenuSrc.split(/\r?\n/).length <= 400, 'FolderMultiAssignMenu.tsx must stay <= 400 lines');
  assert.ok(multiCssSrc.split(/\r?\n/).length <= 400, 'folder-multi-assign.css must stay <= 400 lines');
  assert.doesNotMatch(multiCssSrc, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, 'folder-multi-assign.css must use --ui-* / oklch() only');
  assert.doesNotMatch(multiMenuSrc, /ux-lab/, 'FolderMultiAssignMenu.tsx must have zero ux-lab coupling');

  const cardSrc = readSource('src/components/directory/DirectoryEventCard.tsx');
  const batchSrc = readSource('src/components/directory/DirectoryBatchToolbar.tsx');
  const schemeSrc = readSource('src/components/directory/DirectorySchemeC.tsx');
  const personalSrc = readSource('src/components/directory/PersonalEventsDirectory.tsx');
  const teamHookSrc = readSource('src/components/directory/useTeamFoldersState.ts');
  const workspaceDirSrc = readSource('src/components/WorkspaceDirectory.tsx');

  assert.match(cardSrc, /FolderMultiAssignMenu/, 'DirectoryEventCard must use FolderMultiAssignMenu');
  assert.match(batchSrc, /FolderMultiAssignMenu/, 'DirectoryBatchToolbar must use FolderMultiAssignMenu');
  assert.match(schemeSrc, /onAssignFolders/, 'DirectorySchemeC must wire onAssignFolders');
  assert.match(personalSrc, /assignPersonalActivityFolderItems/, 'PersonalEventsDirectory must call assignPersonalActivityFolderItems');
  assert.match(teamHookSrc, /assignTeamActivityFolderItems/, 'useTeamFoldersState must call assignTeamActivityFolderItems');
  assert.match(workspaceDirSrc, /onAssignFolders=/, 'TeamDirectory must wire onAssignFolders into DirectorySchemeC');
  assert.match(workspaceDirSrc, /onBatchAssignFolders=/, 'TeamDirectory must wire onBatchAssignFolders into DirectoryBatchToolbar');
  assert.match(workspaceDirSrc, /selectedEventIds=/, 'TeamDirectory must pass selectedEventIds into DirectoryBatchToolbar');

  // Guarded set replacement preserves empty `{}` revision maps so SQL rejects concurrent unseen tag additions with PT409.
  const { validateExpectedFolderRevisions } = await import('../src/lib/activity-folders-wire.ts');
  assert.equal(validateExpectedFolderRevisions({}), null);
  assert.deepEqual(validateExpectedFolderRevisions({}, { allowEmpty: true }), {});
});
