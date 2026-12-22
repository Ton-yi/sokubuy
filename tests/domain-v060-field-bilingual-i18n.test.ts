import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { Share2, Trash2 } from 'lucide-react';
import { DOUJIN_GLOSSARY } from '../src/i18n/glossary.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import type { FieldSavedRoute } from '../src/lib/field-route-library.ts';
import type { LiveTeammateMapEntry } from '../src/lib/field-live-presence.ts';
import { defaultFieldPreferences } from '../src/lib/field-preferences.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { summarizeFieldMaps, summarizeFieldRoutes } from '../src/lib/field-menu-progress.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const RAW_KEY_LEAK_RE = /\b(?:field|fieldCore|fieldPanels|fieldSettings|portal|login|showcase)\.[a-z0-9_.-]+\b/i;

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'field-i18n-ssr-open-menus',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldPurchaseFilterMenu.tsx') || id.endsWith('/FieldMapNavMenu.tsx')) {
          return code.replace('const [open, setOpen] = useState(false)', 'const [open, setOpen] = useState(true)');
        }
        if (id.endsWith('/FieldNavDialog.tsx')) {
          return 'export default function Dialog({ children }) { return children; }';
        }
      },
    }],
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Field i18n catalog parity, placeholders, fallback & <= 350 line guard
 * ============================================================================ */

