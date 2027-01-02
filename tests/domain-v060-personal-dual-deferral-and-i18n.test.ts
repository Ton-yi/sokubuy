import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { readEventPreferences } from '../src/lib/event-preferences.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import {
  fieldDeferralSummaries,
  type FieldDeferral,
} from '../src/lib/field-deferrals.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const SELF_USER_ID = '00000000-0000-4000-8000-000000000001';
const TEAMMATE_USER_ID = '00000000-0000-4000-8000-000000000002';
const TASK_GENERAL_ID = '00000000-0000-4000-8000-000000000101';
const TASK_SIGNING_ALL_ID = '00000000-0000-4000-8000-000000000102';
const TASK_SIGNING_SELF_ID = '00000000-0000-4000-8000-000000000103';
const TASK_SIGNING_OTHER_ID = '00000000-0000-4000-8000-000000000104';

function makeDeferral(overrides: Partial<FieldDeferral>): FieldDeferral {
  return {
    deferralKind: 'general',
    deferralId: '00000000-0000-4000-8000-000000009001',
    taskId: TASK_GENERAL_ID,
    boothId: 'booth-a01',
    eventDay: '2026-12-30',
    dueAt: '2026-12-30T05:00:00.000Z',
    leadMinutes: 10,
    messageTemplate: '{booth} · {time} 的滞后任务到了',
    signingNote: '',
    audience: { kind: 'self' },
    recipientId: SELF_USER_ID,
    recipientName: '小林',
    audienceLabel: '仅提醒自己',
    notifyMe: true,
    boothCode: 'A-01a',
    itemName: '新刊セット',
    revision: '1',
    canEdit: true,
    ...overrides,
  };
}

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'v060-test-shims',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldPurchaseFilterMenu.tsx')) {
          return code.replace('const [open, setOpen] = useState(false)', 'const [open, setOpen] = useState(true)');
        }
        if (id.endsWith('/FieldNavDialog.tsx')) {
          return 'export default function Dialog({ children }) { return children }';
        }
      },
    }],
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Personal dualEnabled preference & legacy fallback
 * ============================================================================ */

test('FieldPreferencesValue.deferral.dualEnabled defaults to false and safely falls back for legacy stored preferences', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(Reflect.get(defaults.deferral, 'dualEnabled'), false);

  // Legacy v1/v2/v3 payload lacking dualEnabled
  const legacyV3 = parseFieldPreferences({ deferral: { enabled: true, timeStep: 15, longPressKind: 'signing' } }, 3);
  assert.equal(Reflect.get(legacyV3.deferral, 'dualEnabled'), false);
  assert.equal(legacyV3.deferral.timeStep, 15);
  assert.equal(legacyV3.deferral.longPressKind, 'signing');

  const legacyV1 = parseFieldPreferences({ deferral: { enabled: true } }, 1);
  assert.equal(Reflect.get(legacyV1.deferral, 'dualEnabled'), false);

  // Malformed value falls back safely to false
  const malformed = parseFieldPreferences({ deferral: { enabled: true, dualEnabled: 'true' } }, 3);
  assert.equal(Reflect.get(malformed.deferral, 'dualEnabled'), false);

  // Explicit true persists
  const enabled = parseFieldPreferences({ deferral: { enabled: true, dualEnabled: true } }, 3);
  assert.equal(Reflect.get(enabled.deferral, 'dualEnabled'), true);
});

