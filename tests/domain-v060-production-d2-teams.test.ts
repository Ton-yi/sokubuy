import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { createAccessSettingsDraftCache } from '../src/lib/access-passphrases.ts';
import type { TeamProfile } from '../src/lib/team-profile.ts';
import type { TeamRow } from '../src/lib/workspace-selection.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TEAM_OWNER = '22222222-2222-4222-8222-222222222221';
const TEAM_ADMIN = '22222222-2222-4222-8222-222222222222';
const TEAM_MEMBER = '22222222-2222-4222-8222-222222222223';
const TEAM_GUEST = '22222222-2222-4222-8222-222222222224';
const IMG_1 = `${TEAM_OWNER}/gallery/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1.webp`;
const IMG_2 = `${TEAM_OWNER}/gallery/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2.webp`;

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

function makeTeams(): TeamRow[] {
  return [
    {
      id: TEAM_OWNER,
      name: '松叶跑摊组',
      role: 'owner',
      membershipKind: 'member',
      shortCode: 'MATSU',
      summary: '东京综合同人展主攻东馆与企业摊',
      palette: 'pine',
      bannerMotif: 'comiket',
      iconInitial: '松',
      memberCount: 12,
      totalEventCount: 8,
      activeEventCount: 2,
      galleryCount: 2,
      profileRevision: 3,
    },
    {
      id: TEAM_ADMIN,
      name: '秋叶原支援班',
      role: 'admin',
      membershipKind: 'member',
      shortCode: 'AKB',
      summary: '音系即卖会专项支援',
      palette: 'sky',
      bannerMotif: 'music',
      iconInitial: '秋',
      memberCount: 6,
      totalEventCount: 4,
      activeEventCount: 1,
      galleryCount: 0,
      profileRevision: 1,
    },
    {
      id: TEAM_MEMBER,
      name: '海滨协力队',
      role: 'member',
      membershipKind: 'member',
      shortCode: 'BAY',
      summary: '临时协力跑摊小组',
      palette: 'terracotta',
      bannerMotif: 'comitia',
      iconInitial: '海',
      memberCount: 5,
      totalEventCount: 3,
      activeEventCount: 0,
      galleryCount: 1,
      profileRevision: 1,
    },
    {
      id: TEAM_GUEST,
      name: '外援临时访客团队',
      role: 'member',
      membershipKind: 'event_guest',
    },
  ];
}

function makeProfile(overrides: Partial<TeamProfile> = {}): TeamProfile {
  return {
    teamId: TEAM_OWNER,
    teamName: '松叶跑摊组',
    teamRole: 'owner',
    canEdit: true,
    shortCode: 'MATSU',
    summary: '东京综合同人展主攻东馆与企业摊',
    palette: 'pine',
    bannerMotif: 'comiket',
    iconInitial: '松',
    iconPath: null,
    bannerPath: null,
    bannerCrop: null,
    bioMarkdown: '## 跑摊说明\n- 集合时间：07:30 国际展示场站',
    gallery: [
      { path: IMG_1, caption: '东馆集合点' },
      { path: IMG_2, caption: '企业摊动线图' },
    ],
    revision: 3,
    memberCount: 12,
    totalEventCount: 8,
    activeEventCount: 2,
    updatedAt: '2026-12-16T08:00:00Z',
    ...overrides,
  };
}

// ============================================================================
// 1. TeamCreateAttempt idempotency + profile follow-up save retry flow
// ============================================================================

