import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServer, type ViteDevServer } from 'vite';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const USER_ID = '10000000-0000-4000-8000-000000000001';
const TEAM_ID = '20000000-0000-4000-8000-000000000002';
const EVENT_ID = '30000000-0000-4000-8000-000000000003';
const OP_ID = '40000000-0000-4000-8000-000000000004';

const RESERVED_WORDS = [
  'join', 'portal', 'intake', 'field', 'fixture', 'ux-lab', 'login', 'overview', 'model', 'roadmap',
  'api', 'admin', 'assets', 'maps', 'team-maps', 'map-editor', 'import', 'lab', 'environment',
  'rehearsal-tasks', 'tasks', 'settings', 'auth', 'oauth', 'callback', 'public', 'static', 'health',
  'status', 'robots', 'favicon', 'manifest', 'sw', 'service-worker', 'day', 'event', 'team', 'teams', 'events',
] as const;

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

function mockRpcClient(
  reply: (name: string, args: Record<string, unknown>) => {
    data: unknown;
    error: { code?: string; message?: string } | null;
    status?: number;
  },
) {
  const calls: { name: string; args: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const client = {
    auth: {
      async getSession() {
        return {
          data: { session: { user: { id: USER_ID, is_anonymous: false }, access_token: 'jwt-test' } },
          error: null,
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args: structuredClone(args), headers: {} as Record<string, string> };
      calls.push(call);
      const req = {
        setHeader(k: string, v: string) {
          call.headers[k.toLowerCase()] = v;
          return req;
        },
        abortSignal() {
          return req;
        },
        then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
          try {
            return Promise.resolve(reply(name, call.args)).then(resolve, reject);
          } catch (err) {
            return Promise.reject(err).then(resolve, reject);
          }
        },
      };
      return req;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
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
// 1. Slug validation & ALL 40 reserved words
// ============================================================================

test('1. slug validation matches SQL regex and rejects every reserved word', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');

  for (const valid of ['abc', 'a0b', 'comiket-109', 'c109-2026', 'matsu-team-01', 'x'.repeat(32)]) {
    assert.equal(routes.isValidRouteSlug(valid), true, `expected valid slug: ${valid}`);
    assert.equal(routes.inspectSlugInput(`  ${valid.toUpperCase()}  `).status, 'valid');
    assert.equal(routes.inspectSlugInput(`  ${valid.toUpperCase()}  `).normalized, valid);
  }

  for (const invalid of [
    '', ' ', 'a', 'ab', 'x'.repeat(33), '-abc', 'abc-', '-a-', 'ABC', 'abc_def', 'abc.def', 'abc/def', '松叶组', 'a b c',
  ]) {
    assert.equal(routes.isValidRouteSlug(invalid), false, `expected invalid slug: ${JSON.stringify(invalid)}`);
  }

  assert.equal(routes.inspectSlugInput('   ').status, 'empty');
  assert.equal(routes.inspectSlugInput('ab').status, 'too_short');
  assert.equal(routes.inspectSlugInput('x'.repeat(33)).status, 'too_long');
  assert.equal(routes.inspectSlugInput('-abc').status, 'invalid_format');
  assert.equal(routes.inspectSlugInput('abc_123').status, 'invalid_format');

  // Every single reserved word from Phase 1 SQL must match and be rejected
  const sqlMigration = readSource('supabase/migrations/20261222010000_v060_d3_day_role_passphrases_and_slugs.sql');
  const reservedMatch = sqlMigration.match(/p_slug not in \(([\s\S]*?)\);/);
  assert.ok(reservedMatch, 'expected reserved word list in Phase 1 SQL migration');
  const sqlReservedWords = [...reservedMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual([...RESERVED_WORDS].sort(), [...sqlReservedWords].sort(), 'RESERVED_WORDS must match SQL exactly');
  assert.deepEqual([...routes.RESERVED_ROUTE_SLUGS].sort(), [...sqlReservedWords, 'zh-cn'].sort(), 'Only zh-cn is reserved by the frontend alone');
  for (const word of [...RESERVED_WORDS, 'zh-cn']) {
    assert.equal(routes.isValidRouteSlug(word), false, `reserved word must be rejected: ${word}`);
    assert.equal(routes.inspectSlugInput(word).status, 'reserved', `expected reserved status for: ${word}`);
    assert.equal(routes.inspectSlugInput(word.toUpperCase()).status, 'reserved');
  }

  // Route keys accept valid slugs and UUIDs (case-insensitive for UUIDs)
  assert.equal(routes.isValidRouteKey(TEAM_ID), true);
  assert.equal(routes.isValidRouteKey(TEAM_ID.toUpperCase()), true);
  assert.equal(routes.isValidRouteKey('comiket-109'), true);
  assert.equal(routes.isValidRouteKey('join'), false);
  assert.equal(routes.isValidRouteKey('bad_key'), false);
});

// ============================================================================
// 2. Direct join route parsing/building, encodeURIComponent, & SECURITY REDLINE
// ============================================================================

test('2. direct join routes round-trip Unicode/special passphrases and strictly strip ?role= params', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');

  const japaneseSecret = '東京の夏+2026 & C109=特別#1 100%';
  const teamUrl = routes.buildDirectJoinUrl({
    scope: 'team',
    teamKey: 'matsu-team',
    code: japaneseSecret,
    lang: 'ja',
    siteUrl: 'https://s.bbeday.cc/',
  });
  assert.ok(teamUrl.startsWith('https://s.bbeday.cc/join/team/matsu-team?lang=ja#code='), teamUrl);
  assert.doesNotMatch(teamUrl, /[?&]code=/i, 'reusable passphrase must stay in fragment, never query string');
  assert.ok(teamUrl.includes(encodeURIComponent(japaneseSecret)), 'must encode passphrase with encodeURIComponent');
  assert.ok(teamUrl.includes('lang=ja'));
  assert.doesNotMatch(teamUrl, /[?&]role=/i);

  const parsedTeamUrl = new URL(teamUrl);
  const parsedTeam = routes.parseCleanRoute(parsedTeamUrl.pathname, parsedTeamUrl.search, parsedTeamUrl.hash);
  assert.deepEqual(parsedTeam, {
    kind: 'join',
    scope: 'team',
    teamKey: 'matsu-team',
    eventKey: null,
    dayKey: null,
    code: japaneseSecret,
    lang: 'ja',
  });

  // Event & Day join routes with slugs and UUIDs (emitted with #code=, parsed from both #code= and legacy ?code=)
  const eventPath = routes.buildDirectJoinPath({
    scope: 'event',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    code: 'maple-harbor-4829',
    redirect: 'field',
  });
  assert.equal(eventPath, '/join/event/matsu-team/c109-2026?redirect=field#code=maple-harbor-4829');
  assert.deepEqual(routes.parseCleanRoute('/join/event/matsu-team/c109-2026', '?redirect=field', '#code=maple-harbor-4829'), {
    kind: 'join',
    scope: 'event',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    dayKey: null,
    code: 'maple-harbor-4829',
    redirect: 'field',
  });
  assert.deepEqual(routes.parseCleanRoute('/join/event/matsu-team/c109-2026', '?code=maple-harbor-4829&redirect=field'), {
    kind: 'join',
    scope: 'event',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    dayKey: null,
    code: 'maple-harbor-4829',
    redirect: 'field',
  });

  const dayPath = routes.buildDirectJoinPath({
    scope: 'day',
    teamKey: TEAM_ID,
    eventKey: EVENT_ID,
    dayKey: '2026-12-30',
    code: 'day-slot-secret',
    lang: 'zh-CN',
    redirect: 'field',
  });
  assert.equal(dayPath, `/join/day/${TEAM_ID}/${EVENT_ID}/2026-12-30?lang=zh-CN&redirect=field#code=day-slot-secret`);
  assert.deepEqual(
    routes.parseCleanRoute(`/join/day/${TEAM_ID.toUpperCase()}/${EVENT_ID.toUpperCase()}/1`, '?code=day-slot-secret'),
    {
      kind: 'join',
      scope: 'day',
      teamKey: TEAM_ID,
      eventKey: EVENT_ID,
      dayKey: '1',
      code: 'day-slot-secret',
    },
  );

  // SECURITY REDLINE: ?role=admin / ?role=owner / ?role=lead / ?p_role=admin MUST be completely ignored and stripped
  const maliciousQueries = [
    '?code=guest-pass&role=admin&lang=ja&redirect=field',
    '?code=guest-pass&role=owner&joinRole=admin&join_role=admin&p_role=admin',
    '?code=guest-pass&role=lead&redirect=admin&lang=fr',
  ];
  for (const search of maliciousQueries) {
    const parsed = routes.parseCleanRoute('/join/event/matsu-team/c109-2026', search);
    assert.ok(parsed && parsed.kind === 'join');
    assert.equal('role' in parsed, false, `role leaked from ${search}`);
    assert.equal('joinRole' in parsed, false, `joinRole leaked from ${search}`);
    assert.equal('p_role' in parsed, false, `p_role leaked from ${search}`);
    const serialized = routes.serializeCleanRoute(parsed);
    assert.doesNotMatch(serialized, /role=|joinRole=|join_role=|p_role=/i, `role leaked into serialized route: ${serialized}`);
  }
  const invalidRedirect = routes.parseCleanRoute('/join/event/matsu-team/c109-2026', '?code=abc123&redirect=admin&lang=fr');
  assert.ok(invalidRedirect && invalidRedirect.kind === 'join');
  assert.equal(invalidRedirect.redirect, undefined);
  assert.equal(invalidRedirect.lang, undefined);

  // Invalid day keys and reserved slugs rejected
  for (const badPath of [
    '/join/team/login',
    '/join/team/ab',
    '/join/event/matsu-team',
    '/join/event/matsu-team/field',
    '/join/day/matsu-team/c109-2026/0',
    '/join/day/matsu-team/c109-2026/01',
    '/join/day/matsu-team/c109-2026/2026-02-30',
    '/join/day/matsu-team/c109-2026/abc',
    '/join/admin/matsu-team',
    '/join/team/matsu-team/extra',
  ]) {
    assert.equal(routes.parseCleanRoute(badPath, '?code=abcdef'), null, `expected rejected join path: ${badPath}`);
  }
});

// ============================================================================
// 3. Clean workspace routes & 100% legacy backward compatibility
// ============================================================================

test('3. clean workspace routes parse/build cleanly while preserving 100% legacy hash routes', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');

  assert.deepEqual(routes.parseCleanRoute('/matsu-team', ''), {
    kind: 'workspace',
    scope: 'team',
    teamKey: 'matsu-team',
    eventKey: null,
    openField: false,
  });
  assert.deepEqual(routes.parseCleanRoute('/matsu-team/c109-2026', '?lang=ja&role=owner'), {
    kind: 'workspace',
    scope: 'event',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    openField: false,
    lang: 'ja',
  });
  assert.deepEqual(routes.parseCleanRoute('/matsu-team/c109-2026/field', ''), {
    kind: 'workspace',
    scope: 'event',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    openField: true,
  });
  assert.deepEqual(routes.parseCleanRoute(`/${TEAM_ID}/${EVENT_ID}/field`, ''), {
    kind: 'workspace',
    scope: 'event',
    teamKey: TEAM_ID,
    eventKey: EVENT_ID,
    openField: true,
  });

  assert.equal(routes.buildCleanWorkspacePath({ teamKey: 'matsu-team' }), '/matsu-team');
  assert.equal(routes.buildCleanWorkspacePath({ teamKey: 'matsu-team', eventKey: 'c109-2026' }), '/matsu-team/c109-2026');
  assert.equal(
    routes.buildCleanWorkspacePath({ teamKey: 'matsu-team', eventKey: 'c109-2026', field: true }),
    '/matsu-team/c109-2026/field',
  );

  // Root & reserved paths NEVER get misread as workspace routes
  for (const ignored of ['/', '', '/login', '/portal', '/intake', '/field', '/ux-lab', '/api/health', '/assets/app.js', '/matsu-team/c109-2026/unknown', '/matsu-team/c109-2026/field/extra']) {
    assert.equal(routes.parseCleanRoute(ignored, ''), null, `must not match workspace route: ${ignored}`);
  }

  // Short and legacy hash routes on root stay untouched by captureInitialCleanRoute
  for (const hash of [
    '#p/' + 'A'.repeat(43), '#i/' + 'E'.repeat(43), '#portal=' + 'a'.repeat(64), '#intake=' + 'b'.repeat(64),
    '#ux-lab', '#field', `#team/${TEAM_ID}`, `#event/${TEAM_ID}/${EVENT_ID}`, '#join=' + 'c'.repeat(64),
  ]) {
    const storage = memoryStorage();
    let replacedUrl: string | null = null;
    const captured = routes.captureInitialCleanRoute({
      location: { pathname: '/', search: '', hash },
      history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => { replacedUrl = url; } },
      sessionStorage: storage,
    });
    assert.equal(captured, null, `legacy hash must not be hijacked: ${hash}`);
    assert.equal(replacedUrl, null);
    assert.equal(storage.map.size, 0);
  }
});

// ============================================================================
// 4. OAuth Root-URL Redirect Recovery (sessionStorage + TTL + PKCE safety)
// ============================================================================

test('localized joins scrub sensitive parameters and respect an explicit locale on OAuth return', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');
  const sessionStorage = memoryStorage();
  const replacements: string[] = [];
  const history = { state: null, replaceState(_state: unknown, _title: string, url: string) { replacements.push(url); } };
  const join = routes.captureInitialCleanRoute({
    location: { pathname: '/ZH-CN/join/team/matsu-team', search: '?lang=en&code=abc&role=owner&redirect=field', hash: '' },
    history, sessionStorage,
  });
  assert.equal(join.lang, 'zh-CN');
  assert.equal(join.code, 'abc');
  const restored = routes.captureInitialCleanRoute({
    location: { pathname: '/ja/', search: '', hash: '#type=recovery' },
    history, sessionStorage,
  });
  assert.deepEqual(restored, { ...join, lang: 'ja' });
  assert.deepEqual(replacements, ['/zh/join/team/matsu-team?redirect=field']);
});

