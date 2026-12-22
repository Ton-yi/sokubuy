import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

function assertCatalogParity(
  label: string,
  zh: Record<string, string>,
  ja: Record<string, string>,
  en: Record<string, string>,
) {
  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  const enKeys = Object.keys(en).sort();
  assert.ok(zhKeys.length > 0, `${label}: zh-CN catalog must be non-empty`);
  assert.deepEqual(enKeys, zhKeys, `${label}: en keys must match zh-CN keys 100%`);
  assert.deepEqual(enKeys, jaKeys, `${label}: en keys must match ja keys 100%`);
  for (const key of zhKeys) {
    const zhVal = zh[key];
    const enVal = en[key];
    assert.equal(typeof enVal, 'string', `${label}.${key} (en) must be a string`);
    assert.ok(enVal.trim().length > 0, `${label}.${key} (en) must not be blank`);
    assert.deepEqual(
      extractPlaceholders(enVal),
      extractPlaceholders(zhVal),
      `${label}.${key} placeholder mismatch between en (${enVal}) and zh-CN (${zhVal})`,
    );
  }
}

function assertShowcaseShape(zh: unknown, en: unknown, path = 'showcase') {
  if (typeof zh === 'string') {
    assert.equal(typeof en, 'string', `${path} must be a string in en`);
    assert.ok((en as string).trim().length > 0, `${path} must not be blank in en`);
    return;
  }
  if (Array.isArray(zh)) {
    assert.ok(Array.isArray(en), `${path} must be an array in en`);
    assert.equal((en as unknown[]).length, zh.length, `${path} array length mismatch between en and zh-CN`);
    zh.forEach((item, idx) => assertShowcaseShape(item, (en as unknown[])[idx], `${path}[${idx}]`));
    return;
  }
  if (zh && typeof zh === 'object') {
    assert.ok(en && typeof en === 'object' && !Array.isArray(en), `${path} must be an object in en`);
    const zhRec = zh as Record<string, unknown>;
    const enRec = en as Record<string, unknown>;
    assert.deepEqual(Object.keys(enRec).sort(), Object.keys(zhRec).sort(), `${path} object keys mismatch`);
    for (const key of Object.keys(zhRec)) {
      assertShowcaseShape(zhRec[key], enRec[key], `${path}.${key}`);
    }
  }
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

test('Stage 1 EN locale unlocking: SUPPORTED_LOCALES, normalizeLocale, URL/hash params, navigator.languages, clean-routes, and safe fallback', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const cleanRoutes = await server.ssrLoadModule('/src/lib/clean-routes.ts');

  assert.deepEqual([...i18n.SUPPORTED_LOCALES], ['zh-CN', 'ja', 'en']);
  assert.deepEqual([...i18n.RESERVED_LOCALES], ['zh-TW']);

  assert.equal(i18n.normalizeLocale('en'), 'en');
  assert.equal(i18n.normalizeLocale('en-US'), 'en');
  assert.equal(i18n.normalizeLocale('en_GB'), 'en');
  assert.equal(i18n.normalizeLocale('EN-AU'), 'en');

  const memStorage = (val: string | null) => ({ getItem: () => val });
  assert.equal(i18n.resolveLocale({ search: '?lang=en', hash: '', storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '#field?lang=en', storage: memStorage('ja'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '#portal=tok123?lang=en', storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '#portal/demo?lang=en', storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage('en'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['en-US', 'ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ search: '', hash: '', storage: memStorage(null), languages: ['fr-FR', 'en-GB'] }), 'en');

  const mockDoc = { documentElement: { lang: 'zh-CN' } };
  i18n.applyDocumentLocale('en', mockDoc);
  assert.equal(mockDoc.documentElement.lang, 'en');

  const parsedJoin = cleanRoutes.parseCleanRoute('/join/team/c109', '?lang=en', '#code=secret42');
  assert.equal(parsedJoin?.kind, 'join');
  assert.equal(parsedJoin?.lang, 'en');
  assert.equal(
    cleanRoutes.buildDirectJoinPath({ scope: 'team', teamKey: 'c109', lang: 'en', redirect: 'field' }),
    '/join/team/c109?lang=en&redirect=field',
  );
  assert.equal(
    cleanRoutes.buildCleanWorkspacePath({ teamKey: 'c109', eventKey: 'winter', field: true, lang: 'en' }),
    '/c109/winter/field?lang=en',
  );

  // Deep links preserve ?lang=en without invalidating target parsing
  const eventMaps = await server.ssrLoadModule('/src/lib/event-maps.ts');
  const workspaceShell = await server.ssrLoadModule('/src/lib/workspace-shell.ts');
  const workspaceSelection = await server.ssrLoadModule('/src/lib/workspace-selection.ts');
  const u1 = '00000000-0000-4000-8000-000000000001';
  const u2 = '00000000-0000-4000-8000-000000000002';
  const u3 = '00000000-0000-4000-8000-000000000003';
  assert.deepEqual(eventMaps.eventFieldLocation(`#field/${u1}/${u2}/${u3}?lang=en`), { teamId: u1, eventId: u2, mapId: u3 });
  assert.equal(eventMaps.eventFieldLocation(`#field/${u1}/${u2}/${u3}?bogus=1`), null);
  assert.deepEqual(workspaceShell.parseTaskManagementLocation(`#task-management/${u1}/${u2}?tab=reconciliation&lang=en`), { teamId: u1, eventId: u2, tab: 'reconciliation' });
  assert.deepEqual(workspaceSelection.workspaceRoute(`#event/${u1}/${u2}?lang=en`), { teamId: u1, eventId: u2 });
  assert.deepEqual(workspaceSelection.workspaceRoute(`#team/${u1}?lang=en`), { teamId: u1, eventId: null });
  const uxLabI18n = await server.ssrLoadModule('/src/components/ux-lab/i18n.ts');
  assert.equal(uxLabI18n.getUxLabTranslator('en')('lab.badge'), 'UX Prototype Lab');

  // Fallback to zh-CN when en entry is missing or blank
  const zhBase = { hello: '你好，{name}', onlyZh: '兜底中文' } as const;
  const partialEn = { hello: 'Hello, {name}', onlyZh: '   ' };
  assert.equal(i18n.resolveMessage(zhBase, partialEn, 'hello', { name: 'Sokubuy' }), 'Hello, Sokubuy');
  assert.equal(i18n.resolveMessage(zhBase, partialEn, 'onlyZh'), '兜底中文');
});

test('Stage 1 EN glossary and LanguageSwitcher support trilingual zh-CN / ja / en cleanly', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const glossary = await server.ssrLoadModule('/src/i18n/glossary.ts');
  const { LanguageSwitcher } = await server.ssrLoadModule('/src/components/LanguageSwitcher.tsx');
  const { default: TranslationGlossaryPage } = await server.ssrLoadModule('/src/components/TranslationGlossaryPage.tsx');

  assert.ok(countLines('src/i18n/glossary.ts') <= 350, `glossary.ts must stay <= 350 lines (got ${countLines('src/i18n/glossary.ts')})`);
  assert.deepEqual(
    glossary.GLOSSARY_LANGUAGES.map((l: { code: string; active: boolean }) => [l.code, l.active]),
    [['zh-CN', true], ['ja', true], ['zh-TW', false], ['en', true]],
  );
  for (const entry of glossary.DOUJIN_GLOSSARY) {
    assert.ok(entry.translations?.en && entry.translations.en.trim().length > 0, `glossary entry ${entry.key} missing translations.en`);
    assert.ok(entry.usageNoteEn && entry.usageNoteEn.trim().length > 0, `glossary entry ${entry.key} missing usageNoteEn`);
  }

  try {
    i18n.setLocale('en');
    const fullHtml = renderToStaticMarkup(createElement(LanguageSwitcher, { compact: false }));
    assert.ok(fullHtml.includes('简体中文') && fullHtml.includes('日本語') && fullHtml.includes('English'));
    assert.ok(fullHtml.includes('Interface language'));
    assert.ok(fullHtml.includes('Open translation glossary'));

    const compactHtml = renderToStaticMarkup(createElement(LanguageSwitcher, { compact: true }));
    assert.ok(compactHtml.includes('中文') && compactHtml.includes('日本語') && compactHtml.includes('EN'));

    const glossaryHtml = renderToStaticMarkup(createElement(TranslationGlossaryPage, { onBack() {} }));
    assert.ok(glossaryHtml.includes('Translation Glossary'));
    assert.ok(glossaryHtml.includes('Circle Name') && glossaryHtml.includes('Passphrase') && glossaryHtml.includes('Reconciliation'));
    assert.equal(glossaryHtml.includes('undefined'), false);
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('Stage 1 EN full-app catalog parity across all 8 domains (login, showcase, portal, field, field-deep, maps, tasks, workspace)', async () => {
  const loginZhMod = await server.ssrLoadModule('/src/i18n/login-zh.ts');
  const loginJaMod = await server.ssrLoadModule('/src/i18n/login-ja.ts');
  const loginEnMod = await server.ssrLoadModule('/src/i18n/login-en.ts');
  assertCatalogParity('login', loginZhMod.loginZh, loginJaMod.loginJa, loginEnMod.loginEn);

  const showcaseZhMod = await server.ssrLoadModule('/src/i18n/showcase-zh.ts');
  const showcaseEnMod = await server.ssrLoadModule('/src/i18n/showcase-en.ts');
  const showcaseMod = await server.ssrLoadModule('/src/i18n/showcase.ts');
  assertShowcaseShape(showcaseZhMod.showcaseZh, showcaseEnMod.showcaseEn);
  assertShowcaseShape(showcaseZhMod.showcaseZh, showcaseMod.resolveShowcaseCopy('en'));

  const portalMod = await server.ssrLoadModule('/src/i18n/portal.ts');
  assertCatalogParity('portal', portalMod.portalZh, portalMod.portalJa, portalMod.portalEn);

  const fieldMod = await server.ssrLoadModule('/src/i18n/field.ts');
  assertCatalogParity('field', fieldMod.fieldZh, fieldMod.fieldJa, fieldMod.fieldEn);

  const fieldDeepMod = await server.ssrLoadModule('/src/i18n/field-deep.ts');
  assertCatalogParity('field-deep', fieldDeepMod.fieldDeepZh, fieldDeepMod.fieldDeepJa, fieldDeepMod.fieldDeepEn);

  const mapsMod = await server.ssrLoadModule('/src/i18n/maps.ts');
  assertCatalogParity('maps', mapsMod.mapsZh, mapsMod.mapsJa, mapsMod.mapsEn);

  const tasksMod = await server.ssrLoadModule('/src/i18n/tasks.ts');
  assertCatalogParity('tasks', tasksMod.tasksZh, tasksMod.tasksJa, tasksMod.tasksEn);

  const workspaceMod = await server.ssrLoadModule('/src/i18n/workspace-core.ts');
  assertCatalogParity('workspace', workspaceMod.workspaceZh, workspaceMod.workspaceJa, workspaceMod.workspaceEn);
});

test('Stage 1 EN SSR smoke across showcase, appearance switcher, priority picker, and formatters leaves zh-CN baseline untouched', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: PublicShowcasePages } = await server.ssrLoadModule('/src/components/PublicShowcasePages.tsx');
  const { AppearanceSwitcher } = await server.ssrLoadModule('/src/ui/AppearanceSwitcher.tsx');
  const { default: TaskPriorityPicker } = await server.ssrLoadModule('/src/components/TaskPriorityPicker.tsx');
  const fieldMoney = await server.ssrLoadModule('/src/lib/field-money.ts');
  const priority = await server.ssrLoadModule('/src/domain/priority.ts');
  const datetime = await server.ssrLoadModule('/src/lib/frosted-datetime-model.ts');
  const loginMod = await server.ssrLoadModule('/src/i18n/login.ts');

  try {
    i18n.setLocale('en');
    assert.equal(fieldMoney.fieldMoney(null, 'en'), 'Price TBD');
    assert.equal(fieldMoney.fieldMoney(null, 'zh-CN'), '待补价');
    assert.equal(priority.resolvePriorityLabel('must', { mode: 'five_tier', locale: 'en' }), 'Must');
    assert.deepEqual([...datetime.getCalendarWeekdayLabels('en')], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.equal(loginMod.getLoginTranslator('en')('brandTitle'), 'Sokubuy');
    assert.ok(loginMod.getLoginTranslator('en')('cardTitleLogin').length > 0);
    assert.notEqual(loginMod.getLoginTranslator('en')('cardTitleLogin'), loginMod.getLoginTranslator('zh-CN')('cardTitleLogin'));

    for (const section of ['overview', 'model', 'roadmap'] as const) {
      const html = renderToStaticMarkup(createElement(PublicShowcasePages, {
        section,
        appVersion: '0.6.0',
        onNavigate() {},
      }));
      assert.equal(html.includes('undefined'), false, `PublicShowcasePages(${section}, en) rendered undefined`);
      assert.ok(html.length > 500, `PublicShowcasePages(${section}, en) unexpectedly short`);
    }

    const appearHtml = renderToStaticMarkup(createElement(AppearanceSwitcher, { variant: 'panel' }));
    assert.ok(appearHtml.includes('Appearance') && appearHtml.includes('Theme Color') && appearHtml.includes('Color Mode'));

    const prioHtml = renderToStaticMarkup(createElement(TaskPriorityPicker, {
      mode: 'five_tier',
      value: 'must',
      onChange() {},
    }));
    assert.ok(prioHtml.includes('Priority') && prioHtml.includes('Must') && prioHtml.includes('Optional'));
  } finally {
    i18n.setLocale('zh-CN');
  }
});