test('field i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const fieldI18n = await server.ssrLoadModule('/src/i18n/field.ts');
  const zh: Record<string, string> = fieldI18n.fieldZh;
  const ja: Record<string, string> = fieldI18n.fieldJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 160, `expected comprehensive #field catalog (>= 160 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in fieldJa: ${missingInJa.join(', ')}`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in fieldJa: ${extraInJa.join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `fieldZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `fieldJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `fieldZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `fieldJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('field translator resolves both locales and falls back automatically to zh-CN when ja override is missing or blank', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const fieldI18n = await server.ssrLoadModule('/src/i18n/field.ts');

  const tZh = fieldI18n.getFieldTranslator('zh-CN');
  const tJa = fieldI18n.getFieldTranslator('ja');
  const sampleKey = Object.keys(fieldI18n.fieldZh)[0]!;

  assert.equal(typeof tZh(sampleKey), 'string');
  assert.equal(typeof tJa(sampleKey), 'string');
  assert.ok(tZh(sampleKey).trim().length > 0);
  assert.ok(tJa(sampleKey).trim().length > 0);

  const miniZh = {
    remaining: '剩 {count} 个摊位',
    blankFallback: '中文兜底提示',
    missingFallback: '缺失键兜底',
  } as const;
  const partialJa = {
    remaining: '残り {count} スペース',
    blankFallback: '   ',
  };
  const scoped = i18n.createScopedTranslator(miniZh, { ja: partialJa });
  const tMiniJa = scoped('ja');
  assert.equal(tMiniJa('remaining', { count: 4 }), '残り 4 スペース');
  assert.equal(tMiniJa('blankFallback'), '中文兜底提示');
  assert.equal(tMiniJa('missingFallback'), '缺失键兜底');
  assert.equal(i18n.resolveMessage(miniZh, undefined, 'missingFallback'), '缺失键兜底');
});

test('every src/i18n/field*.ts file is <= 350 lines and NEVER statically imports glossary.ts', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n/ directory must exist');

  const fieldFiles = readdirSync(i18nDir)
    .filter(file => /^field(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(fieldFiles.includes('field.ts'), 'src/i18n/field.ts must exist');
  assert.ok(fieldFiles.some(file => /-zh\.ts$/.test(file)), 'expected split field-*-zh.ts catalog files');
  assert.ok(fieldFiles.some(file => /-ja\.ts$/.test(file)), 'expected split field-*-ja.ts catalog files');

  for (const file of fieldFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }

  // Runtime #field components must never statically import glossary.ts either
  const runtimeFiles = [
    'src/components/LiveFieldPage.tsx',
    'src/components/FieldNavDialog.tsx',
    'src/components/FieldMapNavMenu.tsx',
    'src/components/FieldPurchaseFilterMenu.tsx',
    'src/components/FieldPurchaseEditor.tsx',
    'src/components/FieldDetailHeader.tsx',
    'src/components/FieldSettingsPanel.tsx',
    ...readdirSync(new URL('src/components/live-field/', root))
      .filter(f => /\.[jt]sx?$/.test(f))
      .map(f => `src/components/live-field/${f}`),
  ];
  for (const rel of runtimeFiles) {
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }
});

test('fieldJa aligns with glossary.ts authentic Japanese doujin event terminology', async () => {
  const fieldI18n = await server.ssrLoadModule('/src/i18n/field.ts');
  const allJaText = Object.values(fieldI18n.fieldJa as Record<string, string>).join('\n');

  // Verify against DOUJIN_GLOSSARY baseline + required #field live-running terms
  assert.ok(DOUJIN_GLOSSARY.length >= 20, 'glossary reference must be available');
  const requiredTerms = [
    'マップ',
    '照合',
    'チャット',
    'スペース',
    'お品書き',
    '購入済',
    '一部購入',
    '完売',
    '後回し',
    'サイン待機',
    'ルート',
    '一時追加',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `fieldJa missing authentic doujin event term: ${term}`);
  }
  assert.ok(
    allJaText.includes('ホール') && allJaText.includes('頒布物') && allJaText.includes('精算'),
    'fieldJa must also align with ホール / 頒布物 / 精算 terminology',
  );
  // Must NOT use corporate-expo "ブース" instead of doujin "スペース"
  assert.equal(allJaText.includes('ブース'), false, 'fieldJa must use スペース instead of corporate term ブース');
});

/* ============================================================================
 * 2. #field?lang=ja URL resolution & localStorage + URL sync
 * ============================================================================ */

test('resolveLocale parses #field?lang=ja and setLocale persists to sokubuy.locale.v1 and updates ?lang=', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const memStorage = (val: string | null) => ({ getItem: () => val });

  assert.equal(
    i18n.resolveLocale({ search: '', hash: '#field?lang=ja', storage: memStorage('zh-CN'), languages: ['zh-CN'] }),
    'ja',
  );
  assert.equal(
    i18n.resolveLocale({ search: '', hash: '#field/team/event/map?lang=ja', storage: memStorage('zh-CN'), languages: ['zh-CN'] }),
    'ja',
  );
  assert.equal(
    i18n.resolveLocale({ search: '', hash: '#field?lang=zh-CN', storage: memStorage('ja'), languages: ['ja-JP'] }),
    'zh-CN',
  );

  // Verify setLocale writes localStorage key sokubuy.locale.v1 and rewrites ?lang= in hash
  const saved = new Map<string, string>();
  let replacedUrl = '';
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const mockDoc = { documentElement: { lang: 'zh-CN' } };
  (globalThis as { window?: unknown }).window = {
    location: {
      href: 'https://s.bbeday.cc/#field?lang=zh-CN',
      search: '',
      hash: '#field?lang=zh-CN',
    },
    localStorage: {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => { saved.set(k, v); },
    },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => { replacedUrl = url; },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as { document?: unknown }).document = mockDoc;
  try {
    i18n.setLocale('ja');
    assert.equal(saved.get(i18n.LOCALE_STORAGE_KEY), 'ja');
    assert.equal(mockDoc.documentElement.lang, 'ja');
    assert.equal(replacedUrl, '/#field?lang=ja');

    i18n.setLocale('zh-CN');
    assert.equal(saved.get(i18n.LOCALE_STORAGE_KEY), 'zh-CN');
    assert.equal(mockDoc.documentElement.lang, 'zh-CN');
    assert.equal(replacedUrl, '/#field?lang=zh-CN');
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocument;
  }
});

/* ============================================================================
 * 3. Wiring & line-budget invariants
 * ============================================================================ */

