import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ACTIVITY_FOLDER_ICON_KINDS,
  ACTIVITY_FOLDER_MAX_DEPTH,
  ACTIVITY_FOLDER_NAME_MAX_CHARS,
  ACTIVITY_FOLDER_TONES,
  DEFAULT_FOLDER_ICON,
  FOLDER_KANA_BADGE_MAX_CHARS,
  FOLDER_LATIN_BADGE_MAX_CHARS,
  isStrictStoredFolderIcon,
  isValidFolderIconKind,
  isValidFolderTone,
  resolveFolderIcon,
  sanitizeFolderBadgeInput,
  validateFolderIcon,
  validateFolderName,
} from '../src/lib/activity-folder-meta.ts';
import * as uxLabFolderMeta from '../src/lib/ux-lab-folder-meta.ts';
import {
  activityFolderBreadcrumb,
  applyActivityFolderAssignment,
  buildActivityFolderTree,
  canReparentPersonalFolder,
  countUnfiledActivities,
  filterActivitiesByFolder,
  findActivityFolder,
  hasDuplicateFolderName,
  removeActivityFolder,
  upsertActivityFolder,
  type PersonalActivityFolder,
  type TeamActivityFolder,
} from '../src/lib/activity-folder-domain.ts';
import {
  createPersonalActivityFolder,
  createTeamActivityFolder,
  deletePersonalActivityFolder,
  deleteTeamActivityFolder,
  loadPersonalActivityFolders,
  loadTeamActivityFolders,
  parsePersonalActivityFolders,
  parseTeamActivityFolders,
  reorderPersonalActivityFolders,
  reorderTeamActivityFolders,
  setPersonalActivityFolderItems,
  setTeamActivityFolderItems,
  updatePersonalActivityFolder,
  updateTeamActivityFolder,
} from '../src/lib/activity-folders.ts';
import { MemberRpcFailure } from '../src/lib/member-operations.ts';

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const teamId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherTeamId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
const folder1 = '11111111-1111-4111-8111-111111111111';
const folder2 = '22222222-2222-4222-8222-222222222222';
const folder3 = '33333333-3333-4333-8333-333333333333';
const event1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const event2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const event3 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
const ts = '2026-12-16T10:00:00Z';

