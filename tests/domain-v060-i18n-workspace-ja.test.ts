import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { DOUJIN_GLOSSARY } from '../src/i18n/glossary.ts';
import { readEventPreferences } from '../src/lib/event-preferences.ts';
import type { TeamRow } from '../src/lib/workspace-selection.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const RAW_KEY_LEAK_RE = /\b(?:workspace|workspaceShell|workspaceEnv|workspaceProfile|workspaceDirectory|workspaceTeams|workspaceActivity|workspaceSchedule|workspaceManage|workspaceAccess|workspaceMembers)\.[a-z0-9_.-]+\b/i;

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

function makeMockClient(): SupabaseClient {
  return {
    auth: {
      async getSession() {
        return { data: { session: null }, error: null };
      },
    },
    rpc() {
      const req = {
        setHeader() { return req; },
        abortSignal() { return req; },
        then(resolve: (v: unknown) => unknown) {
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return req;
    },
  } as unknown as SupabaseClient;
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

/* ============================================================================
 * 1. Workspace i18n catalog parity, placeholders, fallback & <= 350 line guard
 * ============================================================================ */

test('workspace i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const wsI18n = await server.ssrLoadModule('/src/i18n/workspace.ts');
  const zh: Record<string, string> = wsI18n.workspaceZh;
  const ja: Record<string, string> = wsI18n.workspaceJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 600, `expected comprehensive workspace catalog (>= 600 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in workspaceJa: ${missingInJa.slice(0, 15).join(', ')}`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in workspaceJa: ${extraInJa.slice(0, 15).join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `workspaceZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `workspaceJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `workspaceZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `workspaceJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('workspace translator is referentially stable per locale and falls back automatically to zh-CN when missing/blank', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const wsI18n = await server.ssrLoadModule('/src/i18n/workspace.ts');

  assert.strictEqual(wsI18n.getWorkspaceTranslator('zh-CN'), wsI18n.getWorkspaceTranslator('zh-CN'));
  assert.strictEqual(wsI18n.getWorkspaceTranslator('ja'), wsI18n.getWorkspaceTranslator('ja'));
  assert.notStrictEqual(wsI18n.getWorkspaceTranslator('zh-CN'), wsI18n.getWorkspaceTranslator('ja'));

  const miniZh = {
    countEvents: '共 {count} 场活动',
    blankKey: '中文默认',
    missingKey: '缺失兜底',
  } as const;
  const partialJa = {
    countEvents: '全 {count} 件のイベント',
    blankKey: '   ',
  };
  const scoped = i18n.createScopedTranslator(miniZh, { ja: partialJa });
  const tJa = scoped('ja');
  assert.equal(tJa('countEvents', { count: 7 }), '全 7 件のイベント');
  assert.equal(tJa('blankKey'), '中文默认');
  assert.equal(tJa('missingKey'), '缺失兜底');
});

test('every src/i18n/workspace*.ts file is <= 350 lines and NEVER statically imports glossary.ts', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n/ directory must exist');

  const wsFiles = readdirSync(i18nDir)
    .filter(file => /^workspace(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(wsFiles.includes('workspace.ts'), 'src/i18n/workspace.ts must exist');
  assert.ok(wsFiles.some(file => /-zh\.ts$/.test(file)), 'expected split workspace-*-zh.ts catalog files');
  assert.ok(wsFiles.some(file => /-ja\.ts$/.test(file)), 'expected split workspace-*-ja.ts catalog files');

  for (const file of wsFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }
});

test('workspaceJa aligns with glossary.ts authentic Japanese doujin terminology and never uses corporate ブース', async () => {
  const wsI18n = await server.ssrLoadModule('/src/i18n/workspace.ts');
  const allJaText = Object.values(wsI18n.workspaceJa as Record<string, string>).join('\n');

  assert.ok(DOUJIN_GLOSSARY.length >= 20, 'glossary reference must be available');
  const requiredTerms = [
    'スペース',
    'ホール',
    '合言葉',
    '照合・精算',
    'ルート',
    '後回し',
    '依頼者',
    '頒布物',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `workspaceJa missing authentic doujin event term: ${term}`);
  }
  assert.equal(allJaText.includes('ブース'), false, 'workspaceJa must use スペース instead of corporate term ブース');
});

/* ============================================================================
 * 2. Bilingual SSR rendering + LanguageSwitcher mounting + raw user-data red line
 * ============================================================================ */

test('WorkspaceShell and PersonalProfile mount LanguageSwitcher and render cleanly in both zh-CN and ja', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: WorkspaceShell } = await server.ssrLoadModule('/src/components/WorkspaceShell.tsx') as
    typeof import('../src/components/WorkspaceShell.tsx');
  const { default: PersonalProfile } = await server.ssrLoadModule('/src/components/PersonalProfile.tsx') as
    typeof import('../src/components/PersonalProfile.tsx');
  const { default: AppearancePreferencesView } = await server.ssrLoadModule('/src/components/environment/AppearancePreferencesView.tsx') as
    typeof import('../src/components/environment/AppearancePreferencesView.tsx');

  const RAW_TEAM = '星屑サークル班_RAW';
  const RAW_EVENT = '冬コミC109_RAW';
  const RAW_USER = '佐藤花子_RAW';

  const mockUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'hanako@example.test',
    user_metadata: { display_name: RAW_USER },
    app_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
  } as unknown as User;

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const shellHtml = renderToStaticMarkup(createElement(WorkspaceShell, {
        onBrandClick() {},
        scope: { value: 'team', canTeam: true, canEvent: true, onChange() {} },
        navSectionLabel: locale === 'ja' ? 'チーム管理' : '团队管理',
        navItems: [],
        breadcrumbs: [{ label: RAW_TEAM }, { label: RAW_EVENT }],
        user: { name: RAW_USER, subtitle: 'owner', initial: '佐' },
        children: createElement('div', null, 'content'),
      }));

      assert.ok(shellHtml.includes('中文') && shellHtml.includes('日本語'), `WorkspaceShell (${locale}) must mount LanguageSwitcher`);
      assert.ok(shellHtml.includes(RAW_TEAM) && shellHtml.includes(RAW_EVENT) && shellHtml.includes(RAW_USER), `WorkspaceShell (${locale}) must preserve raw user data`);
      assert.doesNotMatch(shellHtml, RAW_KEY_LEAK_RE);
      assert.equal(shellHtml.includes('undefined'), false);

      const profileHtml = renderToStaticMarkup(createElement(PersonalProfile, {
        client: makeMockClient(),
        user: mockUser,
        onUpdated() {},
      }));
      assert.equal(profileHtml.includes('personal-profile-language-row'), false, `PersonalProfile (${locale}) must not duplicate language row (unified into AppearanceSwitcher in v0.6.1)`);
      assert.ok(profileHtml.includes(RAW_USER), `PersonalProfile (${locale}) must preserve raw display name`);
      assert.doesNotMatch(profileHtml, RAW_KEY_LEAK_RE);
      assert.equal(profileHtml.includes('undefined'), false);

      const appearanceHtml = renderToStaticMarkup(createElement(AppearancePreferencesView, {
        appearance: {
          theme: 'pine',
          mode: 'system',
          resolvedMode: 'light',
          scene: 'crisp',
          setTheme() {},
          setMode() {},
        } as never,
      }));
      assert.ok(appearanceHtml.includes('中文') && appearanceHtml.includes('日本語'), `AppearancePreferencesView (${locale}) must mount LanguageSwitcher`);
      assert.doesNotMatch(appearanceHtml, RAW_KEY_LEAK_RE);
      assert.equal(appearanceHtml.includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(shellHtml, /表示言語/);
        assert.doesNotMatch(shellHtml, /工作区上下文侧边栏|开启侧边导航菜单|切换个人、团队或活动上下文/);
        assert.match(profileHtml, /アカウント ID|プロフィール/);
        assert.doesNotMatch(profileHtml, />个人档案<|>编辑资料<|>账号 ID</);
        assert.match(appearanceHtml, /外観|テーマ/);
        assert.doesNotMatch(appearanceHtml, /外观与本机偏好|当前状态与双场景预设/);
      } else {
        assert.match(shellHtml, /工作区上下文侧边栏/);
        assert.match(profileHtml, /个人档案/);
        assert.match(profileHtml, /编辑资料/);
        assert.match(appearanceHtml, /外观与本机偏好/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('EventPreferenceSwitches, PassphraseJoinCard, DirectoryControls, MyTeamsDirectory, TeamMembers, and ActivityCalendar localize cleanly and preserve raw user data', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { EventPreferenceSwitches } = await server.ssrLoadModule('/src/components/EventPreferenceSwitches.tsx') as
    typeof import('../src/components/EventPreferenceSwitches.tsx');
  const { PassphraseJoinCard } = await server.ssrLoadModule('/src/components/PassphraseJoinCard.tsx') as
    typeof import('../src/components/PassphraseJoinCard.tsx');
  const { DirectoryQuickFilterBar, DirectoryTimelineToggle } = await server.ssrLoadModule('/src/components/directory/DirectoryControls.tsx') as
    typeof import('../src/components/directory/DirectoryControls.tsx');
  const { default: MyTeamsDirectory } = await server.ssrLoadModule('/src/components/teams/MyTeamsDirectory.tsx') as
    typeof import('../src/components/teams/MyTeamsDirectory.tsx');
  const { default: TeamMembers } = await server.ssrLoadModule('/src/components/TeamMembers.tsx') as
    typeof import('../src/components/TeamMembers.tsx');
  const { default: ActivityCalendar } = await server.ssrLoadModule('/src/components/ActivityCalendar.tsx') as
    typeof import('../src/components/ActivityCalendar.tsx');

  const RAW_TEAM = '松葉買い回り班_RAW';
  const RAW_SUMMARY = '東館壁サークル担当_RAW';
  const RAW_EVENT = '夏コミC108_RAW';
  const RAW_USER_NAME = '山田太郎_RAW';

  const prefs = readEventPreferences({
    assignmentEnabled: true,
    aiBoothNoteEnabled: false,
    dualDeferralEnabled: true,
    mapBoothHyphenated: true,
    requireTaskProducts: false,
  });

  const teams: TeamRow[] = [
    {
      id: '22222222-2222-4222-8222-222222222221',
      name: RAW_TEAM,
      role: 'owner',
      membershipKind: 'member',
      shortCode: 'MATSU',
      summary: RAW_SUMMARY,
      palette: 'pine',
      bannerMotif: 'comiket',
      iconInitial: '松',
      memberCount: 5,
      totalEventCount: 3,
      activeEventCount: 1,
    },
  ];

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      // 1. EventPreferenceSwitches (exact zh-CN invariant + ja translation + zero 双滞后模式)
      const prefHtml = renderToStaticMarkup(createElement(EventPreferenceSwitches, {
        preferences: prefs,
        disabled: false,
        onToggle() {},
      }));
      assert.equal(prefHtml.includes('双滞后模式'), false);
      assert.doesNotMatch(prefHtml, RAW_KEY_LEAK_RE);
      assert.equal(prefHtml.includes('undefined'), false);

      // 2. PassphraseJoinCard
      const joinHtml = renderToStaticMarkup(createElement(PassphraseJoinCard, {
        client: makeMockClient(),
        userId: '11111111-1111-4111-8111-111111111111',
        defaultDisplayName: RAW_USER_NAME,
        disabled: false,
        onBusyChange() {},
        onDraftChange() {},
        onJoined: async () => {},
      }));
      assert.ok(joinHtml.includes(RAW_USER_NAME), `PassphraseJoinCard (${locale}) must preserve raw display name`);
      assert.doesNotMatch(joinHtml, RAW_KEY_LEAK_RE);
      assert.equal(joinHtml.includes('undefined'), false);

      // 3. DirectoryControls (QuickFilterBar + TimelineToggle)
      const controlsHtml = renderToStaticMarkup(createElement(DirectoryQuickFilterBar, {
        events: [],
        filter: { year: null, month: null, statuses: [], query: '', folderId: null },
        onChange() {},
      })) + renderToStaticMarkup(createElement(DirectoryTimelineToggle, {
        on: false,
        onToggle() {},
      }));
      assert.doesNotMatch(controlsHtml, RAW_KEY_LEAK_RE);
      assert.equal(controlsHtml.includes('undefined'), false);

      // 4. MyTeamsDirectory
      const teamsHtml = renderToStaticMarkup(createElement(MyTeamsDirectory, {
        teams,
        onOpenTeam() {},
        onEditTeam() {},
        onCreateTeam() {},
      }));
      assert.ok(teamsHtml.includes(RAW_TEAM) && teamsHtml.includes(RAW_SUMMARY), `MyTeamsDirectory (${locale}) must preserve raw team name & summary`);
      assert.doesNotMatch(teamsHtml, RAW_KEY_LEAK_RE);
      assert.equal(teamsHtml.includes('undefined'), false);

      // 5. TeamMembers
      const tmHtml = renderToStaticMarkup(createElement(TeamMembers, {
        client: makeMockClient(),
        projectRef: 'muatxhjhpynhkpogkbog',
        userId: '11111111-1111-4111-8111-111111111111',
        teamId: '22222222-2222-4222-8222-222222222221',
        onAccessChange() {},
      }));
      assert.doesNotMatch(tmHtml, RAW_KEY_LEAK_RE);
      assert.equal(tmHtml.includes('undefined'), false);

      // 6. ActivityCalendar
      const calHtml = renderToStaticMarkup(createElement(ActivityCalendar, {
        client: makeMockClient(),
        userId: '11111111-1111-4111-8111-111111111111',
        teamId: '22222222-2222-4222-8222-222222222221',
        eventId: '33333333-3333-4333-8333-333333333331',
        name: RAW_EVENT,
        canEdit: true,
        disabled: false,
        onBusyChange() {},
        children: () => null,
      }));
      assert.ok(calHtml.includes(RAW_EVENT), `ActivityCalendar (${locale}) must preserve raw event name`);
      assert.doesNotMatch(calHtml, RAW_KEY_LEAK_RE);
      assert.equal(calHtml.includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(prefHtml, /スペース/);
        assert.doesNotMatch(prefHtml, /开启指派|AI 识别后填入摊位备注|地图摊位添加分隔符|添加任务必填购买商品/);
        assert.match(joinHtml, /合言葉/);
        assert.doesNotMatch(joinHtml, /凭合言葉加入|加入时使用的显示名|输入管理者提供的团队合言葉/);
        assert.match(controlsHtml, /タイムライン|検索/);
        assert.doesNotMatch(controlsHtml, /搜索活动名或会场|全部年份|活动状态/);
        assert.match(teamsHtml, /チーム/);
        assert.doesNotMatch(teamsHtml, /我的团队|创建团队|进入活动目录/);
        assert.match(tmHtml, /メンバー/);
        assert.doesNotMatch(tmHtml, /团队成员|正在读取团队成员/);
        assert.match(calHtml, /開催日/);
        assert.doesNotMatch(calHtml, /正在读取活动举办日|>举办日</);
      } else {
        for (const label of ['开启指派', 'AI 识别后填入摊位备注', '地图摊位添加分隔符', '添加任务必填购买商品']) {
          assert.ok(prefHtml.includes(`aria-label="${label}"`), `zh-CN EventPreferenceSwitches missing ${label}`);
        }
        assert.match(joinHtml, /凭合言葉加入/);
        assert.match(controlsHtml, /搜索活动名或会场/);
        assert.match(teamsHtml, /我的团队/);
        assert.match(tmHtml, /团队成员/);
        assert.match(calHtml, /举办日/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('AppearanceSwitcher, TaskPriorityPicker, MarkdownModeToggle, and mapSheetExpandLabel localize cleanly in ja while preserving zh-CN', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { AppearanceSwitcher } = await server.ssrLoadModule('/src/ui/AppearanceSwitcher.tsx');
  const { default: TaskPriorityPicker } = await server.ssrLoadModule('/src/components/TaskPriorityPicker.tsx');
  const { MarkdownModeToggle } = await server.ssrLoadModule('/src/components/SafeMarkdown.tsx');
  const { mapSheetExpandLabel } = await server.ssrLoadModule('/src/components/fieldMapSheetDrag.ts');

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const appearHtml = renderToStaticMarkup(createElement(AppearanceSwitcher, { variant: 'panel', scene: 'crisp' }));
      const pickerHtml = renderToStaticMarkup(createElement(TaskPriorityPicker, {
        mode: 'five_tier',
        value: 'high',
        mixed: true,
        onChange() {},
      }));
      const mdHtml = renderToStaticMarkup(createElement(MarkdownModeToggle, {
        mode: 'edit',
        hint: true,
        onModeChange() {},
      }));
      const gripSnap = mapSheetExpandLabel('mid', false);
      const gripFree = mapSheetExpandLabel('high', true);

      if (locale === 'ja') {
        assert.match(appearHtml, /外観設定/);
        assert.match(appearHtml, /テーマカラー/);
        assert.match(appearHtml, /カラーモード/);
        assert.match(appearHtml, /松葉/);
        assert.match(appearHtml, /空色/);
        assert.match(appearHtml, /テラコッタ/);
        assert.match(appearHtml, /自動/);
        assert.doesNotMatch(appearHtml, /外观偏好|动态主题色|色彩模式|松绿|晴空蓝|暖陶|仅保存在本机浏览器/);

        assert.match(pickerHtml, /優先度/);
        assert.match(pickerHtml, /複数の優先度が混在/);
        assert.doesNotMatch(pickerHtml, />优先级<|多档混合|设为/);

        assert.match(mdHtml, /編集/);
        assert.match(mdHtml, /プレビュー/);
        assert.doesNotMatch(mdHtml, />编辑<|>预览<|切换编辑与预览模式|支持粗体/);

        assert.equal(gripSnap, '1段上に広げる');
        assert.equal(gripFree, '半分の高さに戻す');
      } else {
        assert.match(appearHtml, /外观偏好/);
        assert.match(appearHtml, /动态主题色/);
        assert.match(appearHtml, /色彩模式/);
        assert.match(pickerHtml, /优先级/);
        assert.match(pickerHtml, /多档混合/);
        assert.match(mdHtml, /编辑/);
        assert.match(mdHtml, /预览/);
        assert.equal(gripSnap, '向上展开一档');
        assert.equal(gripFree, '收至半展开');
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('LanguageSwitcher exposes clickable #glossary button without bundling glossary.ts, and TranslationGlossaryPage renders unified bilingual terms', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { LanguageSwitcher } = await server.ssrLoadModule('/src/components/LanguageSwitcher.tsx');
  const { default: TranslationGlossaryPage } = await server.ssrLoadModule('/src/components/TranslationGlossaryPage.tsx');
  const { DOUJIN_GLOSSARY, GLOSSARY_LANGUAGES } = await server.ssrLoadModule('/src/i18n/glossary.ts');

  const switcherSource = readSource('src/components/LanguageSwitcher.tsx');
  assert.equal(switcherSource.includes('glossary'), true);
  assert.equal(switcherSource.includes('i18n/glossary'), false, 'LanguageSwitcher must not statically import glossary.ts');
  assert.ok(countLines('src/i18n/glossary.ts') <= 350, 'glossary.ts must stay <= 350 lines');
  assert.ok(countLines('src/components/TranslationGlossaryPage.tsx') <= 350, 'TranslationGlossaryPage.tsx must stay <= 350 lines');
  assert.ok(countLines('src/components/translation-glossary.css') <= 350, 'translation-glossary.css must stay <= 350 lines');

  assert.deepEqual(
    GLOSSARY_LANGUAGES.map((l: { code: string; active: boolean }) => [l.code, l.active]),
    [['zh-CN', true], ['ja', true], ['zh-TW', false], ['en', true]],
  );
  assert.ok(DOUJIN_GLOSSARY.every((e: { usageNoteJa?: string }) => Boolean(e.usageNoteJa?.trim())),
    'every glossary entry should provide usageNoteJa for Japanese readers');

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const swHtml = renderToStaticMarkup(createElement(LanguageSwitcher, { compact: true }));
      assert.match(swHtml, /href="#glossary"/);
      assert.match(swHtml, locale === 'ja' ? /翻訳用語集を開く/ : /打开翻译术语对照页/);

      const pageHtml = renderToStaticMarkup(createElement(TranslationGlossaryPage, { onBack() {} }));
      assert.doesNotMatch(pageHtml, RAW_KEY_LEAK_RE);
      assert.equal(pageHtml.includes('undefined'), false);
      assert.ok(pageHtml.includes('简体中文') && pageHtml.includes('日本語'));
      assert.ok(pageHtml.includes('繁體中文') && pageHtml.includes('English'));
      for (const term of ['所有者', 'Banner', '既定ルール', '価格未入力', '品書き', 'ダブル']) {
        assert.ok(pageHtml.includes(term), `TranslationGlossaryPage (${locale}) missing unified term ${term}`);
      }
      if (locale === 'ja') {
        assert.match(pageHtml, /翻訳用語集/);
        assert.doesNotMatch(pageHtml, />翻译术语对照表</);
      } else {
        assert.match(pageHtml, /翻译术语对照表/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
