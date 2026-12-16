import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PGlite } from '@electric-sql/pglite';
import type { SaveTeamProfileInput } from '../src/lib/team-profile.ts';
import { workspaceFromAccessSpaces } from '../src/lib/workspace-selection.ts';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const source = (path: string) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const [setup, ...cases] = (await source('database/verify-v060-team-profiles-and-assets.sql')).split(/^-- case: /m);
assert.ok(cases.length >= 8);
assert.match(setup, /^begin;/m);
assert.match(cases.at(-1)!, /\brollback;\s*$/i);
describe('team profiles on the full migration chain', () => {
  let db: PGlite;
  before(async () => {
    db = await openFullMigratedDatabase();
    await db.exec(setup);
  });
  after(async () => {
    if (db) try { await db.exec('rollback'); } finally { await db.close(); }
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

test('new modules stay within 400 lines and migration is LF UTF-8', async () => {
  for (const file of ['team-profile', 'useTeamAssets']) {
    assert.ok((await source('src/lib/' + file + '.ts')).trimEnd().split('\n').length <= 400);
  }
  const migration = await source('supabase/migrations/20261218020000_v060_team_profiles_and_assets.sql');
  assert.match(migration, /^begin;\nset local lock_timeout = '5s';/);
  assert.doesNotMatch(migration, /\r|\uFFFD|40001/);
  assert.match(migration, /notify pgrst, 'reload schema';\ncommit;\s*$/);
});

const teamId = crypto.randomUUID(), user = crypto.randomUUID(), other = crypto.randomUUID();
const rect = { x: 0, y: 0, width: 1, height: 1 };
const crop = { landscape: rect, portrait: rect };
const base = {
  teamId, shortCode: 'ABC', summary: '', palette: 'pine', bannerMotif: 'comiket', iconInitial: '🌲森',
  iconPath: null, bannerPath: null, bannerCrop: null, bioMarkdown: '# Bio',
} as const;
const draft: SaveTeamProfileInput = { ...base, expectedRevision: 0, gallery: [] };
const profile = { ...base, teamName: 'Team', teamRole: 'owner', canEdit: true, memberCount: 3, totalEventCount: 2,
  activeEventCount: 1, revision: 1, gallery: [], updatedAt: new Date().toISOString() };
const file = new File(['test'], 'image.png', { type: 'image/png' });

function mockClient() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const signs: string[][] = [];
  const hooks = {
    user, fail: false, suffix: '', beforeSign: () => {},
    respond(args: Record<string, unknown>): unknown {
      return { ...profile, iconPath: args.p_icon_path, bannerPath: args.p_banner_path, bannerCrop: args.p_banner_crop,
        gallery: args.p_gallery, discardedPaths: [] };
    },
  };
  const client = {
    supabaseUrl: 'https://example.test',
    auth: { async getSession() { return { data: { session: { user: { id: hooks.user }, access_token: 'test' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      const result = name === 'save_team_profile' && hooks.fail ? { error: { code: 'PT409' }, status: 409 }
        : { data: name === 'discard_unattached_team_assets' ? { discardedCount: 1 }
          : name === 'get_team_profile' ? profile : hooks.respond(args), error: null, status: 200 };
      return { setHeader() { return Object.assign(Promise.resolve(result), { abortSignal: () => Promise.resolve(result) }); } };
    },
    functions: { async invoke(_: string, { body }: { body: { paths: string[]; bucket: string } }) {
      assert.equal(body.bucket, 'stallrun-team-assets');
      signs.push(body.paths);
      hooks.beforeSign();
      return { data: { urls: Object.fromEntries(body.paths.map(p => [p, 'https://example.test/' + hooks.user + '/' + p + hooks.suffix])) } };
    } },
  } as unknown as SupabaseClient;
  return { client, hooks, calls, signs };
}

test('strict scoped paths, Unicode lengths, gallery and dual crop validation', async () => {
  const api = await import('../src/lib/team-profile.ts');
  const path = api.buildTeamAssetPath(teamId, 'gallery', 'jpg');
  assert.ok(api.isValidTeamAssetPath(teamId, 'gallery', path));
  for (const bad of [path.toUpperCase(), path + '/x', path.replace('.jpg', '.gif'), path.replace(teamId, other), 'bad']) {
    assert.ok(!api.isValidTeamAssetPath(teamId, 'gallery', bad));
  }
  assert.ok(!api.isValidTeamAssetPath(teamId, 'banner', path));
  assert.ok(api.validateTeamProfileDraft({ ...draft, shortCode: '🌲'.repeat(6), summary: '字'.repeat(120),
    bioMarkdown: 'a'.repeat(4000), gallery: [{ kind: 'remote', path, caption: 'a'.repeat(80) }] }).ok);
  const remote = { kind: 'remote', path, caption: '' };
  for (const change of [{ shortCode: '1234567' }, { summary: 'x'.repeat(121) }, { iconInitial: 'abc' },
    { bioMarkdown: 'a'.repeat(4001) }, { palette: 'red' }, { bannerMotif: 'fake' }, { iconPath: path },
    { name: '  ' }, { name: 'a\nb' }, { bannerCrop: crop }, { bannerFile: file, bannerCrop: {} },
    { gallery: [remote, remote] }, { gallery: [{ ...remote, caption: 'x'.repeat(81) }] },
    { gallery: Array(10).fill({ kind: 'local', file, caption: '' }) }, { expectedRevision: -1 }]) {
    assert.ok(!api.validateTeamProfileDraft({ ...draft, ...change } as SaveTeamProfileInput).ok, JSON.stringify(change));
  }
  assert.deepEqual(api.parseTeamProfile(profile), profile);
  assert.throws(() => api.parseTeamProfile({ ...profile, teamRole: 'member' }));
  assert.throws(() => api.parseTeamProfile({ ...profile, gallery: [{ path, caption: '', extra: 1 }] }));
  assert.deepEqual(await api.loadTeamProfile(mockClient().client, user, teamId), profile);
});

test('directory fields remain absent on old backends and guest navigation, invalid summaries fail closed', async () => {
  const { parseMyAccessSpaces } = await import('../src/lib/access-passphrases.ts');
  const team = { id: teamId, name: 'Team', role: 'member', isMine: false, canManage: false, membershipKind: 'member' };
  const parse = (fields: object) => parseMyAccessSpaces({ teams: [{ ...team, ...fields }], events: [] });
  assert.deepEqual(parse({}).teams, [team]);
  const summary = { shortCode: 'ABC', summary: 'About', palette: 'sky', bannerMotif: 'music', iconInitial: 'T',
    iconPath: null, bannerPath: teamId + '/banner/' + crypto.randomUUID() + '.png', bannerCrop: crop,
    galleryCount: 9, profileRevision: 2, memberCount: 3, activeEventCount: 1, totalEventCount: 2 };
  const spaces = parse(summary);
  const rows = workspaceFromAccessSpaces({ ...spaces, events: [{ id: crypto.randomUUID(), name: 'Event', teamId: other,
    teamName: 'Other', teamRole: 'member', role: 'viewer', membershipKind: 'event_guest', isMine: false,
    canManage: false, isGuest: true, status: 'active', startsAt: null, privacy: 'low', canViewMemberProfiles: true }] });
  assert.deepEqual(rows.teams, [{ id: teamId, name: 'Team', role: 'member', membershipKind: 'member', ...summary },
    { id: other, name: 'Other', role: 'member', membershipKind: 'event_guest' }]);
  for (const bad of [{ galleryCount: 10 }, { profileRevision: -1 }, { memberCount: '3' }, { bannerCrop: crop },
    { palette: 'red' }, { activeEventCount: 2, totalEventCount: 1 }, { iconPath: summary.bannerPath }]) assert.throws(() => parse(bad));
});

test('save compresses local files in one batch, preserves gallery order and evicts old URLs', async () => {
  const api = await import('../src/lib/team-profile.ts');
  const { client, hooks, calls } = mockClient();
  const old = api.buildTeamAssetPath(teamId, 'icon'), path = api.buildTeamAssetPath(teamId, 'gallery');
  await api.signTeamAssetPaths(client, user, [old]);
  const respond = hooks.respond;
  hooks.respond = args => ({ ...respond(args) as object, discardedPaths: [old] });
  let prepared = 0, batches = 0;
  const saved = await api.saveTeamProfile(client, user, { ...draft, iconFile: file, bannerFile: file, bannerCrop: crop,
    gallery: [{ kind: 'local', file, caption: 'New' }, { kind: 'remote', path, caption: 'Keep' }] }, undefined, {
    async prepareImage() { prepared++; return new File(['out'], 'out.webp', { type: 'image/webp' }); },
    async uploadBatch(_, bucket, uploads, _signal, bearer, confirm) {
      assert.equal(bucket, api.TEAM_ASSETS_BUCKET);
      assert.equal(bearer, 'Bearer test');
      assert.equal(prepared, 3);
      assert.equal(uploads.length, 3);
      batches++;
      for (const item of uploads) { assert.match(item.path, /\.webp$/); confirm!(item.path); }
    },
  });
  assert.equal(batches, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'save_team_profile');
  assert.deepEqual(saved.profile.bannerCrop, crop);
  assert.deepEqual(saved.profile.gallery[1], { path, caption: 'Keep' });
  assert.equal(saved.profile.gallery[0].caption, 'New');
  assert.deepEqual(saved.discardedPaths, [old]);
  assert.equal(api.peekSignedTeamAssetUrl(client, user, old), undefined);
});

test('conflict, aborted and partial batches clean up only newly allocated paths using an independent signal', async () => {
  const api = await import('../src/lib/team-profile.ts');
  for (const mode of ['conflict', 'abort', 'partial']) {
    const { client, hooks, calls } = mockClient();
    hooks.fail = true;
    const controller = new AbortController();
    let uploaded = '';
    await assert.rejects(api.saveTeamProfile(client, user, { ...draft, iconFile: file, bannerFile: file,
      gallery: [{ kind: 'remote', path: api.buildTeamAssetPath(teamId, 'gallery'), caption: '' }] }, controller.signal, {
      async prepareImage(input) { return input; },
      async uploadBatch(_, _bucket, uploads, _signal, _bearer, confirm) {
        uploaded = uploads[0].path;
        confirm!(uploaded);
        if (mode === 'partial') throw new Error('upload failed');
        confirm!(uploads[1].path);
        if (mode === 'abort') controller.abort();
      },
    }), mode === 'conflict' ? { code: 'PT409' } : /abort|upload failed/i);
    assert.equal(calls.at(-1)?.name, 'discard_unattached_team_assets');
    const paths = calls.at(-1)?.args.p_paths as string[];
    assert.ok(paths.includes(uploaded));
    assert.ok(paths.every(p => !p.includes('/gallery/')));
  }
});

test('hook and service share one cache, deduplicate and isolate client and session changes', async () => {
  const api = await import('../src/lib/team-profile.ts');
  const hook = await import('../src/lib/useTeamAssets.ts');
  const { client, hooks, signs } = mockClient();
  const path = api.buildTeamAssetPath(teamId, 'icon');
  const [first, second] = await Promise.all([api.signTeamAssetPaths(client, user, [path, path, 'bad']), api.signTeamAssetPaths(client, user, [path])]);
  assert.deepEqual(signs, [[path]]);
  assert.equal(first.get(path), second.get(path));
  assert.ok(api.peekSignedTeamAssetUrl(client, user, path));
  assert.equal(api.peekSignedTeamAssetUrl(mockClient().client, user, path), undefined);
  assert.equal(api.peekSignedTeamAssetUrl(client, other, path), undefined);
  function Probe({ owner }: { owner: string }) {
    return hook.useTeamAssets(client, owner, [undefined, path, null, path]).get(path) ?? 'fallback';
  }
  assert.equal(renderToStaticMarkup(createElement(Probe, { owner: user })), first.get(path));
  assert.equal(renderToStaticMarkup(createElement(Probe, { owner: other })), 'fallback');
  hook.forgetTeamAssets(client, user, [path]);
  assert.equal(api.peekSignedTeamAssetUrl(client, user, path), undefined);
  await api.signTeamAssetPaths(client, user, [path]);
  hooks.user = other;
  await assert.rejects(api.signTeamAssetPaths(client, user, [path]), { code: 'SESSION_CHANGED' });
  await api.signTeamAssetPaths(client, other, [path]);
  assert.equal(api.peekSignedTeamAssetUrl(client, user, path), undefined);
  assert.match(api.peekSignedTeamAssetUrl(client, other, path)!, new RegExp(other));
  hook.clearTeamAssetsCache();
  assert.equal(api.peekSignedTeamAssetUrl(client, other, path), undefined);
});

test('signing renews before CDN expiry and never restores an entry forgotten during a request', async t => {
  const api = await import('../src/lib/team-profile.ts');
  const { client, hooks, signs } = mockClient();
  const path = api.buildTeamAssetPath(teamId, 'banner');
  let now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  hooks.suffix = '?Key-Pair-Id=test&Expires=' + (now / 1000 + 100);
  await api.signTeamAssetPaths(client, user, [path]);
  now += 69_000;
  await api.signTeamAssetPaths(client, user, [path]);
  assert.equal(signs.length, 1);
  now += 2_000;
  hooks.suffix = '';
  await api.signTeamAssetPaths(client, user, [path]);
  assert.equal(signs.length, 2);
  api.forgetTeamAssetUrls(client, user, [path]);
  hooks.beforeSign = () => { queueMicrotask(() => api.forgetTeamAssetUrls(client, user, [path])); };
  assert.equal((await api.signTeamAssetPaths(client, user, [path])).size, 0);
  assert.equal(api.peekSignedTeamAssetUrl(client, user, path), undefined);
});