function makeTeamFolder(overrides: Partial<TeamActivityFolder> = {}): TeamActivityFolder {
  return {
    id: folder1,
    scope: 'team',
    teamId,
    parentId: null,
    name: 'コミケ系列',
    colorTone: 'pine',
    icon: { kind: 'latin', badgeText: 'CMK' },
    sortOrder: 0,
    revision: 1,
    eventIds: [event1],
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function makePersonalFolder(overrides: Partial<PersonalActivityFolder> = {}): PersonalActivityFolder {
  return {
    id: folder1,
    scope: 'personal',
    parentId: null,
    name: '大型総合',
    colorTone: 'sakura',
    icon: { kind: 'kana', badgeText: 'ボ' },
    sortOrder: 0,
    revision: 1,
    eventIds: [event1],
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function createMockClient() {
  const session = { user: { id: userId, is_anonymous: false }, access_token: 'test-token' };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const hooks = {
    rpc(_name: string, _args: Record<string, unknown>): { data: unknown; error: { code: string } | null; status: number } {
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

test('ux-lab-folder-meta cleanly re-exports activity-folder-meta primitives', () => {
  assert.equal(uxLabFolderMeta.UX_LAB_FOLDER_TONES, ACTIVITY_FOLDER_TONES);
  assert.equal(uxLabFolderMeta.UX_LAB_FOLDER_ICON_KINDS, ACTIVITY_FOLDER_ICON_KINDS);
  assert.equal(uxLabFolderMeta.validateFolderIcon, validateFolderIcon);
  assert.equal(uxLabFolderMeta.sanitizeFolderBadgeInput, sanitizeFolderBadgeInput);
  assert.equal(uxLabFolderMeta.resolveFolderIcon, resolveFolderIcon);
});

test('9x9 folder tones, icon kinds, badges, and names match Postgres CHECK rules', () => {
  assert.equal(ACTIVITY_FOLDER_TONES.length, 9);
  assert.equal(ACTIVITY_FOLDER_ICON_KINDS.length, 9);
  assert.equal(FOLDER_LATIN_BADGE_MAX_CHARS, 3);
  assert.equal(FOLDER_KANA_BADGE_MAX_CHARS, 1);

  for (const tone of ACTIVITY_FOLDER_TONES) assert.equal(isValidFolderTone(tone), true);
  for (const badTone of ['', 'Pine', 'red', 'pine ', null, 123]) assert.equal(isValidFolderTone(badTone), false);

  for (const kind of ACTIVITY_FOLDER_ICON_KINDS) assert.equal(isValidFolderIconKind(kind), true);
  for (const badKind of ['', 'star', 'Folder', null]) assert.equal(isValidFolderIconKind(badKind), false);

  // Latin badge: 1..3 ASCII alnum
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: ' M3 ' }), { ok: true, icon: { kind: 'latin', badgeText: 'M3' } });
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: 'C10' }), { ok: true, icon: { kind: 'latin', badgeText: 'C10' } });
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: '' }), { ok: false, reason: 'badge_empty' });
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: 'C109' }), { ok: false, reason: 'latin_too_long' });
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: 'A-1' }), { ok: false, reason: 'latin_invalid_char' });
  assert.deepEqual(validateFolderIcon({ kind: 'latin', badgeText: 'Ａ' }), { ok: false, reason: 'latin_invalid_char' });

  // Kana badge: 1 NFC Hiragana/Katakana
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: 'ホ\u3099' }), { ok: true, icon: { kind: 'kana', badgeText: 'ボ' } });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: 'ぁ' }), { ok: true, icon: { kind: 'kana', badgeText: 'ぁ' } });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: 'ヺ' }), { ok: true, icon: { kind: 'kana', badgeText: 'ヺ' } });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: '' }), { ok: false, reason: 'badge_empty' });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: 'ボマ' }), { ok: false, reason: 'kana_too_long' });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: '音' }), { ok: false, reason: 'kana_invalid_char' });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: 'ー' }), { ok: false, reason: 'kana_invalid_char' });
  assert.deepEqual(validateFolderIcon({ kind: 'kana', badgeText: '・' }), { ok: false, reason: 'kana_invalid_char' });

  // Strict wire icon checks reject unnormalized or malformed payloads
  assert.equal(isStrictStoredFolderIcon({ kind: 'folder' }), true);
  assert.equal(isStrictStoredFolderIcon({ kind: 'folder', badgeText: '' }), false);
  assert.equal(isStrictStoredFolderIcon({ kind: 'latin', badgeText: 'CMK' }), true);
  assert.equal(isStrictStoredFolderIcon({ kind: 'latin', badgeText: ' CMK' }), false);
  assert.equal(isStrictStoredFolderIcon({ kind: 'kana', badgeText: 'ボ' }), true);
  assert.equal(isStrictStoredFolderIcon({ kind: 'kana', badgeText: 'ホ\u3099' }), false);
  assert.deepEqual(resolveFolderIcon({ icon: { kind: 'latin', badgeText: 'INVALID' } }), DEFAULT_FOLDER_ICON);

  // Name validation (code-point length & control chars)
  assert.deepEqual(validateFolderName('　夏コミ精選　'), { ok: true, name: '夏コミ精選' });
  assert.deepEqual(validateFolderName('😀'.repeat(ACTIVITY_FOLDER_NAME_MAX_CHARS)), {
    ok: true,
    name: '😀'.repeat(ACTIVITY_FOLDER_NAME_MAX_CHARS),
  });
  assert.deepEqual(validateFolderName('   '), { ok: false, reason: 'empty_name' });
  assert.deepEqual(validateFolderName('a'.repeat(ACTIVITY_FOLDER_NAME_MAX_CHARS + 1)), { ok: false, reason: 'too_long' });
  assert.deepEqual(validateFolderName('bad\nline'), { ok: false, reason: 'invalid_char' });
});