test('4. OAuth root-URL redirect recovery saves/restores clean routes, expires TTL, and scrubs join ?code= before PKCE', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');
  const storage = memoryStorage();

  // Root OAuth redirect URL is ALWAYS origin + '/'
  assert.equal(routes.oauthRootRedirectUrl('https://s.bbeday.cc'), 'https://s.bbeday.cc/');
  assert.equal(routes.oauthRootRedirectUrl('https://preview.sokubuy.workers.dev'), 'https://preview.sokubuy.workers.dev/');

  const t0 = 1_800_000_000_000;
  const saved = routes.savePendingCleanRoute(
    storage,
    { pathname: '/join/day/matsu-team/c109-2026/1', search: '?code=東京-day1&lang=ja&redirect=field&role=admin' },
    { now: t0 },
  );
  assert.deepEqual(saved, {
    kind: 'join',
    scope: 'day',
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    dayKey: '1',
    code: '東京-day1',
    lang: 'ja',
    redirect: 'field',
  });
  // Stored payload contains no role field
  const rawStored = storage.getItem(routes.PENDING_CLEAN_ROUTE_STORAGE_KEY);
  assert.ok(rawStored);
  assert.doesNotMatch(rawStored, /"role"/);

  // Peek before expiry preserves item; consume removes it
  assert.deepEqual(routes.peekPendingCleanRoute(storage, { now: t0 + 60_000 }), saved);
  assert.deepEqual(routes.consumePendingCleanRoute(storage, { now: t0 + 60_000 }), saved);
  assert.equal(routes.consumePendingCleanRoute(storage, { now: t0 + 60_000 }), null);

  // Expired entries are discarded and cleared
  routes.savePendingCleanRoute(storage, { pathname: '/matsu-team/c109-2026/field', search: '' }, { now: t0 });
  assert.equal(routes.peekPendingCleanRoute(storage, { now: t0 + routes.PENDING_CLEAN_ROUTE_TTL_MS + 1 }), null);
  assert.equal(storage.getItem(routes.PENDING_CLEAN_ROUTE_STORAGE_KEY), null);

  // Tampered / corrupt storage fails closed and clears itself
  storage.setItem(routes.PENDING_CLEAN_ROUTE_STORAGE_KEY, '{broken json');
  assert.equal(routes.consumePendingCleanRoute(storage, { now: t0 }), null);
  assert.equal(storage.getItem(routes.PENDING_CLEAN_ROUTE_STORAGE_KEY), null);

  // captureInitialCleanRoute scrubs ?code= and ?role= from /join/... so GoTrue PKCE never mistakes passphrase for OAuth code
  const joinStorage = memoryStorage();
  let replaced = '';
  const captured = routes.captureInitialCleanRoute({
    location: {
      pathname: '/join/event/matsu-team/c109-2026',
      search: '?code=secret-phrase&role=admin&lang=ja&redirect=field',
      hash: '',
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => { replaced = url; },
    },
    sessionStorage: joinStorage,
  });
  assert.equal(captured?.kind, 'join');
  assert.equal(captured?.code, 'secret-phrase');
  assert.equal(replaced, '/join/event/matsu-team/c109-2026?lang=ja&redirect=field');
  assert.doesNotMatch(replaced, /code=|role=/i);

  // After Google OAuth returns to '/?code=<pkce>', captureInitialCleanRoute does NOT touch PKCE URL and peeks pending route
  let pkceReplaced = false;
  const restoredAfterOAuth = routes.captureInitialCleanRoute({
    location: { pathname: '/', search: '?code=oauth-pkce-code', hash: '' },
    history: { state: null, replaceState: () => { pkceReplaced = true; } },
    sessionStorage: joinStorage,
  });
  assert.equal(pkceReplaced, false, 'must NOT overwrite OAuth PKCE callback URL');
  assert.deepEqual(restoredAfterOAuth, captured);

  // LoginPage always keeps OAuth redirectTo & emailRedirectTo strictly at root '/'
  const loginSrc = readSource('src/components/LoginPage.tsx');
  assert.doesNotMatch(loginSrc, /redirectTo:\s*window\.location\.href/);
  assert.match(loginSrc, /oauthRootRedirectUrl|new URL\(['"]\/['"],\s*window\.location\.origin\)\.href/);
});

// ============================================================================
// 5. Wave 8 D3 RPC wrappers (slots, scoped join, slugs, resolve target)
// ============================================================================

test('5. Wave 8 RPC wrappers enforce contracts, never pass p_role, pass null for omitted keys, and support slugs', async () => {
  const api = await server.ssrLoadModule('/src/lib/access-passphrases.ts');
  const teamApi = await server.ssrLoadModule('/src/lib/team-profile.ts');
  const wsApi = await server.ssrLoadModule('/src/lib/workspace-selection.ts');

  // listAccessPassphraseSlots (team, event, day)
  const { client: slotClient, calls: slotCalls } = mockRpcClient((name, args) => {
    if (name === 'list_access_passphrase_slots') {
      const isDay = args.p_event_day !== null;
      const scope = args.p_event_id === null ? 'team' : isDay ? 'day' : 'event';
      const roles = isDay ? ['member', 'guest'] : ['member', 'admin', 'guest'];
      return {
        data: {
          scope,
          teamId: TEAM_ID,
          eventId: args.p_event_id,
          eventDay: args.p_event_day,
          teamSlug: 'matsu-team',
          eventSlug: args.p_event_id ? 'c109-2026' : null,
          privacy: args.p_event_id ? 'high' : null,
          slots: roles.map(joinRole => ({
            scope,
            teamId: TEAM_ID,
            eventId: args.p_event_id,
            eventDay: args.p_event_day,
            joinRole,
            enabled: joinRole === 'member',
            revision: joinRole === 'member' ? 2 : 0,
            passphrase: joinRole === 'member' ? `${scope}-secret` : null,
            teamSlug: 'matsu-team',
            eventSlug: args.p_event_id ? 'c109-2026' : null,
          })),
        },
        error: null,
      };
    }
    if (name === 'set_access_passphrase_slot') {
      return {
        data: {
          scope: args.p_event_day ? 'day' : args.p_event_id ? 'event' : 'team',
          teamId: args.p_team_id,
          eventId: args.p_event_id,
          eventDay: args.p_event_day,
          joinRole: args.p_join_role,
          enabled: args.p_enabled,
          revision: Number(args.p_expected_revision) + 1,
          passphrase: args.p_enabled ? (args.p_passphrase ?? 'existing-secret') : null,
          teamSlug: 'matsu-team',
          eventSlug: args.p_event_id ? 'c109-2026' : null,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${name}`);
  });

  const daySlots = await api.listAccessPassphraseSlots(slotClient, USER_ID, {
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventDay: '2026-12-30',
  });
  assert.equal(daySlots.scope, 'day');
  assert.deepEqual(daySlots.slots.map((s: { joinRole: string }) => s.joinRole), ['member', 'guest']);
  assert.equal(daySlots.teamSlug, 'matsu-team');
  assert.equal(daySlots.eventSlug, 'c109-2026');

  // Day scope strictly rejects joinRole === 'admin' before hitting network
  await assert.rejects(
    api.setAccessPassphraseSlot(slotClient, USER_ID, {
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      joinRole: 'admin',
      expectedRevision: 0,
      enabled: true,
      passphrase: 'day-admin-forbidden',
      operationId: OP_ID,
    }),
  );

  const savedDayGuest = await api.setAccessPassphraseSlot(slotClient, USER_ID, {
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventDay: '2026-12-30',
    joinRole: 'guest',
    expectedRevision: 0,
    enabled: true,
    passphrase: '  day-guest-2026  ',
    operationId: OP_ID,
  });
  assert.equal(savedDayGuest.joinRole, 'guest');
  assert.equal(savedDayGuest.revision, 1);
  assert.equal(savedDayGuest.passphrase, 'day-guest-2026');
  assert.equal(slotCalls.at(-1)?.name, 'set_access_passphrase_slot');

  // joinByScopedPassphrase: NEVER passes p_role, converts empty/omitted keys to null, accepts legacy 32-hex day code
  const { client: joinClient, calls: joinCalls } = mockRpcClient((_name, args) => ({
    data: {
      ok: true,
      scope: args.p_scope,
      teamId: TEAM_ID,
      eventId: args.p_scope === 'team' ? null : EVENT_ID,
      eventDay: args.p_scope === 'day' ? '2026-12-30' : null,
      teamSlug: 'matsu-team',
      eventSlug: args.p_scope === 'team' ? null : 'c109-2026',
      teamName: '松叶跑摊组',
      eventName: args.p_scope === 'team' ? null : 'C109',
      joinRole: 'guest',
      membershipKind: args.p_scope === 'team' ? 'member' : 'event_guest',
      duplicate: false,
    },
    error: null,
  }));

  const joined = await api.joinByScopedPassphrase(joinClient, USER_ID, {
    scope: 'day',
    passphrase: '0123456789abcdef0123456789ABCDEF',
    displayName: '  ｱｵｲ  ',
    operationId: OP_ID,
    teamKey: '',
    eventKey: undefined,
    dayKey: '   ',
  });
  assert.equal(joined.ok, true);
  assert.equal(joinCalls.length, 1);
  assert.equal('p_role' in joinCalls[0].args, false, 'join_by_scoped_passphrase must NEVER pass p_role');
  assert.deepEqual(joinCalls[0].args, {
    p_scope: 'day',
    p_passphrase: '0123456789abcdef0123456789ABCDEF',
    p_display_name: 'アオイ',
    p_operation_id: OP_ID,
    p_team_key: null,
    p_event_key: null,
    p_day_key: null,
  });

  // updateTeamSlug, updateEventSlug, resolveCleanRouteTarget
  const { client: slugClient, calls: slugCalls } = mockRpcClient((name, args) => {
    if (name === 'update_team_slug') return { data: { teamId: args.p_team_id, slug: args.p_slug }, error: null };
    if (name === 'update_event_slug') return { data: { teamId: args.p_team_id, eventId: args.p_event_id, slug: args.p_slug }, error: null };
    if (name === 'resolve_clean_route_target') {
      if (args.p_team_key === 'missing-team') return { data: { found: false }, error: null };
      return {
        data: {
          found: true,
          scope: args.p_event_key ? 'event' : 'team',
          teamId: TEAM_ID,
          teamSlug: 'matsu-team',
          teamName: '松叶跑摊组',
          eventId: args.p_event_key ? EVENT_ID : null,
          eventSlug: args.p_event_key ? 'c109-2026' : null,
          eventName: args.p_event_key ? 'C109' : null,
          eventDay: null,
          dayIndex: null,
        },
        error: null,
      };
    }
    throw new Error(`unexpected rpc ${name}`);
  });

  assert.deepEqual(await api.updateTeamSlug(slugClient, USER_ID, TEAM_ID, '  Matsu-Team  '), {
    teamId: TEAM_ID,
    slug: 'matsu-team',
  });
  assert.deepEqual(await api.updateTeamSlug(slugClient, USER_ID, TEAM_ID, '   '), { teamId: TEAM_ID, slug: null });
  await assert.rejects(api.updateTeamSlug(slugClient, USER_ID, TEAM_ID, 'login'), /保留|短路径/);

  assert.deepEqual(await api.updateEventSlug(slugClient, USER_ID, TEAM_ID, EVENT_ID, 'C109-2026'), {
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    slug: 'c109-2026',
  });
  await assert.rejects(api.updateEventSlug(slugClient, USER_ID, TEAM_ID, EVENT_ID, 'field'), /保留|短路径/);

  const resolved = await api.resolveCleanRouteTarget(slugClient, USER_ID, { teamKey: 'matsu-team', eventKey: 'c109-2026' });
  assert.equal(resolved.found, true);
  assert.equal(resolved.teamId, TEAM_ID);
  assert.equal(resolved.eventId, EVENT_ID);
  assert.equal(slugCalls.at(-1)?.args.p_day_key, null);

  assert.deepEqual(await api.resolveCleanRouteTarget(slugClient, USER_ID, { teamKey: 'missing-team' }), { found: false });

  // parseMyAccessSpaces, workspaceFromAccessSpaces & parseTeamProfile carry slugs when present and omit when absent
  const spacesWithSlugs = api.parseMyAccessSpaces({
    teams: [{ id: TEAM_ID, name: '松叶跑摊组', slug: 'matsu-team', role: 'owner', isMine: true, canManage: true, membershipKind: 'member' }],
    events: [{
      id: EVENT_ID, teamId: TEAM_ID, name: 'C109', teamName: '松叶跑摊组', slug: 'c109-2026', teamSlug: 'matsu-team',
      role: 'viewer', teamRole: 'member', status: 'active', startsAt: null, isMine: false, canManage: false,
      isGuest: true, membershipKind: 'event_guest', privacy: 'high', canViewMemberProfiles: false,
    }],
  });
  assert.equal(spacesWithSlugs.teams[0].slug, 'matsu-team');
  assert.equal(spacesWithSlugs.events[0].slug, 'c109-2026');
  assert.equal(spacesWithSlugs.events[0].teamSlug, 'matsu-team');
  const ws = wsApi.workspaceFromAccessSpaces(spacesWithSlugs);
  assert.equal(ws.teams[0].slug, 'matsu-team');
  assert.equal(ws.events[0].slug, 'c109-2026');
  assert.equal(ws.events[0].teamSlug, 'matsu-team');

  const profileWithSlug = teamApi.parseTeamProfile({
    teamId: TEAM_ID, teamName: '松叶跑摊组', slug: 'matsu-team', teamRole: 'owner', canEdit: true,
    shortCode: 'MATSU', summary: '', palette: 'pine', bannerMotif: 'comiket', iconInitial: '松',
    iconPath: null, bannerPath: null, bannerCrop: null, bioMarkdown: '', gallery: [],
    revision: 0, memberCount: 1, totalEventCount: 0, activeEventCount: 0, updatedAt: null,
  });
  assert.equal(profileWithSlug.slug, 'matsu-team');
});

// ============================================================================
// 6. UI SSR: Multi-role passphrases, DirectJoinCard bilingual, Slugs UI, CSS/line guards
// ============================================================================

test('6. UI SSR verifies DirectJoinCard (zh-CN/ja), EventSlugField, TeamBasicTab slug, and CSS/line-count guards', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const inviteMod = await server.ssrLoadModule('/src/components/InvitationJoin.tsx');
  const eventSlugMod = await server.ssrLoadModule('/src/components/EventSlugField.tsx');
  const teamBasicMod = await server.ssrLoadModule('/src/components/teams/TeamBasicTab.tsx');
  const teamFlowMod = await server.ssrLoadModule('/src/lib/team-editor-flow.ts');
  const { client } = mockRpcClient(() => ({ data: null, error: null }));

  const DirectJoinCard = inviteMod.DirectJoinCard;
  assert.equal(typeof DirectJoinCard, 'function', 'InvitationJoin must export DirectJoinCard');

  const route = {
    kind: 'join' as const,
    scope: 'day' as const,
    teamKey: 'matsu-team',
    eventKey: 'c109-2026',
    dayKey: '1',
    code: 'maple-day-2026',
    lang: 'ja' as const,
    redirect: 'field' as const,
  };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const signedOutHtml = renderToStaticMarkup(createElement(DirectJoinCard, {
        client,
        userId: null,
        route,
        onJoined() {},
        onDismiss() {},
      }));
      const signedInHtml = renderToStaticMarkup(createElement(DirectJoinCard, {
        client,
        userId: USER_ID,
        route,
        defaultDisplayName: 'アオイ',
        onJoined() {},
        onDismiss() {},
      }));

      for (const html of [signedOutHtml, signedInHtml]) {
        assert.equal(html.includes('undefined'), false);
        assert.ok(html.includes('matsu-team'));
        assert.ok(html.includes('c109-2026'));
      }
      assert.ok(signedInHtml.includes('アオイ'));
      assert.ok(signedInHtml.includes('maple-day-2026'));
      if (locale === 'ja') {
        assert.match(signedOutHtml, /ログイン|参加/);
        assert.match(signedInHtml, /参加を確定/);
      } else {
        assert.match(signedOutHtml, /登录|加入/);
        assert.match(signedInHtml, /确认加入/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }

  // EventSlugField renders clean URL preview with teamSlug + eventSlug
  const EventSlugField = eventSlugMod.EventSlugField ?? eventSlugMod.default;
  const slugFieldHtml = renderToStaticMarkup(createElement(EventSlugField, {
    client,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    slug: 'c109-2026',
    teamSlug: 'matsu-team',
  }));
  assert.ok(slugFieldHtml.includes('c109-2026'));
  assert.ok(slugFieldHtml.includes('matsu-team/c109-2026'));

  // TeamBasicTab renders Team slug input with clean URL preview
  const TeamBasicTab = teamBasicMod.default;
  const draft = { ...teamFlowMod.emptyTeamEditorDraft('松叶跑摊组', '队长'), slug: 'matsu-team' };
  const teamBasicHtml = renderToStaticMarkup(createElement(TeamBasicTab, {
    mode: 'edit',
    draft,
    onPatch() {},
  }));
  assert.ok(teamBasicHtml.includes('matsu-team'));
  assert.match(teamBasicHtml, /https:\/\/skby\.app\/matsu-team/);

  // AccessSettingsEditor SSR renders segmented role switcher [一般者 | 管理者 | 访客]
  const settingsMod = await server.ssrLoadModule('/src/components/AccessSettingsEditor.tsx');
  const accessLib = await server.ssrLoadModule('/src/lib/access-passphrases.ts');
  const settingsHtml = renderToStaticMarkup(createElement(settingsMod.AccessSettingsEditor, {
    client,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    name: 'C109',
    disabled: false,
    draftCache: accessLib.createAccessSettingsDraftCache(),
    onBusyChange() {},
    onDraftChange() {},
  }));
  assert.ok(settingsHtml.includes('一般者'));
  assert.ok(settingsHtml.includes('管理者'));
  assert.ok(settingsHtml.includes('访客'));

  // PassphraseJoinCard uses joinByScopedPassphrase and supports custom day passphrases
  const joinCardSrc = readSource('src/components/PassphraseJoinCard.tsx');
  assert.match(joinCardSrc, /joinByScopedPassphrase/);

  // AccessSettingsEditor & EventDayAccess use multi-role slot RPCs
  const settingsSrc = readSource('src/components/AccessSettingsEditor.tsx');
  assert.match(settingsSrc, /listAccessPassphraseSlots/);
  assert.match(settingsSrc, /setAccessPassphraseSlot/);
  assert.match(settingsSrc, /buildDirectJoinUrl/);

  const dayAccessSrc = readSource('src/components/EventDayAccess.tsx');
  assert.match(dayAccessSrc, /listAccessPassphraseSlots/);
  assert.match(dayAccessSrc, /setAccessPassphraseSlot/);
  assert.match(dayAccessSrc, /buildDirectJoinUrl/);
  assert.match(dayAccessSrc, /const DAY_ROLES:\s*readonly DayJoinRole\[\]\s*=\s*\['member',\s*'guest'\]/);

  // CSS hygiene: strictly OKLCH / --ui-* tokens, zero hardcoded hex/rgb/hsl color literals
  const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  for (const cssRel of [
    'src/components/access-passphrases.css',
    'src/components/event-day-access.css',
    'src/components/passphrase-join.css',
  ]) {
    assert.doesNotMatch(readSource(cssRel), colorLiteral, `${cssRel} must not contain raw color literals`);
  }

  // Existing line-count guards stay green
  assert.ok(countLines('src/lib/team-profile.ts') <= 400);
  assert.ok(countLines('src/lib/team-editor-flow.ts') <= 400);
  assert.ok(countLines('src/components/teams/TeamBasicTab.tsx') <= 400);
  assert.ok(countLines('src/components/teams/TeamEditorDrawer.tsx') <= 400);
  assert.ok(countLines('src/components/teams/team-create-submit.ts') <= 400);
  assert.ok(countLines('src/i18n/login.ts') <= 450);
  assert.ok(countLines('src/components/LoginPage.tsx') <= 450);

  // main.tsx captures & scrubs clean routes BEFORE starting staff session sync (PKCE safety)
  const mainSrc = readSource('src/main.tsx');
  assert.ok(
    mainSrc.indexOf('captureInitialCleanRoute()') > 0
      && mainSrc.indexOf('captureInitialCleanRoute()') < mainSrc.indexOf('startStaffSessionSync()'),
    'captureInitialCleanRoute() must run before startStaffSessionSync()',
  );
});

test('7. Codex review regressions: scrubbed reload recovery, legacy hash precedence, and 23505+409 duplicate slug classification', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');
  const access = await server.ssrLoadModule('/src/lib/access-passphrases.ts');

  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };

  // 1) Reloading a scrubbed /join/... URL preserves the unexpired code in sessionStorage
  let currentUrl = '/join/team/matsu-team?lang=ja#code=secret-reload-123';
  const makeTarget = (pathname: string, search: string, hash: string) => ({
    location: { pathname, search, hash },
    history: {
      state: null,
      replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
        if (typeof url === 'string') currentUrl = url;
      },
    },
    sessionStorage: storage,
  });

  const first = routes.captureInitialCleanRoute(makeTarget('/join/team/matsu-team', '?lang=ja', '#code=secret-reload-123'));
  assert.equal(first?.kind, 'join');
  assert.equal(first?.code, 'secret-reload-123');
  assert.equal(currentUrl, '/join/team/matsu-team?lang=ja');

  // StrictMode double-init or page reload on scrubbed URL keeps the pending code intact
  const reloaded = routes.captureInitialCleanRoute(makeTarget('/join/team/matsu-team', '?lang=ja', ''));
  assert.equal(reloaded?.kind, 'join');
  assert.equal(reloaded?.code, 'secret-reload-123');

  // Unrelated join target does NOT inherit the code from matsu-team
  const other = routes.captureInitialCleanRoute(makeTarget('/join/team/other-team', '', ''));
  assert.equal(other?.kind, 'join');
  assert.equal(other?.code, '');

  // Restore matsu-team pending route, then verify explicit legacy hashes take precedence over saved route
  routes.savePendingCleanRoute(storage, first!);
  for (const legacyHash of ['#field', `#field/${TEAM_ID}/${EVENT_ID}/map1`, `#team/${TEAM_ID}`, `#event/${TEAM_ID}/${EVENT_ID}`, '#overview']) {
    assert.equal(
      routes.captureInitialCleanRoute(makeTarget('/', '', legacyHash)),
      null,
      `explicit legacy hash ${legacyHash} must take precedence over pending clean route`,
    );
  }
  // Neutral root `/` or OAuth callback `/?code=pkce` DOES restore the pending route
  assert.equal(routes.captureInitialCleanRoute(makeTarget('/', '?code=pkce-oauth', ''))?.teamKey, 'matsu-team');

  // 2) PostgREST returns SQLSTATE 23505 with HTTP 409 — must classify as validation, not generic conflict
  const dupClient = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID, is_anonymous: false }, access_token: 'tok' } }, error: null };
      },
    },
    rpc() {
      const builder = {
        setHeader() { return builder; },
        abortSignal() { return builder; },
        then(resolve: (value: unknown) => void) {
          resolve({ data: null, error: { code: '23505', message: 'duplicate key value' }, status: 409 });
        },
      };
      return builder;
    },
  };
  await assert.rejects(
    () => access.updateTeamSlug(dupClient, USER_ID, TEAM_ID, 'taken-slug'),
    (cause: unknown) => {
      const err = cause as { kind?: unknown; message?: unknown };
      return cause instanceof access.AccessPassphraseError
        && err.kind === 'validation'
        && typeof err.message === 'string'
        && err.message.includes('已被其他团队占用');
    },
  );
  await assert.rejects(
    () => access.updateEventSlug(dupClient, USER_ID, TEAM_ID, EVENT_ID, 'taken-event'),
    (cause: unknown) => {
      const err = cause as { kind?: unknown; message?: unknown };
      return cause instanceof access.AccessPassphraseError
        && err.kind === 'validation'
        && typeof err.message === 'string'
        && err.message.includes('已被本团队其他活动占用');
    },
  );
});