test('DeferralSubpage renders flexible auto-derived mode badge & list editor and NavDeviceSubpage exposes per-tab long-press editor', async () => {
  const { DeferralSubpage, NavDeviceSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsExtraSubpages.tsx');
  const { DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST } = await server.ssrLoadModule('/src/lib/event-preferences.ts');
  const base = defaultFieldPreferences();
  const singleLists = [{ ...DEFAULT_GENERAL_DEFERRAL_LIST }];
  const dualLists = [{ ...DEFAULT_GENERAL_DEFERRAL_LIST }, { ...DEFAULT_SIGNING_DEFERRAL_LIST }];
  const multiLists = [...dualLists, { id: 'custom_2', name: '一般滞后2', icon: 'star' as const, color: 'rose' as const }];
  const makeEventDeferral = (mode: 'single' | 'dual' | 'multi', lists: typeof multiLists) => ({
    mode,
    lists,
    activeCounts: new Map<string, number>(),
    canManage: true,
    syncStatus: 'idle' as const,
    syncError: null,
    onSavePatch: async () => {},
  });

  // single mode (1 list)
  const singleDeferralHtml = renderToStaticMarkup(createElement(DeferralSubpage, {
    preferences: base,
    eventDeferral: makeEventDeferral('single', singleLists),
    onChange() {},
  }));
  const singleNavHtml = renderToStaticMarkup(createElement(NavDeviceSubpage, {
    preferences: base,
    eventDeferral: makeEventDeferral('single', singleLists),
    onChange() {},
  }));

  assert.ok(singleDeferralHtml.includes('启用滞后'), 'DeferralSubpage must render 启用滞后');
  assert.ok(singleDeferralHtml.includes('单滞后'), 'single list must show 单滞后 mode badge');
  assert.equal(singleDeferralHtml.includes('多滞后'), false, 'Wave 2 removes segmented mode switcher');
  assert.ok(singleNavHtml.includes('编辑'), 'NavDeviceSubpage must show per-tab edit button');

  // dual mode (2 lists)
  const dualDeferralHtml = renderToStaticMarkup(createElement(DeferralSubpage, {
    preferences: base,
    eventDeferral: makeEventDeferral('dual', dualLists),
    onChange() {},
  }));
  assert.ok(dualDeferralHtml.includes('双滞后'), '2 lists must show 双滞后 mode badge');

  // multi mode (3 lists)
  const multiDeferralHtml = renderToStaticMarkup(createElement(DeferralSubpage, {
    preferences: base,
    eventDeferral: makeEventDeferral('multi', multiLists),
    onChange() {},
  }));
  const multiNavHtml = renderToStaticMarkup(createElement(NavDeviceSubpage, {
    preferences: base,
    eventDeferral: makeEventDeferral('multi', multiLists),
    onChange() {},
  }));

  assert.ok(multiDeferralHtml.includes('多滞后'), '3+ lists must show 多滞后 mode badge');
  assert.ok((multiDeferralHtml.includes('普通滞后') || multiDeferralHtml.includes('一般滞后')) && multiDeferralHtml.includes('签名滞后'));
  assert.ok(multiNavHtml.includes('底部菜单'), 'NavDeviceSubpage must render bottom nav section');
});

/* ============================================================================
 * 2. Passive cross-member signing reception guard (red line)
 * ============================================================================ */

test('dualEnabled=false keeps wheel single-confirm, while passive signing deferrals targeting @all/@self still surface capsule and fire due reminders', async () => {
  const deferralsMod = await server.ssrLoadModule('/src/lib/field-deferrals.ts');
  assert.equal(typeof deferralsMod.filterPersonalDeferrals, 'function', 'field-deferrals must export filterPersonalDeferrals');
  assert.equal(typeof deferralsMod.resolveVisibleDeferralKinds, 'function', 'field-deferrals must export resolveVisibleDeferralKinds');
  assert.equal(typeof deferralsMod.dueFieldDeferralReminders, 'function', 'field-deferrals must export dueFieldDeferralReminders');

  const rows: FieldDeferral[] = [
    makeDeferral({ deferralKind: 'general', deferralId: '00000000-0000-4000-8000-000000009011', taskId: TASK_GENERAL_ID, boothId: 'booth-a01', dueAt: '2026-12-30T06:00:00.000Z', recipientId: SELF_USER_ID, notifyMe: true }),
    // Teammate created signing deferral targeting @all
    makeDeferral({
      deferralKind: 'signing', deferralId: '00000000-0000-4000-8000-000000009012', taskId: TASK_SIGNING_ALL_ID,
      boothId: 'booth-b02', dueAt: '2026-12-30T05:00:00.000Z', leadMinutes: 10,
      audience: { kind: 'all' }, audienceLabel: '提醒全员', recipientId: TEAMMATE_USER_ID, notifyMe: true, boothCode: 'B-02a',
    }),
    // Teammate created signing deferral targeting @self
    makeDeferral({
      deferralKind: 'signing', deferralId: '00000000-0000-4000-8000-000000009013', taskId: TASK_SIGNING_SELF_ID,
      boothId: 'booth-c03', dueAt: '2026-12-30T07:00:00.000Z', leadMinutes: 0,
      audience: { kind: 'person', userId: SELF_USER_ID }, audienceLabel: '提醒 小林', recipientId: SELF_USER_ID, notifyMe: true, boothCode: 'C-03b',
    }),
    // Teammate's private signing deferral (must NOT leak into my personal rows)
    makeDeferral({
      deferralKind: 'signing', deferralId: '00000000-0000-4000-8000-000000009014', taskId: TASK_SIGNING_OTHER_ID,
      boothId: 'booth-d04', dueAt: '2026-12-30T04:00:00.000Z',
      audience: { kind: 'self' }, audienceLabel: '仅提醒自己', recipientId: TEAMMATE_USER_ID, notifyMe: false, boothCode: 'D-04a',
    }),
  ];

  // Passive reception retains @all and @self signing rows, excludes teammate's private signing row
  const personal: FieldDeferral[] = deferralsMod.filterPersonalDeferrals(rows, SELF_USER_ID);
  assert.deepEqual(personal.map(r => r.taskId), [TASK_GENERAL_ID, TASK_SIGNING_ALL_ID, TASK_SIGNING_SELF_ID]);

  const tasks = [
    { taskId: TASK_GENERAL_ID, eventBoothId: 'booth-a01', eventDay: '2026-12-30' },
    { taskId: TASK_SIGNING_ALL_ID, eventBoothId: 'booth-b02', eventDay: '2026-12-30' },
    { taskId: TASK_SIGNING_SELF_ID, eventBoothId: 'booth-c03', eventDay: '2026-12-30' },
  ];
  const nowDue = Date.parse('2026-12-30T04:55:00.000Z'); // 5 min before 05:00 (lead 10 min -> reminder due!)
  const summary = fieldDeferralSummaries(personal, tasks, Date.parse('2026-12-30T05:05:00.000Z'));
  assert.equal(summary.signing.count, 2);
  assert.equal(summary.signing.dueCount, 1);

  // Even when personal dualEnabled === false, signing capsule MUST surface when signingCount > 0 or entered from signing banner/push
  assert.deepEqual(
    deferralsMod.resolveVisibleDeferralKinds({ dualEnabled: false, signingCount: 0, activeKind: null }),
    ['general'],
  );
  assert.deepEqual(
    deferralsMod.resolveVisibleDeferralKinds({ dualEnabled: false, signingCount: summary.signing.count, activeKind: null }),
    ['general', 'signing'],
  );
  assert.deepEqual(
    deferralsMod.resolveVisibleDeferralKinds({ dualEnabled: false, signingCount: 0, activeKind: 'signing' }),
    ['general', 'signing'],
  );
  assert.deepEqual(
    deferralsMod.resolveVisibleDeferralKinds({ dualEnabled: true, signingCount: 0, activeKind: null }),
    ['general', 'signing'],
  );

  // Due reminders MUST fire for teammate's @all signing deferral even when dualEnabled === false
  const dueRows: FieldDeferral[] = deferralsMod.dueFieldDeferralReminders(rows, nowDue);
  assert.deepEqual(dueRows.map(r => [r.deferralKind, r.taskId]), [['signing', TASK_SIGNING_ALL_ID]]);

  // Filter menu renders signing capsule in top-right header when driven by visibleKinds
  const { default: FilterMenu } = await server.ssrLoadModule('/src/components/FieldPurchaseFilterMenu.tsx');
  const visibleKinds: ('general' | 'signing')[] = deferralsMod.resolveVisibleDeferralKinds({
    dualEnabled: false,
    signingCount: summary.signing.count,
    activeKind: null,
  });
  const menuHtml = renderToStaticMarkup(createElement(FilterMenu, {
    label: '筛选与排序',
    onToggleStatus() {},
    onClearStatus() {},
    deferred: visibleKinds.map(kind => ({
      kind,
      icon: kind === 'signing' ? 'pen' : 'clock',
      active: false,
      ...summary[kind],
      onToggle() {},
    })),
    children: () => null,
  }));
  const head = menuHtml.slice(menuHtml.indexOf('class="field-filter-dialog__head"'), menuHtml.indexOf('aria-label="关闭"'));
  assert.match(head, /data-deferral-kind="general"/);
  assert.match(head, /data-deferral-kind="signing"/);
  assert.match(head, /data-deferral-kind="signing"[^>]*data-due="true"/);

  // Wheel UI strictly obeys personal dualEnabled: single confirm button when dualEnabled === false
  const { default: FieldDeferralPicker } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx');
  const wheelOffHtml = renderToStaticMarkup(createElement(FieldDeferralPicker, {
    draftScope: 'test-off',
    startsAt: null,
    endsAt: null,
    defaultTime: '12:00',
    step: 10,
    leadMinutes: 5,
    messageTemplate: 'test',
    eventDay: '2026-12-30',
    dualDeferralEnabled: false,
    signingExisting: rows[1],
    initialKind: 'signing',
    onSave() {},
    onResolve() {},
  }));
  const confirmButtonsOff = wheelOffHtml.match(/<button\b[^>]*class="field-deferral-confirm"[^>]*>[\s\S]*?<\/button>/g) ?? [];
  assert.equal(confirmButtonsOff.length, 1, 'personal dualEnabled=false must render strictly 1 confirm button on the wheel');
  assert.match(confirmButtonsOff[0]!, /\bdisabled(?:="")?(?=[\s>])/, 'passive signing detail view with dualEnabled=false must disable general confirm button to prevent cross-writing general');
  assert.ok(wheelOffHtml.includes('提醒全员'), 'detail view must still show incoming passive signing deferral info');
  assert.ok(wheelOffHtml.includes('完成任务并结案') && wheelOffHtml.includes('仅取消返摊'), 'detail view must keep resolve/cancel actions active for passive signing deferral');

  // Compact swipe rail with dualEnabled=false stays strictly on general slot even if signing slot exists
  const compactOffHtml = renderToStaticMarkup(createElement(FieldDeferralPicker, {
    draftScope: 'test-compact-off',
    startsAt: null,
    endsAt: null,
    defaultTime: '12:00',
    step: 10,
    leadMinutes: 5,
    messageTemplate: 'test',
    eventDay: '2026-12-30',
    compact: true,
    dualDeferralEnabled: false,
    signingExisting: rows[1],
    initialKind: 'signing',
    onSave() {},
  }));
  const compactConfirmOff = compactOffHtml.match(/<button\b[^>]*class="field-deferral-confirm"[^>]*>[\s\S]*?<\/button>/g) ?? [];
  assert.equal(compactConfirmOff.length, 1);
  assert.equal(compactOffHtml.includes('提醒全员'), false, 'compact swipe rail with dualEnabled=false must not display signing audience on a general-only save rail');

  // Wiring guard: live-field modules read activity deferralMode + deferralLists and NEVER suppress passive signing reminders
  const dataRefreshSrc = readSource('src/components/live-field/fieldDataRefresh.tsx');
  const workspaceSrc = readSource('src/components/live-field/FieldWorkspace.tsx');
  const comparisonSrc = readSource('src/components/live-field/fieldComparison.tsx');
  const liveFieldSrc = readSource('src/components/LiveFieldPage.tsx');
  const deferralsLibSrc = readSource('src/lib/field-deferrals.ts');

  assert.match(dataRefreshSrc, /resolveVisibleDeferralKinds\(\{[\s\S]*?deferralMode[\s\S]*?countsByKind/);
  assert.doesNotMatch(comparisonSrc, /progress\?\.dualDeferralEnabled/, 'fieldComparison must not suppress signing reminders via event preference');
  assert.doesNotMatch(liveFieldSrc, /snapshot\.dualDeferralEnabled|progress\?\.dualDeferralEnabled/, 'LiveFieldPage must not pass legacy event dualDeferralEnabled');
  assert.doesNotMatch(deferralsLibSrc, /row\.deferralKind\s*===\s*'signing'\s*&&\s*!dualDeferralEnabled/, 'useFieldDeferrals must never swallow signing reminders');
  assert.doesNotMatch(workspaceSrc, /dualDeferralEnabled\s*\?\s*deferredReminder\.deferralKind\s*:\s*'general'/, 'clicking signing reminder banner must open signing view even in single mode');
});

/* ============================================================================
 * 3. EventPreferenceSwitches renders exactly 4 activity-level switches
 * ============================================================================ */

test('EventPreferenceSwitches renders exactly 4 activity-level switches without 双滞后模式, while event-preferences keeps compatible reading', async () => {
  const { EventPreferenceSwitches } = await server.ssrLoadModule('/src/components/EventPreferenceSwitches.tsx');
  const prefs = readEventPreferences({
    assignmentEnabled: true,
    aiBoothNoteEnabled: true,
    dualDeferralEnabled: true,
    mapBoothHyphenated: true,
    requireTaskProducts: false,
  });
  // Backend snapshot compatibility remains intact
  assert.equal(prefs.dualDeferralEnabled, true);

  const html = renderToStaticMarkup(createElement(EventPreferenceSwitches, {
    preferences: prefs,
    disabled: false,
    onToggle() {},
  }));
  const switches = [...html.matchAll(/<button\b[^>]*role="switch"[^>]*>/g)].map(m => m[0]);
  assert.equal(switches.length, 4, `expected exactly 4 activity preference switches, found ${switches.length}`);
  assert.equal(html.includes('双滞后模式'), false, 'EventPreferenceSwitches must not render 双滞后模式');
  for (const label of ['开启指派', 'AI 识别后填入摊位备注', '地图摊位添加分隔符', '添加任务必填购买商品']) {
    assert.ok(html.includes(`aria-label="${label}"`), `missing activity switch ${label}`);
  }
});

/* ============================================================================
 * 4. i18n base, glossary, bilingual LoginPage & PublicShowcasePages, line guard
 * ============================================================================ */

test('i18n resolves ?lang= > localStorage > navigator.languages > zh-CN, syncs document lang, and falls back missing entries safely to zh-CN', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');

  assert.deepEqual([...i18n.SUPPORTED_LOCALES], ['zh-CN', 'ja', 'en']);
  assert.deepEqual([...i18n.RESERVED_LOCALES], ['zh-TW']);

  const memStorage = (val: string | null) => ({ getItem: () => val });

  // Priority 1: ?lang= URL search param beats localStorage and navigator
  assert.equal(i18n.resolveLocale({ search: '?lang=ja', hash: '#overview', storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ search: '?lang=zh-CN', hash: '', storage: memStorage('ja'), languages: ['ja-JP'] }), 'zh-CN');
  // Hash query also supported for hash-routed portal links
  assert.equal(i18n.resolveLocale({ search: '', hash: '#overview?lang=ja', storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'ja');

  // Priority 2: localStorage beats navigator.languages
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage('ja'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage('zh-CN'), languages: ['ja-JP'] }), 'zh-CN');

  // Priority 3: navigator.languages (skipping unsupported locales like fr-FR; en-US resolves to en)
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['fr-FR', 'ja-JP'] }), 'ja');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['en-US', 'ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['zh-Hans-CN', 'ja'] }), 'zh-CN');

  // Priority 4: default zh-CN
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['fr-FR', 'de-DE'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage('invalid'), languages: [] }), 'zh-CN');

  // Syncs document.documentElement.lang
  const mockDoc = { documentElement: { lang: 'zh-CN' } };
  i18n.applyDocumentLocale('ja', mockDoc);
  assert.equal(mockDoc.documentElement.lang, 'ja');
  i18n.applyDocumentLocale('zh-CN', mockDoc);
  assert.equal(mockDoc.documentElement.lang, 'zh-CN');

  // 100% fallback to zh-CN for missing, undefined, or whitespace-only entries — never blank, undefined, or raw key
  const zhCatalog = { greeting: '你好，{name}', fallbackOnly: '中文兜底文案' } as const;
  const partialJa = { greeting: 'こんにちは、{name}', fallbackOnly: '   ' };
  assert.equal(i18n.resolveMessage(zhCatalog, partialJa, 'greeting', { name: 'ソクバイ' }), 'こんにちは、ソクバイ');
  assert.equal(i18n.resolveMessage(zhCatalog, partialJa, 'fallbackOnly'), '中文兜底文案');
  assert.equal(i18n.resolveMessage(zhCatalog, undefined, 'fallbackOnly'), '中文兜底文案');
});