test('folder domain enforces tree ordering, cycle/depth guards, single-folder exclusivity, revision parity, and unfiled derivation', () => {
  const root = makePersonalFolder({ id: folder1, parentId: null, name: 'Root', sortOrder: 0, revision: 1, eventIds: [event1] });
  const child = makePersonalFolder({ id: folder2, parentId: folder1, name: 'Child', sortOrder: 1, revision: 1, eventIds: [event2] });
  const leaf = makePersonalFolder({ id: folder3, parentId: folder2, name: 'Leaf', sortOrder: 2, revision: 1, eventIds: [] });
  const folders = [leaf, child, root];
  const allEvents = [{ id: event1 }, { id: event2 }, { id: event3 }];

  // Tree rolls up descendant counts without losing order
  const tree = buildActivityFolderTree(folders, [event1, event2, event3]);
  assert.deepEqual(
    tree.map(n => ({ id: n.folder.id, depth: n.depth, directCount: n.directCount, count: n.count })),
    [
      { id: folder1, depth: 0, directCount: 1, count: 2 },
      { id: folder2, depth: 1, directCount: 1, count: 1 },
      { id: folder3, depth: 2, directCount: 0, count: 0 },
    ],
  );
  assert.deepEqual(activityFolderBreadcrumb(folders, folder3).map(f => f.id), [folder1, folder2, folder3]);

  // Filtering: all / subtree / unfiled
  assert.deepEqual(filterActivitiesByFolder(allEvents, folders, null).map(e => e.id), [event1, event2, event3]);
  assert.deepEqual(filterActivitiesByFolder(allEvents, folders, folder1).map(e => e.id), [event1, event2]);
  assert.deepEqual(filterActivitiesByFolder(allEvents, folders, folder2).map(e => e.id), [event2]);
  assert.deepEqual(filterActivitiesByFolder(allEvents, folders, '__unfiled__').map(e => e.id), [event3]);
  assert.equal(countUnfiledActivities([event1, event2, event3], folders), 1);
  assert.equal(findActivityFolder(folders, event2)?.id, folder2);
  assert.equal(findActivityFolder(folders, event3), null);

  // Exclusive move & unfile with authoritative revision propagation
  const moved = applyActivityFolderAssignment(folders, [event1.toUpperCase()], folder3.toUpperCase(), {
    [folder1]: 2,
    [folder3]: 2,
  });
  assert.deepEqual(moved.find(f => f.id === folder1)?.eventIds, []);
  assert.equal(moved.find(f => f.id === folder1)?.revision, 2);
  assert.deepEqual(moved.find(f => f.id === folder3)?.eventIds, [event1]);
  assert.equal(moved.find(f => f.id === folder3)?.revision, 2);
  const unfiled = applyActivityFolderAssignment(moved, [event1], null, { [folder3]: 3 });
  assert.equal(countUnfiledActivities([event1, event2, event3], unfiled), 2);
  assert.equal(unfiled.find(f => f.id === folder3)?.revision, 3);

  // Upsert preserves single-folder exclusivity across namespace and propagates source folder revisions
  const upserted = upsertActivityFolder(folders, makePersonalFolder({
    id: folder3,
    parentId: folder2,
    name: 'Leaf Updated',
    sortOrder: 2,
    revision: 2,
    eventIds: [event1],
  }), { [folder1]: 2 });
  assert.deepEqual(upserted.find(f => f.id === folder1)?.eventIds, []);
  assert.equal(upserted.find(f => f.id === folder1)?.revision, 2);
  assert.deepEqual(upserted.find(f => f.id === folder3)?.eventIds, [event1]);

  // Removing middle folder lifts children to parent AND increments lifted child's revision to match SQL
  const afterRemove = removeActivityFolder(folders, folder2);
  assert.equal(afterRemove.find(f => f.id === folder3)?.parentId, folder1);
  assert.equal(afterRemove.find(f => f.id === folder3)?.revision, 2);
  assert.equal(afterRemove.find(f => f.id === folder1)?.revision, 1);

  // Duplicate CI name detection
  assert.equal(hasDuplicateFolderName(folders, '  root '), true);
  assert.equal(hasDuplicateFolderName(folders, 'root', folder1), false);

  // Reparent validation: self, cycle, missing parent, and max depth (including subtree height)
  assert.deepEqual(canReparentPersonalFolder(folders, folder1, folder1), { ok: false, reason: 'self_parent' });
  assert.deepEqual(canReparentPersonalFolder(folders, folder1, folder3), { ok: false, reason: 'cycle' });
  assert.deepEqual(canReparentPersonalFolder(folders, folder3, '99999999-9999-4999-8999-999999999999'), {
    ok: false,
    reason: 'parent_not_found',
  });
  assert.deepEqual(canReparentPersonalFolder(folders, folder3, null), { ok: true });

  // Build chain depth 0..5 + separate 2-node subtree (height 1) -> reparenting under depth 5 yields depth 7 > 6
  const chain: Array<{ id: string; parentId: string | null }> = [];
  for (let i = 0; i <= ACTIVITY_FOLDER_MAX_DEPTH - 1; i++) {
    chain.push({ id: `n-${i}`, parentId: i === 0 ? null : `n-${i - 1}` });
  }
  chain.push({ id: 'sub-parent', parentId: null }, { id: 'sub-child', parentId: 'sub-parent' });
  assert.deepEqual(canReparentPersonalFolder(chain, 'sub-parent', `n-${ACTIVITY_FOLDER_MAX_DEPTH - 1}`), {
    ok: false,
    reason: 'max_depth',
  });
  assert.deepEqual(canReparentPersonalFolder(chain, 'sub-parent', `n-${ACTIVITY_FOLDER_MAX_DEPTH - 2}`), {
    ok: true,
  });
});

