import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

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

test('E2: migration exists, never alters/updates auth.users, and does not touch C109 field hot tables', () => {
  const rel = 'supabase/migrations/20261225120000_v080_platform_admin_users.sql';
  assert.ok(fileExists(rel), 'Wave E2 migration must exist');
  const sql = readSource(rel);
  assert.doesNotMatch(sql, /\balter\s+table\s+auth\.users\b/i, 'Migration must NEVER alter auth.users');
  assert.doesNotMatch(sql, /\bupdate\s+auth\.users\b/i, 'Migration must NEVER update auth.users');
  assert.doesNotMatch(sql, /\b(booth_tasks|purchase_records|event_booths|field_snapshot|get_event_field_map)\b/i, 'C109 field hot paths must remain untouched');
  assert.match(sql, /create table private\.platform_user_governance/i);
  assert.match(sql, /public\.platform_admin_list_users/i);
  assert.match(sql, /public\.platform_admin_get_user_detail/i);
  assert.match(sql, /public\.platform_admin_update_user_governance/i);
});

test('E2: platform-admin-users client decoders handle user list, detail, governance save, and suspended access space cleanly', async () => {
  assert.ok(fileExists('src/lib/platform-admin-users.ts'), 'platform-admin-users.ts must exist');
  assert.ok(countLines('src/lib/platform-admin-users.ts') <= 400);

  const mod = await server.ssrLoadModule('/src/lib/platform-admin-users.ts');
  const accessMod = await server.ssrLoadModule('/src/lib/access-passphrases.ts');

  const page = mod.decodePlatformUserPage({
    total: 1,
    limit: 20,
    offset: 0,
    stats: { totalUsers: 10, activeLast7Days: 6, suspendedUsers: 1, superAdminUsers: 1 },
    items: [{
      userId: '10000000-0000-4000-8000-000000000001',
      displayName: 'Alice',
      email: 'alice@example.com',
      avatarPath: null,
      fallbackAvatarUrl: null,
      authProvider: 'google',
      createdAt: '2026-12-01T00:00:00Z',
      lastSignInAt: '2026-12-24T10:00:00Z',
      isSuperAdmin: false,
      isSuspended: true,
      suspendReason: 'Spam',
      adminNotePreview: 'Internal note',
      version: 2,
      ownedTeamCount: 1,
      joinedTeamCount: 2,
      eventCount: 3,
    }],
  });
  assert.equal(page.total, 1);
  assert.equal(page.stats.suspendedUsers, 1);
  assert.equal(page.items[0]?.displayName, 'Alice');
  assert.equal(page.items[0]?.isSuspended, true);

  const detail = mod.decodePlatformUserDetail({
    ...page.items[0],
    bannedUntil: null,
    adminNote: 'Full internal note',
    updatedAt: '2026-12-24T11:00:00Z',
    updatedBy: '10000000-0000-4000-8000-000000000099',
    teams: [{
      teamId: '20000000-0000-4000-8000-000000000001',
      teamName: 'C109 Squad',
      role: 'owner',
      membershipKind: 'member',
      joinedAt: '2026-12-02T00:00:00Z',
    }],
    recentEvents: [{
      eventId: '30000000-0000-4000-8000-000000000001',
      teamId: '20000000-0000-4000-8000-000000000001',
      teamName: 'C109 Squad',
      eventName: 'Comiket 109',
      status: 'active',
      role: 'lead',
      startsAt: '2026-12-29T01:00:00Z',
    }],
  });
  assert.equal(detail.teams.length, 1);
  assert.equal(detail.recentEvents[0]?.eventName, 'Comiket 109');

  const suspendedSpace = accessMod.parseMyAccessSpaces({
    teams: [],
    events: [],
    platformSuspended: true,
    suspendReason: 'Policy violation',
  });
  assert.equal(suspendedSpace.platformSuspended, true);
  assert.equal(suspendedSpace.suspendReason, 'Policy violation');
  assert.deepEqual(suspendedSpace.teams, []);
});

test('E2: PlatformUsersTab, PlatformSuspendedGate, and PlatformSuperAdminPanel render cleanly in zh-CN, ja, en with OKLCH-only styles', async () => {
  assert.ok(fileExists('src/components/platform-admin/PlatformUsersTab.tsx'), 'PlatformUsersTab.tsx must exist');
  assert.ok(fileExists('src/components/platform-admin/PlatformUserDetailDrawer.tsx'), 'PlatformUserDetailDrawer.tsx must exist');
  assert.ok(fileExists('src/components/platform-admin/PlatformSuspendedGate.tsx'), 'PlatformSuspendedGate.tsx must exist');
  assert.ok(fileExists('src/components/platform-admin/platform-users.css'), 'platform-users.css must exist');

  for (const rel of [
    'src/components/platform-admin/PlatformUsersTab.tsx',
    'src/components/platform-admin/PlatformUserDetailDrawer.tsx',
    'src/components/platform-admin/PlatformSuspendedGate.tsx',
    'src/components/platform-admin/platform-users.css',
  ]) {
    assert.ok(countLines(rel) <= 400, `${rel} must stay <= 400 lines (got ${countLines(rel)})`);
  }

  const usersCss = stripCssComments(readSource('src/components/platform-admin/platform-users.css'));
  assert.doesNotMatch(usersCss, COLOR_LITERAL_RE, 'platform-users.css must use OKLCH / --ui-* tokens only');

  const panelSrc = readSource('src/components/PlatformSuperAdminPanel.tsx');
  assert.match(panelSrc, /PlatformUsersTab/, 'PlatformSuperAdminPanel must integrate PlatformUsersTab');
  assert.match(panelSrc, /value="users"/, 'PlatformSuperAdminPanel must add 3rd Tab for users');

  const envSrc = readSource('src/components/EnvironmentPage.tsx');
  assert.match(envSrc, /PlatformSuspendedGate/, 'EnvironmentPage must render friendly suspended gate when account is suspended');

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { PlatformSuspendedGate } = await server.ssrLoadModule('/src/components/platform-admin/PlatformSuspendedGate.tsx');
  const { default: PlatformUsersTab } = await server.ssrLoadModule('/src/components/platform-admin/PlatformUsersTab.tsx');
  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const gateHtml = renderToStaticMarkup(createElement(PlatformSuspendedGate, {
        reason: 'Manual safety hold',
        onSignOut() {},
        onRefresh() {},
      }));
      assert.ok(gateHtml.includes('Manual safety hold'), `PlatformSuspendedGate (${locale}) must display reason`);
      assert.equal(gateHtml.includes('undefined'), false);

      const tabHtml = renderToStaticMarkup(createElement(PlatformUsersTab, {
        client: {} as never,
        userId: '10000000-0000-4000-8000-000000000099',
        activated: false,
      }));
      assert.match(tabHtml, /type="search"/);
      assert.equal(tabHtml.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