test('1. executeTeamCreateWithProfile preserves TeamCreateAttempt idempotency and retries profile save without re-creating the team', async () => {
  const flow = await server.ssrLoadModule('/src/lib/team-editor-flow.ts');
  const attemptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const createdTeamId = TEAM_OWNER;

  let createCalls = 0;
  let profileCalls = 0;
  let failProfileOnce = true;

  const baseInput = {
    attemptId,
    teamName: '新建测试组',
    displayName: '松叶队长',
    shortCode: 'NEW1',
    summary: '新团队简介',
    palette: 'indigo' as const,
    bannerMotif: 'grid' as const,
    iconInitial: '新',
    bioMarkdown: '详细说明',
    iconFile: null,
    bannerFile: null,
    bannerCrop: null,
    gallery: [],
  };

  assert.equal(flow.hasCustomTeamProfileDraft(baseInput), true);
  assert.equal(
    flow.hasCustomTeamProfileDraft({
      shortCode: '',
      summary: '',
      palette: 'pine',
      bannerMotif: 'comiket',
      iconInitial: '',
      bioMarkdown: '',
      iconFile: null,
      bannerFile: null,
      bannerCrop: null,
      gallery: [],
    }),
    false,
  );

  // First call: team creation succeeds, follow-up profile save fails transiently
  const first = await flow.executeTeamCreateWithProfile({
    input: baseInput,
    createTeam: async (opId: string) => {
      createCalls += 1;
      assert.equal(opId, attemptId);
      return { teamId: createdTeamId, duplicate: false };
    },
    saveProfile: async (teamId: string, expectedRevision: number) => {
      profileCalls += 1;
      assert.equal(teamId, createdTeamId);
      assert.equal(expectedRevision, 0);
      if (failProfileOnce) {
        failProfileOnce = false;
        throw new Error('网络中断，档案尚未保存');
      }
      return { profile: makeProfile({ teamId, revision: 1 }), discardedPaths: [] };
    },
  });

  assert.equal(first.ok, false);
  assert.equal(first.phase, 'profile_save');
  assert.equal(first.teamId, createdTeamId);
  assert.equal(createCalls, 1);
  assert.equal(profileCalls, 1);

  // Retry with existingTeamId: MUST NOT invoke createTeam again, ONLY retries saveProfile
  const second = await flow.executeTeamCreateWithProfile({
    input: baseInput,
    existingTeamId: first.teamId,
    createTeam: async () => {
      createCalls += 1;
      assert.fail('createTeam must not be called again when retrying profile follow-up save');
    },
    saveProfile: async (teamId: string, expectedRevision: number) => {
      profileCalls += 1;
      assert.equal(teamId, createdTeamId);
      assert.equal(expectedRevision, 0);
      return { profile: makeProfile({ teamId, revision: 1 }), discardedPaths: [] };
    },
  });

  assert.equal(second.ok, true);
  assert.equal(second.teamId, createdTeamId);
  assert.equal(second.profileSaved, true);
  assert.equal(createCalls, 1);
  assert.equal(profileCalls, 2);

  // Default-only create skips saveProfile completely
  let defaultSaveCalled = false;
  const plain = await flow.executeTeamCreateWithProfile({
    input: {
      attemptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      teamName: '默认纯团队',
      displayName: '队长',
      shortCode: '',
      summary: '',
      palette: 'pine',
      bannerMotif: 'comiket',
      iconInitial: '',
      bioMarkdown: '',
      iconFile: null,
      bannerFile: null,
      bannerCrop: null,
      gallery: [],
    },
    createTeam: async () => ({ teamId: TEAM_ADMIN, duplicate: false }),
    saveProfile: async () => {
      defaultSaveCalled = true;
      return { profile: makeProfile({ teamId: TEAM_ADMIN, revision: 1 }), discardedPaths: [] };
    },
  });
  assert.equal(plain.ok, true);
  assert.equal(plain.profileSaved, false);
  assert.equal(defaultSaveCalled, false);
});

// ============================================================================
// 2. 5-Tab structure, AccessSettingsDraftCache guard, and role permissions
// ============================================================================

test('2. 5-Tab drawer structure, shared AccessSettingsDraftCache guard, and role/event_guest permissions are enforced', async () => {
  const flow = await server.ssrLoadModule('/src/lib/team-editor-flow.ts');

  const editTabs = flow.getTeamEditorTabs('edit');
  assert.deepEqual(
    editTabs.map((tab: { id: string }) => tab.id),
    ['basic', 'bio', 'gallery', 'banner', 'passphrase'],
  );

  const createTabs = flow.getTeamEditorTabs('create');
  assert.deepEqual(
    createTabs.map((tab: { id: string }) => tab.id),
    ['basic', 'bio', 'gallery', 'banner'],
  );

  assert.equal(flow.shouldBlockEditorClose({ profileDirty: false, passphraseDirty: false }), false);
  assert.equal(flow.shouldBlockEditorClose({ profileDirty: true, passphraseDirty: false }), true);
  assert.equal(flow.shouldBlockEditorClose({ profileDirty: false, passphraseDirty: true }), true);

  // Shared AccessSettingsDraftCache retains unsaved passphrase draft across tab switches & guards revision
  const cache = createAccessSettingsDraftCache();
  cache.write(USER_ID, {
    settings: { teamId: TEAM_OWNER, eventId: null, enabled: true, revision: 4, joinRole: 'member', passphrase: null },
    enabled: true,
    joinRole: 'admin',
    passphrase: 'sokubuy-team-secret',
  });
  assert.equal(cache.hasDrafts(USER_ID), true);
  const retained = cache.read(USER_ID, TEAM_OWNER, null);
  assert.equal(retained?.settings.revision, 4);
  assert.equal(retained?.joinRole, 'admin');
  assert.equal(retained?.passphrase, 'sokubuy-team-secret');

  // Permission matrix: owner/admin editable, member read-only, event_guest isolated
  assert.deepEqual(flow.resolveTeamUiPermissions({ role: 'owner', membershipKind: 'member' }), {
    isFormalMember: true,
    canViewProfile: true,
    canEditProfile: true,
    canEditPassphrase: true,
  });
  assert.deepEqual(flow.resolveTeamUiPermissions({ role: 'admin', membershipKind: 'member' }), {
    isFormalMember: true,
    canViewProfile: true,
    canEditProfile: true,
    canEditPassphrase: true,
  });
  assert.deepEqual(flow.resolveTeamUiPermissions({ role: 'member', membershipKind: 'member' }), {
    isFormalMember: true,
    canViewProfile: true,
    canEditProfile: false,
    canEditPassphrase: false,
  });
  assert.deepEqual(flow.resolveTeamUiPermissions({ role: 'member', membershipKind: 'event_guest' }), {
    isFormalMember: false,
    canViewProfile: false,
    canEditProfile: false,
    canEditPassphrase: false,
  });
});