test('wire parsers reject cross-team leakage, >5 multi-folder cap violations, and invalid personal hierarchies (cycles, missing parents, depth > 6)', () => {
  const validTeam = makeTeamFolder();
  const parsedTeam = parseTeamActivityFolders({ teamId, canManage: true, folders: [validTeam] }, teamId.toUpperCase());
  assert.equal(parsedTeam.teamId, teamId);
  assert.equal(parsedTeam.folders.length, 1);

  // Cross-team folder inside snapshot rejected
  assert.throws(() => parseTeamActivityFolders({
    teamId,
    canManage: true,
    folders: [{ ...validTeam, teamId: otherTeamId }],
  }, teamId), /无法核对/);

  // Same event in 6 folders (exceeds D1-Plus max 5 cap) rejected
  const sixTeamFolders = Array.from({ length: 6 }, (_, idx) => makeTeamFolder({
    id: `11111111-1111-4111-8111-11111111110${idx + 1}`,
    name: `Team ${idx + 1}`,
    sortOrder: idx,
    eventIds: [idx === 1 ? event1.toUpperCase() : event1],
  }));
  assert.throws(() => parseTeamActivityFolders({
    teamId,
    canManage: true,
    folders: sixTeamFolders,
  }, teamId), /无法核对/);

  // Personal parser rejects self-parent, >5 folder cap, 2-folder cycle, missing parent, and depth-7 tree
  assert.throws(() => parsePersonalActivityFolders({
    folders: [makePersonalFolder({ id: folder1, parentId: folder1 })],
  }), /无法核对/);
  const sixPersonalFolders = Array.from({ length: 6 }, (_, idx) => makePersonalFolder({
    id: `22222222-2222-4222-8222-22222222220${idx + 1}`,
    name: `Personal ${idx + 1}`,
    sortOrder: idx,
    eventIds: [event1],
  }));
  assert.throws(() => parsePersonalActivityFolders({
    folders: sixPersonalFolders,
  }), /无法核对/);
  assert.throws(() => parsePersonalActivityFolders({
    folders: [
      makePersonalFolder({ id: folder1, name: 'Cycle A', parentId: folder2, eventIds: [] }),
      makePersonalFolder({ id: folder2, name: 'Cycle B', parentId: folder1, eventIds: [] }),
    ],
  }), /无法核对/);
  assert.throws(() => parsePersonalActivityFolders({
    folders: [
      makePersonalFolder({ id: folder1, name: 'Orphan', parentId: '99999999-9999-4999-8999-999999999999', eventIds: [] }),
    ],
  }), /无法核对/);
  const depthSevenFolders = Array.from({ length: ACTIVITY_FOLDER_MAX_DEPTH + 2 }, (_, idx) => {
    const hex = String(idx + 1).padStart(12, '0');
    const prevHex = String(idx).padStart(12, '0');
    return makePersonalFolder({
      id: `00000000-0000-4000-8000-${hex}`,
      parentId: idx === 0 ? null : `00000000-0000-4000-8000-${prevHex}`,
      name: `Depth ${idx}`,
      sortOrder: idx,
      eventIds: [],
    });
  });
  assert.throws(() => parsePersonalActivityFolders({ folders: depthSevenFolders }), /无法核对/);
  // Depth 6 (7 nodes: depth 0..6) must succeed
  const depthSixParsed = parsePersonalActivityFolders({ folders: depthSevenFolders.slice(0, ACTIVITY_FOLDER_MAX_DEPTH + 1) });
  assert.equal(depthSixParsed.folders.length, ACTIVITY_FOLDER_MAX_DEPTH + 1);
});