test('core #field components wire src/i18n/field.ts and respect LiveFieldPage < 1200 & live-field <= 500 line limits', () => {
  const wiredFiles = [
    'src/components/LiveFieldPage.tsx',
    'src/components/live-field/FieldWorkspace.tsx',
    'src/components/live-field/FieldSheet.tsx',
    'src/components/live-field/fieldMenus.tsx',
    'src/components/live-field/fieldPageShared.tsx',
    'src/components/FieldMapNavMenu.tsx',
    'src/components/FieldPurchaseFilterMenu.tsx',
    'src/components/FieldPurchaseEditor.tsx',
    'src/components/FieldDetailHeader.tsx',
    'src/components/FieldSettingsPanel.tsx',
  ];
  for (const rel of wiredFiles) {
    const src = readSource(rel);
    assert.match(src, /i18n\/field\.ts/, `${rel} must import from src/i18n/field.ts`);
  }

  // Size guards inherited from milestone slicing rules
  assert.ok(countLines('src/components/LiveFieldPage.tsx') < 1200, 'LiveFieldPage.tsx must stay < 1200 lines');
  for (const file of readdirSync(new URL('src/components/live-field/', root)).filter(f => /\.[jt]sx?$/.test(f))) {
    const rel = `src/components/live-field/${file}`;
    assert.ok(countLines(rel) <= 500, `${rel} must stay <= 500 lines (got ${countLines(rel)})`);
  }
});

/* ============================================================================
 * 4. Bilingual SSR rendering + raw user-entered data integrity red line
 * ============================================================================ */