test('src/i18n/glossary.ts defines authentic Chinese-Japanese doujin event terminology', async () => {
  const glossary = await server.ssrLoadModule('/src/i18n/glossary.ts');
  assert.ok(Array.isArray(glossary.DOUJIN_GLOSSARY) && glossary.DOUJIN_GLOSSARY.length >= 11, 'glossary must export DOUJIN_GLOSSARY entries');
  const jaTerms = glossary.DOUJIN_GLOSSARY.map((entry: { ja: string }) => entry.ja).join(' ');
  for (const required of ['お品書き', 'サークル名', 'スペース', '合体スペース', '頒布価格', '完売', '一部購入', '後回し', 'サイン・色紙', '合言葉', '照合・精算']) {
    assert.ok(jaTerms.includes(required), `glossary missing required Japanese doujin term: ${required}`);
  }
  for (const entry of glossary.DOUJIN_GLOSSARY as Array<{ key: string; zhCN: string; ja: string }>) {
    assert.ok(entry.key.trim().length > 0 && entry.zhCN.trim().length > 0 && entry.ja.trim().length > 0, `incomplete glossary entry: ${JSON.stringify(entry)}`);
  }
});

test('LoginPage, unauthenticated InvitationJoin, and PublicShowcasePages render cleanly in both zh-CN and ja with no leaked raw keys', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: LoginPage } = await server.ssrLoadModule('/src/components/LoginPage.tsx');
  const { default: InvitationJoin } = await server.ssrLoadModule('/src/components/InvitationJoin.tsx');
  const showcaseMod = await server.ssrLoadModule('/src/components/PublicShowcasePages.tsx');
  const { client } = createRehearsalSupabaseClient();

  const rawKeyLeakPattern = /\b(?:login|showcase|portal|invite|install|nav)\.[a-z0-9_.-]+\b/i;

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const validToken = 'a'.repeat(64);
      const inviteNode = createElement(InvitationJoin as never, {
        client,
        projectRef: 'test',
        userId: null,
        token: validToken,
        onJoined() {},
        onDismiss() {},
      } as never);
      const loginHtml = renderToStaticMarkup(createElement(LoginPage as never, {
        client,
        loading: false,
        restoreError: '',
        notice: '',
        invitation: inviteNode,
        onRetry() {},
        onDemo() {},
      } as never));

      // Language switcher present in both locales
      assert.ok(loginHtml.includes('中文'), 'LoginPage must show 中文 option');
      assert.ok(loginHtml.includes('日本語'), 'LoginPage must show 日本語 option');
      assert.doesNotMatch(loginHtml, rawKeyLeakPattern, `LoginPage (${locale}) leaked raw i18n key`);
      assert.equal(loginHtml.includes('undefined'), false, `LoginPage (${locale}) rendered undefined`);

      if (locale === 'ja') {
        assert.match(loginHtml, /お品書き/);
        assert.match(loginHtml, /ログイン/);
        assert.match(loginHtml, /招待|合言葉/);
        assert.doesNotMatch(loginHtml, /从品书到结算|有人邀请你加入活动/, 'ja LoginPage still contains untranslated zh-CN hero/invite copy');
      } else {
        assert.match(loginHtml, /从品书到结算/);
        assert.match(loginHtml, /有人邀请你加入活动/);
      }

      for (const section of ['overview', 'model', 'roadmap'] as const) {
        const html = section === 'roadmap'
          ? renderToStaticMarkup(createElement(showcaseMod.RoadmapSection, {
              appVersion: '0.5.0',
              onNavigate() {},
              initialExpandedKeys: showcaseMod.ROADMAP_CHRONICLE_KEYS,
            }))
          : renderToStaticMarkup(createElement(showcaseMod.default, {
              section,
              appVersion: '0.5.0',
              onNavigate() {},
            }));

        assert.doesNotMatch(html, rawKeyLeakPattern, `PublicShowcasePages ${section} (${locale}) leaked raw i18n key`);
        assert.equal(html.includes('undefined'), false, `PublicShowcasePages ${section} (${locale}) rendered undefined`);

        if (locale === 'ja') {
          if (section === 'overview') {
            assert.match(html, /お品書き/);
            assert.match(html, /合体スペース/);
            assert.doesNotMatch(html, /五条已落地的业务闭环|从品书到结算/, 'ja overview contains untranslated zh-CN copy');
          } else if (section === 'model') {
            assert.match(html, /スペース|お品書き|精算/);
            assert.doesNotMatch(html, /先把边界划清楚|三层记录，逐层溯源/, 'ja model contains untranslated zh-CN copy');
          } else {
            assert.match(html, /お品書き/);
            assert.match(html, /合言葉/);
            assert.doesNotMatch(html, /每个版本，都经过现场验证|实战演进与工程笔记/, 'ja roadmap contains untranslated zh-CN copy');
          }
        }
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('i18n files and portal entry files respect <= 450 lines guard and do not add sync JS to #field entry', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n directory must exist');
  const i18nFiles = readdirSync(i18nDir).filter(file => /\.[cm]?[jt]sx?$/.test(file));
  assert.ok(i18nFiles.length >= 4, 'expected split i18n core, glossary, and locale corpus modules');

  const guardedFiles = [
    ...i18nFiles.map(file => join('src/i18n', file).replace(/\\/g, '/')),
    'src/components/LoginPage.tsx',
    'src/components/PublicShowcasePages.tsx',
    'src/components/LanguageSwitcher.tsx',
    'src/components/language-switcher.css',
  ];
  for (const rel of guardedFiles) {
    assert.ok(existsSync(new URL(rel, root)), `expected guarded file ${rel} to exist`);
    const lines = countLines(rel);
    assert.ok(lines <= 450, `${rel} has ${lines} lines (limit <= 450)`);
  }

  // language-switcher.css must strictly use OKLCH --ui-* tokens with zero hardcoded hex/rgb/hsl colors
  const switcherCss = readSource('src/components/language-switcher.css');
  assert.doesNotMatch(switcherCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, 'language-switcher.css must only use --ui-* OKLCH tokens');

  // Ensure #field entry modules and i18n core do not statically import portal/showcase locale corpora
  const i18nCore = readSource('src/i18n/index.ts');
  assert.doesNotMatch(i18nCore, /showcase-|login-|glossary/, 'src/i18n/index.ts must stay lightweight and never statically import showcase/login/glossary corpora');
  for (const fieldFile of ['src/components/LiveFieldPage.tsx', 'src/components/FieldPage.tsx', 'src/components/EventFieldPage.tsx', 'src/components/FixtureFieldPage.tsx']) {
    const src = readSource(fieldFile);
    assert.doesNotMatch(src, /i18n\/(?:showcase|login|glossary)/, `${fieldFile} must not pull portal i18n corpus into #field`);
  }
});