test('team activity folder RPC wrappers canonicalize UUIDs, validate permutations/counts, and map PT409 / 42501 / 23505', async () => {
  const { client, hooks, calls } = createMockClient();

  // Client pre-flight validation rejects bad payloads without firing RPCs
  await assert.rejects(createTeamActivityFolder(client, userId, { teamId, name: '   ' }), /名称/);
  await assert.rejects(
    createTeamActivityFolder(client, userId, { teamId, name: 'Bad', icon: { kind: 'latin', badgeText: 'C109' } }),
    /1–3/,
  );
  await assert.rejects(
    setTeamActivityFolderItems(client, userId, { teamId, eventIds: [], folderId: folder1 }),
    /至少选择/,
  );
  await assert.rejects(
    setTeamActivityFolderItems(client, userId, { teamId, eventIds: [event1], folderId: null, expectedFolderRevision: 1 }),
    /无需指定/,
  );
  await assert.rejects(
    reorderTeamActivityFolders(client, userId, teamId, [folder1, folder2], [folder1]),
    /不一致/,
  );
  assert.equal(calls.length, 0);

  // Load with uppercase teamId canonicalizes before request and comparison
  hooks.rpc = (name, args) => {
    assert.equal(name, 'list_team_activity_folders');
    assert.deepEqual(args, { p_team_id: teamId });
    return { data: { teamId, canManage: true, folders: [makeTeamFolder()] }, error: null, status: 200 };
  };
  const loaded = await loadTeamActivityFolders(client, userId, teamId.toUpperCase());
  assert.equal(loaded.teamId, teamId);
  assert.equal(loaded.canManage, true);

  // Create with NFD kana normalization & mixed-case duplicate eventIds deduplicated cleanly
  hooks.rpc = (name, args) => {
    assert.equal(name, 'create_team_activity_folder');
    assert.deepEqual(args, {
      p_team_id: teamId,
      p_name: 'ボマス',
      p_color_tone: 'sakura',
      p_icon_kind: 'kana',
      p_icon_badge_text: 'ボ',
      p_assign_event_ids: [event1, event2],
    });
    return {
      data: {
        folder: makeTeamFolder({
          id: folder2,
          name: 'ボマス',
          colorTone: 'sakura',
          icon: { kind: 'kana', badgeText: 'ボ' },
          eventIds: [event1, event2],
        }),
        updatedFolderRevisions: { [folder1]: 2 },
      },
      error: null,
      status: 200,
    };
  };
  const created = await createTeamActivityFolder(client, userId, {
    teamId: teamId.toUpperCase(),
    name: '  ボマス ',
    colorTone: 'sakura',
    icon: { kind: 'kana', badgeText: 'ホ\u3099' },
    assignEventIds: [event1.toUpperCase(), event2, event1.toLowerCase()],
  });
  assert.deepEqual(created.folder.icon, { kind: 'kana', badgeText: 'ボ' });
  assert.deepEqual(created.updatedFolderRevisions, { [folder1]: 2 });

  // Update & PT409 conflict mapping
  hooks.rpc = () => ({ data: null, error: { code: 'PT409' }, status: 409 });
  await assert.rejects(
    updateTeamActivityFolder(client, userId, {
      teamId,
      folderId: folder1,
      expectedRevision: 1,
      name: 'Updated',
      colorTone: 'indigo',
      icon: { kind: 'artbook' },
    }),
    err => err instanceof MemberRpcFailure && err.code === 'PT409' && /刷新/.test(err.message),
  );

  // Duplicate name 23505 & forbidden 42501 mapping
  hooks.rpc = () => ({ data: null, error: { code: '23505' }, status: 409 });
  await assert.rejects(
    createTeamActivityFolder(client, userId, { teamId, name: 'Dup' }),
    err => err instanceof MemberRpcFailure && err.code === '23505' && /同名/.test(err.message),
  );
  hooks.rpc = () => ({ data: null, error: { code: '42501' }, status: 403 });
  await assert.rejects(
    deleteTeamActivityFolder(client, userId, { teamId, folderId: folder1, expectedRevision: 1 }),
    err => err instanceof MemberRpcFailure && err.code === '42501' && /权限/.test(err.message),
  );

  // Reject partial affectedCount on assignment response
  hooks.rpc = () => ({
    data: { teamId, folderId: folder2, eventIds: [event1, event2], affectedCount: 1, updatedFolderRevisions: {} },
    error: null,
    status: 200,
  });
  await assert.rejects(
    setTeamActivityFolderItems(client, userId, { teamId, eventIds: [event1, event2], folderId: folder2 }),
    /无法核对/,
  );

  // Delete (with uppercase IDs), reorder (with expectedFolderIds), batch assign (with updatedFolderRevisions)
  hooks.rpc = (name, args) => {
    if (name === 'delete_team_activity_folder') {
      assert.deepEqual(args, { p_team_id: teamId, p_folder_id: folder1, p_expected_revision: 2 });
      return { data: { teamId, folderId: folder1, deleted: true, unfiledEventCount: 3 }, error: null, status: 200 };
    }
    if (name === 'reorder_team_activity_folders') {
      assert.deepEqual(args, {
        p_team_id: teamId,
        p_folder_ids: [folder2, folder1],
        p_expected_folder_ids: [folder1, folder2],
      });
      return {
        data: {
          teamId,
          canManage: true,
          folders: [
            makeTeamFolder({ id: folder2, sortOrder: 0, eventIds: [] }),
            makeTeamFolder({ id: folder1, sortOrder: 1, eventIds: [event1] }),
          ],
        },
        error: null,
        status: 200,
      };
    }
    assert.equal(name, 'set_team_activity_folder_items');
    assert.deepEqual(args, {
      p_team_id: teamId,
      p_event_ids: [event1, event2],
      p_folder_id: folder2,
      p_expected_folder_revision: 3,
    });
    return {
      data: {
        teamId,
        folderId: folder2,
        eventIds: [event1, event2],
        affectedCount: 2,
        updatedFolderRevisions: { [folder1]: 2, [folder2]: 4 },
      },
      error: null,
      status: 200,
    };
  };
  const delRes = await deleteTeamActivityFolder(client, userId, {
    teamId: teamId.toUpperCase(),
    folderId: folder1.toUpperCase(),
    expectedRevision: 2,
  });
  assert.equal(delRes.folderId, folder1);
  assert.equal(delRes.unfiledEventCount, 3);
  assert.equal((await reorderTeamActivityFolders(client, userId, teamId, [folder2.toUpperCase(), folder1], [folder1, folder2])).folders[0].id, folder2);
  const assignRes = await setTeamActivityFolderItems(client, userId, {
    teamId,
    eventIds: [event1.toUpperCase(), event2, event1.toLowerCase()],
    folderId: folder2.toUpperCase(),
    expectedFolderRevision: 3,
  });
  assert.equal(assignRes.affectedCount, 2);
  assert.deepEqual(assignRes.updatedFolderRevisions, { [folder1]: 2, [folder2]: 4 });
});