// ============================================================================
// 3. MyTeamsDirectory SSR: role chips with counts, 16:9 cards, edit button guard, guest exclusion
// ============================================================================

test('3. MyTeamsDirectory renders formal team cards with role counts, hides edit for members, and excludes event_guest', async () => {
  const mod = await server.ssrLoadModule('/src/components/teams/MyTeamsDirectory.tsx');
  const MyTeamsDirectory = mod.default ?? mod.MyTeamsDirectory;
  const teams = makeTeams();

  const html = renderToStaticMarkup(
    createElement(MyTeamsDirectory, {
      teams,
      onOpenTeam() {},
      onEditTeam() {},
      onCreateTeam() {},
    }),
  );

  // Formal teams rendered with branding & stats; event_guest strictly excluded
  assert.match(html, /松叶跑摊组/);
  assert.match(html, /MATSU/);
  assert.match(html, /东京综合同人展主攻东馆与企业摊/);
  assert.match(html, /秋叶原支援班/);
  assert.match(html, /海滨协力队/);
  assert.doesNotMatch(html, /外援临时访客团队/);
  // Edit action appears for owner + admin (2 teams) but NOT for regular member
  const editButtons = html.match(/data-team-edit="[^"]+"/g) ?? [];
  assert.equal(editButtons.length, 2, `Expected 2 edit buttons (owner + admin), got: ${editButtons.join(', ')}`);
  assert.ok(editButtons.some(m => m.includes(TEAM_OWNER)));
  assert.ok(editButtons.some(m => m.includes(TEAM_ADMIN)));
  assert.ok(!editButtons.some(m => m.includes(TEAM_MEMBER)));
  assertNoNestedInteractiveButtons(html, 'MyTeamsDirectory');
});

// ============================================================================
// 4. TeamProfileShowcase SSR: owner editable, member read-only, event_guest degraded isolation
// ============================================================================

test('4. TeamProfileShowcase enforces owner editable, member read-only, and event_guest isolated degradation', async () => {
  const mod = await server.ssrLoadModule('/src/components/teams/TeamProfileShowcase.tsx');
  const TeamProfileShowcase = mod.default ?? mod.TeamProfileShowcase;
  const [ownerTeam, , memberTeam, guestTeam] = makeTeams();

  const ownerHtml = renderToStaticMarkup(
    createElement(TeamProfileShowcase, {
      team: ownerTeam,
      profile: makeProfile(),
      assetUrls: new Map([
        [IMG_1, 'https://cdn.example.test/1.webp'],
        [IMG_2, 'https://cdn.example.test/2.webp'],
      ]),
      onEdit() {},
      onOpenMaps() {},
    }),
  );
  assert.match(ownerHtml, /松叶跑摊组/);
  assert.match(ownerHtml, /MATSU/);
  assert.match(ownerHtml, /跑摊说明/);
  assert.match(ownerHtml, /data-team-profile-edit/);
  assert.match(ownerHtml, /data-team-gallery-wall/);
  assertNoNestedInteractiveButtons(ownerHtml, 'TeamProfileShowcase(owner)');

  // Formal regular member: sees profile & gallery, NO edit button
  const memberHtml = renderToStaticMarkup(
    createElement(TeamProfileShowcase, {
      team: memberTeam,
      profile: makeProfile({ teamId: TEAM_MEMBER, teamName: '海滨协力队', teamRole: 'member', canEdit: false }),
      assetUrls: new Map(),
      onEdit() {},
      onOpenMaps() {},
    }),
  );
  assert.match(memberHtml, /海滨协力队/);
  assert.match(memberHtml, /data-team-gallery-wall/);
  assert.doesNotMatch(memberHtml, /data-team-profile-edit/);
  assertNoNestedInteractiveButtons(memberHtml, 'TeamProfileShowcase(member)');

  // event_guest: isolated degraded header ONLY — no bio, no gallery wall, no edit trigger
  const guestHtml = renderToStaticMarkup(
    createElement(TeamProfileShowcase, {
      team: guestTeam,
      profile: makeProfile({ teamId: TEAM_GUEST, teamName: '外援临时访客团队', teamRole: 'member', canEdit: false }),
      assetUrls: new Map(),
      onEdit() {},
      onOpenMaps() {},
    }),
  );
  assert.match(guestHtml, /外援临时访客团队/);
  assert.match(guestHtml, /data-team-guest-isolated="true"/);
  assert.doesNotMatch(guestHtml, /data-team-profile-edit/);
  assert.doesNotMatch(guestHtml, /data-team-gallery-wall/);
  assert.doesNotMatch(guestHtml, /跑摊说明/);
  assertNoNestedInteractiveButtons(guestHtml, 'TeamProfileShowcase(event_guest)');
});

