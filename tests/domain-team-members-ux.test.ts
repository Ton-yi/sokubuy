import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { countTeamRoster, filterTeamRoster, teamRosterGroup, type TeamMember } from '../src/lib/team-members.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const cssBlocks = (css: string, selector: RegExp) => [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(match => selector.test(match[1].trim())).map(match => match[2]);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const roster: TeamMember[] = [
  { userId: id(1), displayName: '山田 太郎', role: 'owner', formerOwner: false },
  { userId: id(2), displayName: 'Ａｒｉｎ', role: 'admin', formerOwner: true },
  { userId: id(3), displayName: '佐藤', role: 'member', formerOwner: false },
  { userId: 'abcdef12-0000-4000-8000-000000000004', displayName: '旧访客', role: 'guest', formerOwner: false },
];

test('team roster summary groups legacy guests with 一般者 and filters by role, name and account ID', () => {
  assert.equal(teamRosterGroup({ role: 'guest' }), 'member');
  assert.deepEqual(countTeamRoster(roster), { all: 4, owner: 1, admin: 1, member: 2 });
  assert.deepEqual(filterTeamRoster(roster, '', 'all'), roster, 'empty filter keeps server order');
  assert.deepEqual(filterTeamRoster(roster, '', 'member').map(member => member.displayName), ['佐藤', '旧访客']);
  assert.deepEqual(filterTeamRoster(roster, '  arin ', 'all').map(member => member.userId), [id(2)], 'full-width names match ASCII search');
  assert.deepEqual(filterTeamRoster(roster, 'ABCDEF12', 'all').map(member => member.displayName), ['旧访客'], 'account ID prefix');
  assert.deepEqual(filterTeamRoster(roster, '山田', 'admin'), [], 'role and text filters combine');
  assert.deepEqual(countTeamRoster([]), { all: 0, owner: 0, admin: 0, member: 0 });
});

test('team route switches keep native switch semantics and escape the global input sizing', () => {
  const source = read('src/components/TeamRoutePermissions.tsx');
  assert.match(source, /type="checkbox"\s+role="switch"\s+className="team-switch-input"\s+aria-label=\{item\.title\}/);
  assert.match(source, /title: '允许一般成员设置路线可见性'/);
  assert.match(source, /title: '允许一般成员删除路线'/);
  assert.match(source, /id: operationId\(\)/, 'retry attempts still mint idempotent operation IDs');
  assert.match(source, /isConflictCode\(cause\.code\) \|\| cause\.code === '42501' \|\| cause\.code === '22023'/);
  assert.doesNotMatch(source, /style=\{\{\s*cursor/, 'no inline cursor styles on the switch row');

  const css = read('src/components/team-members.css');
  const [input] = cssBlocks(css, /^\.team-switch-input$/);
  assert.ok(input, 'team-members.css must style .team-switch-input');
  for (const rule of [/position:\s*absolute/, /width:\s*100%/, /height:\s*100%/, /opacity:\s*0/, /margin:\s*0/]) assert.match(input, rule);
  assert.ok(cssBlocks(css, /\.team-switch-input:focus-visible ~ \.team-switch-track/).some(body => /outline:\s*2px solid var\(--ui-accent\)/.test(body)),
    'keyboard focus draws a visible ring on the track');
  assert.ok(cssBlocks(css, /\.team-switch-input:checked ~ \.team-switch-track$/).some(body => /var\(--ui-accent\)/.test(body)));
  assert.ok(cssBlocks(css, /\.team-switch-row:has\(\.team-switch-input:disabled\)/).length > 0, 'disabled/saving state is styled');
  assert.doesNotMatch(stripComments(css), /#[0-9a-f]{3,8}\b/i, 'team page colours resolve through --ui-* tokens');
});

test('team member editor keeps pending-retry, conflict and inline single-row accessibility contracts', () => {
  const source = read('src/components/TeamMembers.tsx');
  assert.match(source, /`stallrun-team-member-attempt\.v1:\$\{projectRef\}:\$\{userId\}:\$\{teamId\}`/);
  assert.match(source, /window\.sessionStorage\.setItem\(key, JSON\.stringify\(attempt\)\)/);
  assert.match(source, /void execute\(\{ \.\.\.change, id: operationId\(\), revision: roster\.revision \}\)/);
  assert.match(source, /\(!retry && isConflictCode\(cause\.code\)\)/);
  assert.match(source, /aria-label=\{`查看 \$\{member\.displayName\} 的成员名片`\}/);
  assert.doesNotMatch(source, /<option value="admin">/, 'role editing does not use a select dropdown');
  assert.doesNotMatch(source, /className="team-member-panel"/, 'role editing stays inline on one row without an expanding panel');
  assert.match(source, /className="team-role-inline" role="radiogroup" aria-label=\{`\$\{member\.displayName\} 的团队角色`\}/);
  assert.match(source, /<input type="radio" name=\{`\$\{uid\}-role-\$\{member\.userId\}`\}/);
  assert.match(source, /syncEventLead: true/);
  assert.match(source, /className="team-member-remove"[^>]*aria-label=\{`将 \$\{member\.displayName\} 移出团队`\}/);
  assert.match(source, /className="team-member-confirm" role="group" aria-label=\{`确认将 \$\{member\.displayName\} 移出团队`\}/);
  assert.match(source, /className="team-transfer-toggle"[^>]*aria-expanded=\{Boolean\(transfer\)\}/);
});

test('team members page renders accessible cards and page shortcuts that point at real sections', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: TeamMembers } = await server.ssrLoadModule('/src/components/TeamMembers.tsx') as typeof import('../src/components/TeamMembers.tsx');
    const { default: TeamRoutePermissions } = await server.ssrLoadModule('/src/components/TeamRoutePermissions.tsx') as typeof import('../src/components/TeamRoutePermissions.tsx');
    const { default: TeamMembersPageHeader } = await server.ssrLoadModule('/src/components/TeamMembersPageHeader.tsx') as typeof import('../src/components/TeamMembersPageHeader.tsx');
    const props = { client: {} as SupabaseClient, userId: id(1), teamId: id(9), onAccessChange() {} };

    const members = renderToStaticMarkup(createElement(TeamMembers, { ...props, projectRef: 'test' }));
    assert.match(members, /<section id="team-roster" class="team-card team-members" aria-label="团队成员">/);
    assert.match(members, /正在读取团队成员…/);

    const routes = renderToStaticMarkup(createElement(TeamRoutePermissions, props));
    assert.match(routes, /id="team-route-permissions"[^>]*aria-label="团队路线权限"/);
    assert.match(routes, /正在读取团队路线权限…/);

    const manager = renderToStaticMarkup(createElement(TeamMembersPageHeader, { teamLabel: '团队', teamName: '測試', canManage: true }));
    assert.match(manager, /測試 · 正式成员与合言葉/);
    assert.deepEqual([...manager.matchAll(/class="team-page-guide-link"[^>]*>.*?<\/svg>([^<]+)</g)].map(match => match[1]), ['成员名册', '路线权限', '常用客户名', '团队合言葉']);
    const reader = renderToStaticMarkup(createElement(TeamMembersPageHeader, { teamLabel: '团队', teamName: '測試', canManage: false }));
    assert.doesNotMatch(reader, /team-page-guide/, 'a single roster card needs no shortcuts');

    const header = read('src/components/TeamMembersPageHeader.tsx');
    for (const [section, file] of [['team-roster', 'TeamMembers.tsx'], ['team-route-permissions', 'TeamRoutePermissions.tsx'], ['team-customer-presets', 'TeamCustomerPresetsManager.tsx'], ['team-access-passphrases', 'AccessPassphrases.tsx']]) {
      assert.match(header, new RegExp(`id: '${section}'`));
      assert.match(read(`src/components/${file}`), new RegExp(`id="${section}"`), `${file} owns #${section}`);
    }
    assert.match(read('src/components/EnvironmentPage.tsx'), /<TeamMembersPageHeader teamLabel=\{workspaceTeamLabel\(selectedTeam\)\}/);
  } finally {
    await server.close();
  }
});