test('personal activity folder RPC wrappers canonicalize UUIDs, validate counts/reorders, and handle hierarchy', async () => {
  const { client, hooks, calls } = createMockClient();

  await assert.rejects(
    updatePersonalActivityFolder(client, userId, {
      folderId: folder1.toUpperCase(),
      expectedRevision: 1,
      name: 'Self',
      colorTone: 'pine',
      icon: { kind: 'folder' },
      parentId: folder1.toLowerCase(),
      updateParent: true,
    }),
    /自身下级/,
  );
  assert.equal(calls.length, 0);

  // Reject partial affectedCount on personal assignment
  hooks.rpc = () => ({
    data: { folderId: folder1, eventIds: [event1, event2], affectedCount: 1, updatedFolderRevisions: {} },
    error: null,
    status: 200,
  });
  await assert.rejects(
    setPersonalActivityFolderItems(client, userId, { eventIds: [event1, event2], folderId: folder1 }),
    /无法核对/,
  );

  hooks.rpc = (name, args) => {
    if (name === 'list_personal_activity_folders') {
      assert.deepEqual(args, {});
      return { data: { folders: [makePersonalFolder()] }, error: null, status: 200 };
    }
    if (name === 'create_personal_activity_folder') {
      assert.deepEqual(args, {
        p_name: '子フォルダ',
        p_color_tone: 'jade',
        p_icon_kind: 'torii',
        p_icon_badge_text: null,
        p_parent_id: folder1,
        p_assign_event_ids: [event1, event3],
      });
      return {
        data: {
          folder: makePersonalFolder({
            id: folder2,
            parentId: folder1,
            name: '子フォルダ',
            colorTone: 'jade',
            icon: { kind: 'torii' },
            eventIds: [event1, event3],
          }),
          updatedFolderRevisions: { [folder1]: 2 },
        },
        error: null,
        status: 200,
      };
    }
    if (name === 'update_personal_activity_folder') {
      assert.deepEqual(args, {
        p_folder_id: folder2,
        p_expected_revision: 1,
        p_name: '根に移す',
        p_color_tone: 'amber',
        p_icon_kind: 'latin',
        p_icon_badge_text: 'C10',
        p_parent_id: null,
        p_update_parent: true,
      });
      return {
        data: {
          folder: makePersonalFolder({
            id: folder2,
            parentId: null,
            name: '根に移す',
            colorTone: 'amber',
            icon: { kind: 'latin', badgeText: 'C10' },
            revision: 2,
          }),
        },
        error: null,
        status: 200,
      };
    }
    if (name === 'delete_personal_activity_folder') {
      assert.deepEqual(args, { p_folder_id: folder1, p_expected_revision: 1 });
      return {
        data: { folderId: folder1, deleted: true, unfiledEventCount: 1, reparentedChildCount: 1 },
        error: null,
        status: 200,
      };
    }
    if (name === 'reorder_personal_activity_folders') {
      assert.deepEqual(args, {
        p_folder_ids: [folder2, folder1],
        p_expected_folder_ids: [folder1, folder2],
      });
      return {
        data: {
          folders: [
            makePersonalFolder({ id: folder2, sortOrder: 0, eventIds: [] }),
            makePersonalFolder({ id: folder1, sortOrder: 1, eventIds: [event1] }),
          ],
        },
        error: null,
        status: 200,
      };
    }
    assert.equal(name, 'set_personal_activity_folder_items');
    assert.deepEqual(args, {
      p_event_ids: [event1, event2],
      p_folder_id: null,
      p_expected_folder_revision: null,
    });
    return {
      data: {
        folderId: null,
        eventIds: [event1, event2],
        affectedCount: 1,
        updatedFolderRevisions: { [folder1]: 2 },
      },
      error: null,
      status: 200,
    };
  };

  assert.equal((await loadPersonalActivityFolders(client, userId)).folders.length, 1);
  const created = await createPersonalActivityFolder(client, userId, {
    name: '子フォルダ',
    colorTone: 'jade',
    icon: { kind: 'torii' },
    parentId: folder1.toUpperCase(),
    assignEventIds: [event1.toUpperCase(), event3, event1.toLowerCase()],
  });
  assert.equal(created.folder.parentId, folder1);
  assert.deepEqual(created.updatedFolderRevisions, { [folder1]: 2 });

  const updated = await updatePersonalActivityFolder(client, userId, {
    folderId: folder2.toUpperCase(),
    expectedRevision: 1,
    name: '根に移す',
    colorTone: 'amber',
    icon: { kind: 'latin', badgeText: 'C10' },
    parentId: null,
    updateParent: true,
  });
  assert.equal(updated.parentId, null);
  assert.equal(updated.revision, 2);

  const deleted = await deletePersonalActivityFolder(client, userId, { folderId: folder1.toUpperCase(), expectedRevision: 1 });
  assert.equal(deleted.folderId, folder1);
  assert.equal(deleted.reparentedChildCount, 1);

  const reordered = await reorderPersonalActivityFolders(client, userId, [folder2.toUpperCase(), folder1], [folder1, folder2]);
  assert.equal(reordered.folders[0].id, folder2);

  const unfiled = await setPersonalActivityFolderItems(client, userId, { eventIds: [event1, event2], folderId: null });
  assert.equal(unfiled.folderId, null);
  assert.equal(unfiled.affectedCount, 1);
  assert.deepEqual(unfiled.updatedFolderRevisions, { [folder1]: 2 });
});