test('FieldSettingsPanel renders 中/日 language switcher and localizes sections, drill rows, quick-adjust, offline card, and subpage title', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: FieldSettingsPanel } = await server.ssrLoadModule('/src/components/FieldSettingsPanel.tsx') as
    typeof import('../src/components/FieldSettingsPanel.tsx');

  const baseProps = {
    preferences: defaultFieldPreferences(),
    onChange() {},
    routeArrowStyle: { ...defaultFieldRouteArrowStyle },
    onRouteArrowStyleChange() {},
    client: null as never,
    userId: '00000000-0000-4000-8000-000000000001',
    markCommands: {
      snapshot: { personal: { items: [] }, shared: { items: [] }, canManage: false },
      commands: [],
      loading: false,
      saving: false,
      error: '',
      refresh: async () => {},
      save: async () => {},
    } as never,
    imagePreload: {
      status: 'idle',
      total: 0,
      done: 0,
      failed: 0,
      savedBytes: 0,
      start: () => {},
      cancel: () => {},
    } as never,
    subpage: null as null | 'map-display',
    onSubpageChange() {},
    markExitGuardRef: { current: null },
    online: false,
  };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(FieldSettingsPanel, baseProps));
      const subHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...baseProps, subpage: 'map-display' }));

      // Language switcher present in both locales
      assert.ok(html.includes('简体中文') && html.includes('日本語'), `FieldSettingsPanel (${locale}) must render 简体中文 / 日本語 switcher`);
      assert.ok(html.includes('语言 / 言語'), `FieldSettingsPanel (${locale}) must label language switcher as 语言 / 言語`);
      assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
      assert.doesNotMatch(subHtml, RAW_KEY_LEAK_RE);
      assert.equal(html.includes('undefined'), false);
      assert.equal(subHtml.includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(html, /オフライン/);
        assert.match(html, /マップ/);
        assert.match(html, /後回し/);
        assert.match(html, /ルート/);
        assert.doesNotMatch(html, /网络已断开|常用与导航|任务与列表|地图与标记|通知与数据|购买记录同步间隔/);
        assert.match(subHtml, /マップ表示/);
        assert.doesNotMatch(subHtml, />地图显示与手势</);
      } else {
        assert.match(html, /网络已断开/);
        assert.match(html, /常用与导航/);
        assert.match(html, /任务与列表/);
        assert.match(html, /地图与标记/);
        assert.match(html, /通知与数据/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('FieldPurchaseFilterMenu, FieldDetailHeader, FieldMapNavMenu, FieldPurchaseEditor, and NavigationButton localize cleanly and preserve raw user data verbatim', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: FieldPurchaseFilterMenu } = await server.ssrLoadModule('/src/components/FieldPurchaseFilterMenu.tsx') as
    typeof import('../src/components/FieldPurchaseFilterMenu.tsx');
  const { FieldDetailHeader } = await server.ssrLoadModule('/src/components/FieldDetailHeader.tsx') as
    typeof import('../src/components/FieldDetailHeader.tsx');
  const { default: FieldMapNavMenu } = await server.ssrLoadModule('/src/components/FieldMapNavMenu.tsx') as
    typeof import('../src/components/FieldMapNavMenu.tsx');
  const { default: FieldPurchaseEditor, FieldPartialCompletion, FieldTaskAssignment } = await server.ssrLoadModule('/src/components/FieldPurchaseEditor.tsx') as
    typeof import('../src/components/FieldPurchaseEditor.tsx');
  const { NavigationButton } = await server.ssrLoadModule('/src/components/live-field/fieldPageShared.tsx') as
    typeof import('../src/components/live-field/fieldPageShared.tsx');

  // Raw user-entered strings that MUST NEVER be translated or mutated
  const RAW_CIRCLE = '星屑工房_RAWサークル';
  const RAW_ITEM = '限定新刊セット（直筆色紙付き）';
  const RAW_ROUTE = '朝イチ壁サークル直行ルート_RAW';
  const RAW_MAP_NAME = '東1-3ホール配置図_RAW';
  const RAW_HALL = '東1ホール_RAW';
  const RAW_VENUE = '東京ビッグサイト_RAW';
  const RAW_TEAMMATE = '佐藤花子_RAW';
  const RAW_NOTE = '折れ注意・特典袋優先_RAW';

  const now = Date.parse('2026-12-30T02:00:00.000Z');
  const maps = [
    {
      id: 'm1',
      name: RAW_MAP_NAME,
      event_day: '2026-12-30',
      published_booth_count: 320,
      hall: { id: 'h1', name: RAW_HALL, venue: { id: 'v1', name: RAW_VENUE } },
    },
  ] as unknown as EventMapRow[];

  const sampleTask: CloudDemandTask = {
    taskId: 't-1',
    taskVersion: '1',
    requestId: 'req-1',
    eventBoothId: 'b-1',
    eventMapId: 'm1',
    boothIsMapped: true,
    eventDay: '2026-12-30',
    venueName: RAW_VENUE,
    hallName: RAW_HALL,
    boothCode: 'A-01a',
    boothName: RAW_CIRCLE,
    customerName: '依頼者A',
    itemName: RAW_ITEM,
    quantityRequested: 3,
    unitLabel: '冊',
    referenceUnitPriceMinor: 1000,
    maxUnitPriceMinor: 1500,
    priority: 'high',
    note: RAW_NOTE,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
  } as unknown as CloudDemandTask;

  const sampleState: FieldTaskState = {
    taskId: 't-1',
    version: '1',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    assigneeIds: ['u-2'],
  };

  const routes: FieldSavedRoute[] = [
    {
      id: 'r1',
      mapId: 'm1',
      name: RAW_ROUTE,
      visibility: 'shared',
      stops: [{ mapId: 'm1', boothId: 'b-1', boothCode: 'A-01a', visited: false }],
    } as FieldSavedRoute,
  ];

  const statesMap = new Map<string, FieldTaskState>([['t-1', sampleState]]);
  const mapProgress = summarizeFieldMaps({ maps, rows: [sampleTask], states: statesMap });
  const routeProgress = summarizeFieldRoutes({ routes, rows: [sampleTask], states: statesMap });
  const mapTeammates = new Map<string, readonly LiveTeammateMapEntry[]>([[
    'm1',
    [{
      userId: 'u-2',
      displayName: RAW_TEAMMATE,
      initial: '佐',
      hue: 120,
      mapId: 'm1',
      boothCode: 'A-01a',
      atMs: now - 35_000,
    }],
  ]]);

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      // 1. FieldPurchaseFilterMenu
      const filterHtml = renderToStaticMarkup(createElement(FieldPurchaseFilterMenu, {
        label: '筛选待办',
        statusFilter: { pending: 'include' },
        onToggleStatus() {},
        onClearStatus() {},
        mine: { active: false, toggle() {} },
        deferred: [
          { kind: 'general', icon: 'clock', active: false, count: 2, dueCount: 1, onToggle() {} },
          { kind: 'signing', icon: 'pen', active: false, count: 1, dueCount: 0, onToggle() {} },
        ],
        sort: {
          incompleteFirst: true,
          onToggleIncompleteFirst() {},
          prioritySort: 'desc',
          onCyclePrioritySort() {},
          routes: [{ id: 'r1', name: RAW_ROUTE, stopCount: 1 }],
          activeRouteId: 'r1',
          appliedRouteId: 'r1',
          onSelectRoute() {},
        },
        children: () => null,
      }));
      assert.ok(filterHtml.includes(RAW_ROUTE), `FieldPurchaseFilterMenu (${locale}) must preserve raw route name`);
      assert.doesNotMatch(filterHtml, RAW_KEY_LEAK_RE);
      assert.equal(filterHtml.includes('undefined'), false);

      // 2. FieldDetailHeader
      const headerHtml = renderToStaticMarkup(createElement(FieldDetailHeader, {
        title: `A-01a · ${RAW_CIRCLE}`,
        titleId: 'detail-title',
        subtitle: `${RAW_HALL} · 依頼者A`,
        titleCode: 'A-01a',
        titleCircleName: RAW_CIRCLE,
        anchorMenu: false,
        onLocateBooth() {},
        onClose() {},
        closeLabel: locale === 'ja' ? '閉じる' : '关闭',
        actions: [
          { label: locale === 'ja' ? 'チャットに共有' : '分享到聊天', icon: Share2, onSelect() {} },
          { label: locale === 'ja' ? 'このスペースを削除' : '删除该摊位', confirmLabel: locale === 'ja' ? '削除を確定' : '确认删除', tone: 'danger', icon: Trash2, onSelect() {} },
        ],
      }));
      assert.ok(headerHtml.includes(RAW_CIRCLE), `FieldDetailHeader (${locale}) must preserve raw circle name`);
      assert.ok(headerHtml.includes('A-01a'), `FieldDetailHeader (${locale}) must preserve booth code`);
      assert.doesNotMatch(headerHtml, RAW_KEY_LEAK_RE);

      // 3. FieldMapNavMenu
      const mapNavHtml = renderToStaticMarkup(createElement(FieldMapNavMenu, {
        maps,
        selectedMapId: 'm1',
        selectedDay: '2026-12-30',
        eventDays: ['2026-12-30'],
        routes,
        currentRouteId: 'r1',
        activeRoute: { name: RAW_ROUTE, practice: false, onStop() {} },
        mapProgress,
        routeProgress,
        mapTeammates,
        nowMs: now,
        onMapChange() {},
        onRouteSelect() {},
        onRouteAdd() {},
        onRouteEdit() {},
        onRouteDuplicate() {},
        children: () => null,
      }));
      assert.ok(mapNavHtml.includes(RAW_MAP_NAME), `FieldMapNavMenu (${locale}) must preserve raw map name`);
      assert.ok(mapNavHtml.includes(RAW_HALL), `FieldMapNavMenu (${locale}) must preserve raw hall name`);
      assert.ok(mapNavHtml.includes(RAW_VENUE), `FieldMapNavMenu (${locale}) must preserve raw venue name`);
      assert.ok(mapNavHtml.includes(RAW_ROUTE), `FieldMapNavMenu (${locale}) must preserve raw route name`);
      assert.ok(mapNavHtml.includes(RAW_TEAMMATE), `FieldMapNavMenu (${locale}) must preserve raw teammate name`);
      assert.doesNotMatch(mapNavHtml, RAW_KEY_LEAK_RE);
      assert.equal(mapNavHtml.includes('undefined'), false);

      // 4. FieldPurchaseEditor + FieldPartialCompletion + FieldTaskAssignment
      const editorHtml = renderToStaticMarkup(createElement(FieldPurchaseEditor, {
        task: sampleTask,
        state: sampleState,
        intent: 'detail',
        canEdit: true,
        busy: false,
        onSave() {},
      }));
      const partialHtml = renderToStaticMarkup(createElement(FieldPartialCompletion, {
        task: sampleTask,
        state: sampleState,
        busy: false,
        onSave() {},
      }));
      const assignHtml = renderToStaticMarkup(createElement(FieldTaskAssignment, {
        state: sampleState,
        members: [
          { id: 'u-1', name: '自分_RAW' },
          { id: 'u-2', name: RAW_TEAMMATE },
        ],
        currentUserId: 'u-1',
        busy: false,
        onSave() {},
      }));
      assert.ok(assignHtml.includes(RAW_TEAMMATE), `FieldTaskAssignment (${locale}) must preserve raw member name`);
      assert.doesNotMatch(editorHtml, RAW_KEY_LEAK_RE);
      assert.doesNotMatch(partialHtml, RAW_KEY_LEAK_RE);
      assert.doesNotMatch(assignHtml, RAW_KEY_LEAK_RE);

      // 5. Bottom 4 NavigationButtons (+ deferred label)
      const navHtml = (['map', 'tasks', 'differences', 'chat'] as const)
        .map(tab => renderToStaticMarkup(createElement(NavigationButton, {
          tab, current: tab === 'tasks', deferred: false, onSelect() {}, onDeferred() {},
        })))
        .join('\n');
      const deferredNavHtml = renderToStaticMarkup(createElement(NavigationButton, {
        tab: 'tasks', current: true, deferred: true, onSelect() {}, onDeferred() {},
      }));

      if (locale === 'ja') {
        // Filter menu Japanese copy
        assert.match(filterHtml, /絞り込み|並び替え/);
        assert.match(filterHtml, /購入済/);
        assert.match(filterHtml, /一部購入/);
        assert.match(filterHtml, /完売/);
        assert.match(filterHtml, /後回し/);
        assert.match(filterHtml, /サイン待機/);
        assert.doesNotMatch(filterHtml, /筛选与排序|购买状态|指派给我|区分完成与否/);

        // Detail header Japanese copy
        assert.match(headerHtml, /マップ/);
        assert.doesNotMatch(headerHtml, /在地图定位|更多操作/);

        // Map nav menu Japanese copy
        assert.match(mapNavHtml, /マップ/);
        assert.match(mapNavHtml, /ルート/);
        assert.match(mapNavHtml, /スペース/);
        assert.doesNotMatch(mapNavHtml, /选取地图与路线|添加路线|结束路线|剩 1\/1 摊/);

        // Purchase editor & assignment Japanese copy
        assert.match(editorHtml, /購入|数量|単価|金額|保存/);
        assert.doesNotMatch(editorHtml, /实际数量|实际单价（日元）|保存现场记录/);
        assert.match(partialHtml, /一部購入|購入/);
        assert.doesNotMatch(partialHtml, /实际买到的数量|少货并完成/);
        assert.match(assignHtml, /担当/);
        assert.doesNotMatch(assignHtml, /指派给自己|清空指派|保存指派/);

        // Bottom 4 tabs Japanese copy
        assert.match(navHtml, /マップ/);
        assert.match(navHtml, /照合/);
        assert.match(navHtml, /チャット/);
        assert.match(deferredNavHtml, /後回し/);
        assert.doesNotMatch(navHtml, />地图<|>待办<|>对照<|>聊天</);
      } else {
        assert.match(filterHtml, /筛选与排序/);
        assert.match(filterHtml, /指派给我/);
        assert.match(headerHtml, /在地图定位/);
        assert.match(headerHtml, /更多操作/);
        assert.match(mapNavHtml, /选取地图与路线/);
        assert.match(mapNavHtml, /剩 1\/1 摊/);
        assert.match(editorHtml, /实际数量/);
        assert.match(editorHtml, /保存现场记录/);
        assert.match(assignHtml, /指派给自己/);
        assert.match(navHtml, />地图</);
        assert.match(navHtml, />待办</);
        assert.match(navHtml, />对照</);
        assert.match(navHtml, />聊天</);
        assert.match(deferredNavHtml, />滞后</);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('getFieldTranslator returns referentially stable translators per locale and fieldDataRefresh avoids refresh-loop dep on t', async () => {
  const fieldI18n = await server.ssrLoadModule('/src/i18n/field.ts');
  assert.strictEqual(fieldI18n.getFieldTranslator('ja'), fieldI18n.getFieldTranslator('ja'));
  assert.strictEqual(fieldI18n.getFieldTranslator('zh-CN'), fieldI18n.getFieldTranslator('zh-CN'));
  assert.notStrictEqual(fieldI18n.getFieldTranslator('ja'), fieldI18n.getFieldTranslator('zh-CN'));

  const refreshSource = readSource('src/components/live-field/fieldDataRefresh.tsx');
  assert.match(refreshSource, /const tRef = useRef\(t\);/);
  assert.match(refreshSource, /\[client, teamId, eventId, userId, handleAccessLost\]\);/);
});