// ============================================================================
// 5. TeamGalleryEditor & TeamEditorDrawer SSR + file size, lazy-load, OKLCH & zero-overlap guards
// ============================================================================

test('5. TeamGalleryEditor renders centered 0-9 grid and Stage 6 modules meet <= 400 lines, React.lazy, and OKLCH rules', async () => {
  const galleryMod = await server.ssrLoadModule('/src/components/teams/TeamGalleryEditor.tsx');
  const TeamGalleryEditor = galleryMod.TeamGalleryEditor ?? galleryMod.default;
  const galleryHtml = renderToStaticMarkup(
    createElement(TeamGalleryEditor, {
      items: [
        { id: 'r1', kind: 'remote', path: IMG_1, caption: '东馆集合点' },
        { id: 'r2', kind: 'remote', path: IMG_2, caption: '企业摊动线图' },
      ],
      assetUrls: new Map([
        [IMG_1, 'https://cdn.example.test/1.webp'],
        [IMG_2, 'https://cdn.example.test/2.webp'],
      ]),
      onChange() {},
    }),
  );
  assert.match(galleryHtml, /2\s*\/\s*9/);
  assert.match(galleryHtml, /东馆集合点/);
  assertNoNestedInteractiveButtons(galleryHtml, 'TeamGalleryEditor');

  // Required Stage 6 production modules exist and every file under src/components/teams/ is <= 400 lines
  const required = [
    'src/lib/team-editor-flow.ts',
    'src/components/teams/MyTeamsDirectory.tsx',
    'src/components/teams/TeamProfileShowcase.tsx',
    'src/components/teams/TeamGalleryEditor.tsx',
    'src/components/teams/TeamEditorDrawer.tsx',
  ];
  for (const rel of required) {
    assert.ok(existsSync(new URL(rel, root)), `Expected ${rel} to exist`);
  }

  const teamsDir = new URL('src/components/teams/', root);
  for (const entry of readdirSync(teamsDir)) {
    const rel = `src/components/teams/${entry}`;
    const lines = countLines(rel);
    assert.ok(lines <= 400, `${rel} has ${lines} lines (limit <= 400)`);
    if (entry.endsWith('.css')) {
      const css = readSource(rel);
      assert.doesNotMatch(
        css,
        /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
        `${rel} must strictly use OKLCH / --ui-* semantic tokens`,
      );
    }
  }
  assert.ok(countLines('src/lib/team-editor-flow.ts') <= 400, 'src/lib/team-editor-flow.ts exceeds 400 lines');

  // Lazy-loading & integration wiring guards
  const drawerSrc = readSource('src/components/teams/TeamEditorDrawer.tsx');
  assert.match(drawerSrc, /export default\b/, 'TeamEditorDrawer must have a default export for React.lazy');
  assert.match(drawerSrc, /DialogTabsBar/, 'TeamEditorDrawer must use zero-scrollbar DialogTabsBar');
  assert.match(drawerSrc, /AccessSettingsEditor/, 'TeamEditorDrawer edit mode must embed AccessSettingsEditor');
  assert.match(drawerSrc, /DualAspectBannerCropDialog/, 'TeamEditorDrawer must reuse DualAspectBannerCropDialog');

  const envSrc = readSource('src/components/EnvironmentPage.tsx');
  const dirSrc = readSource('src/components/WorkspaceDirectory.tsx');
  const combinedWiring = `${envSrc}\n${dirSrc}`;
  assert.match(combinedWiring, /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/teams\/TeamEditorDrawer\.tsx['"]\s*\)\s*\)/);
  assert.match(combinedWiring, /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/teams\/MyTeamsDirectory\.tsx['"]\s*\)\s*\)/);
  assert.match(combinedWiring, /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/teams\/TeamProfileShowcase\.tsx['"]\s*\)\s*\)/);
  assert.match(combinedWiring, /accessSettingsDraftCache/, 'Must wire shared accessSettingsDraftCache into TeamEditorDrawer');
});