test('team map library shows venue addresses, template counts, card metadata and guided empty states', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: MapManagement } = await server.ssrLoadModule('/src/components/MapManagement.tsx') as typeof import('../src/components/MapManagement.tsx');
    const venue = { id: id(20), name: '東京ビッグサイト', address: '東京都江東区有明3-11-1', description: null, created_at: '2026-11-10T01:00:00.000Z' };
    const hall = { id: id(21), venue_id: venue.id, name: '東１２３' };
    const template = {
      id: id(22), revision: 4, scope: 'team:templates', hallId: hall.id,
      file: { format: 'stallrun.map-template.v1', name: '東１２３ 基本', numbering: { format: 'hyphenated', numberWidth: 2 },
        cells: [{ id: 'a', prefix: 'A', number: 1, split: 'double', geometry: { x: 0, y: 0, width: 0.1, height: 0.1 } }] },
    } as never;
    const base = { teamName: '测试团', canEdit: true, onEditTemplate() {}, onDeleteTemplate: async () => {},
      onCreateVenue: async () => venue, onCreateHall: async () => hall, onCreateTemplate() {} };

    const library = renderToStaticMarkup(createElement(MapManagement, { ...base, venues: [venue], halls: [hall], templates: [template] }));
    assert.match(library, /class="map-management-row-address" title="東京都江東区有明3-11-1"/);
    assert.match(library, /class="map-management-count">1 个展厅</);
    assert.match(library, /class="map-management-count">1 份模板</);
    assert.match(library, /class="map-management-heading-address">.*東京都江東区有明3-11-1/);
    assert.match(library, /class="map-management-meta-chip">.*2 个摊位</, 'double booths count twice');
    assert.match(library, /class="map-management-meta-chip is-revision">团队模板库（修订 4）</);
    assert.match(library, /class="map-management-link is-edit"/);
    assert.match(library, /class="map-management-link map-management-danger is-delete"[^>]*aria-label="从团队删除地图模板 東１２３ 基本"/);

    const empty = renderToStaticMarkup(createElement(MapManagement, { ...base, venues: [], halls: [], templates: [] }));
    assert.match(empty, /团队目录还没有会场/);
    assert.match(empty, /map-management-empty-actions"><button class="map-management-button is-primary"[^>]*>.*新增会场<\/button>/);

    const noHalls = renderToStaticMarkup(createElement(MapManagement, { ...base, venues: [venue], halls: [], templates: [] }));
    assert.match(noHalls, /这个会场还没有展厅/);
    assert.match(noHalls, />新增展厅<\/button>/);

    const reader = renderToStaticMarkup(createElement(MapManagement, { ...base, canEdit: false, onCreateVenue: undefined,
      onCreateHall: undefined, venues: [venue], halls: [hall], templates: [] }));
    assert.doesNotMatch(reader, /map-management-empty-actions"><button/, 'readers get no creation shortcuts');
  } finally {
    await server.close();
  }
});