test('low-density task cards animate deferral swipe height smoothly based on actual card height', async () => {
  const swipeMod = await server.ssrLoadModule('/src/lib/swipe.ts');
  assert.equal(swipeMod.taskCardDeferLiftTargetPx, 76);
  assert.ok(swipeMod.taskCardDeferLiftMaxMs < swipeMod.taskCardRailRetainMs,
    'lift duration ceiling must end before the retained rail unmounts');

  // Delta: standard/taller/invalid resting heights never move; shorter cards report exact delta
  assert.equal(swipeMod.taskCardDeferLiftDelta(76), 0);
  assert.equal(swipeMod.taskCardDeferLiftDelta(88), 0);
  assert.equal(swipeMod.taskCardDeferLiftDelta(0), 0);
  assert.equal(swipeMod.taskCardDeferLiftDelta(Number.NaN), 0);
  assert.equal(swipeMod.taskCardDeferLiftDelta(64), 12);
  assert.equal(swipeMod.taskCardDeferLiftDelta(52), 24);
  assert.equal(swipeMod.taskCardDeferLiftDelta(42), 34);
  assert.equal(swipeMod.taskCardDeferLiftDelta(58), 18);

  // Ease-out progress curve clamps cleanly and rises monotonically from 0 to 1
  assert.equal(swipeMod.taskCardDeferLiftProgress(-0.2), 0);
  assert.equal(swipeMod.taskCardDeferLiftProgress(0), 0);
  assert.equal(swipeMod.taskCardDeferLiftProgress(0.5), 0.75);
  assert.equal(swipeMod.taskCardDeferLiftProgress(1), 1);
  assert.equal(swipeMod.taskCardDeferLiftProgress(1.5), 1);
  assert.ok(swipeMod.taskCardDeferLiftProgress(0.25) < swipeMod.taskCardDeferLiftProgress(0.5));
  assert.ok(swipeMod.taskCardDeferLiftProgress(0.5) < swipeMod.taskCardDeferLiftProgress(0.75));

  // Height interpolation: never shrinks tall cards, starts at exact rest height, reaches 76px at full reveal
  assert.equal(swipeMod.taskCardDeferLiftHeight(76, 0.5), 76);
  assert.equal(swipeMod.taskCardDeferLiftHeight(80, 0.5), 80);
  assert.equal(swipeMod.taskCardDeferLiftHeight(58, 0), 58);
  assert.equal(swipeMod.taskCardDeferLiftHeight(58, 1), 76);
  assert.equal(swipeMod.taskCardDeferLiftHeight(42, 0), 42);
  assert.equal(swipeMod.taskCardDeferLiftHeight(42, 1), 76);
  assert.equal(swipeMod.taskCardDeferLiftHeight(42, 0.5), 42 + 34 * 0.75);

  // Closing overscroll past 0 must stay pinned at progress 0 (no height/opacity rebound)
  assert.equal(swipeMod.taskCardSwipeProgress(-50, 100, 'left'), 0.5);
  assert.equal(swipeMod.taskCardSwipeProgress(8, 100, 'left'), 0);
  assert.equal(swipeMod.taskCardSwipeProgress(-120, 100, 'left'), 1);
  assert.equal(swipeMod.taskCardSwipeProgress(50, 100, 'right'), 0.5);
  assert.equal(swipeMod.taskCardSwipeProgress(-8, 100, 'right'), 0);
  assert.equal(swipeMod.taskCardSwipeProgress(120, 100, 'right'), 1);

  // Transition duration scales monotonically with height delta and stays under rail retain window
  assert.equal(swipeMod.taskCardDeferLiftMs(0), 0);
  assert.equal(swipeMod.taskCardDeferLiftMs(0.5), 0);
  assert.equal(swipeMod.taskCardDeferLiftMs(Number.NaN), 0);
  const mediumMs = swipeMod.taskCardDeferLiftMs(swipeMod.taskCardDeferLiftDelta(64));
  const compactMs = swipeMod.taskCardDeferLiftMs(swipeMod.taskCardDeferLiftDelta(52));
  const minimalMs = swipeMod.taskCardDeferLiftMs(swipeMod.taskCardDeferLiftDelta(42));
  assert.ok(
    mediumMs > 0 && mediumMs < compactMs && compactMs < minimalMs && minimalMs <= swipeMod.taskCardDeferLiftMaxMs
      && swipeMod.taskCardDeferLiftMaxMs < swipeMod.taskCardRailRetainMs,
    `expected 0 < medium(${mediumMs}) < compact(${compactMs}) < minimal(${minimalMs}) <= ${swipeMod.taskCardDeferLiftMaxMs} < ${swipeMod.taskCardRailRetainMs}`,
  );

  // CSS & TSX invariants: measured rest lift, drag-tracked live height, picker sync, reduced motion
  const cardCss = readSource('src/components/live-field-task-card.css');
  assert.match(cardCss, /\.live-field-task__slide\[data-defer-lift='true'\]\s+\.live-field-task__face\s*\{[\s\S]*?min-height\s+var\(--task-defer-lift-ms/);
  assert.match(cardCss, /\.live-field-task__slide\[data-defer-lift='true'\]\[data-swiping='true'\]\s+\.live-field-task__face[\s\S]*?--task-defer-live-height/);
  assert.match(cardCss, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*?\[data-defer-lift\][\s\S]*?\.field-deferral-picker[\s\S]*?transition:\s*none/);

  const cardTsx = readSource('src/components/LiveFieldTaskCard.tsx');
  assert.match(cardTsx, /taskCardDeferLiftHeight/);
  assert.match(cardTsx, /taskCardDeferLiftMs/);
  assert.match(cardTsx, /taskCardRailRetainMs/);
  assert.match(cardTsx, /data-defer-lift/);
});
