import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { DOUJIN_GLOSSARY } from '../src/i18n/glossary.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import { defaultFieldPreferences } from '../src/lib/field-preferences.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { summarizeFieldBoothTodos } from '../src/lib/field-booth-todos.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const RAW_KEY_LEAK_RE = /\b(?:fieldDeep|fieldCore|fieldPanels|fieldSettings|cardImg|boothProducts|chatRoomMeta|roomMgr|routeEd|tempItem|viewerMenu|setDeferral|setPres|setCard|enumAction)\w*\.[a-z0-9_.-]+\b/i;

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
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Catalog parity, placeholders, fallback, line limits & glossary isolation
 * ============================================================================ */

test('field-deep i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const mod = await server.ssrLoadModule('/src/i18n/field-deep.ts');
  const zh: Record<string, string> = mod.fieldDeepZh;
  const ja: Record<string, string> = mod.fieldDeepJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 500, `expected comprehensive field-deep catalog (>= 500 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in fieldDeepJa: ${missingInJa.slice(0, 20).join(', ')}`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in fieldDeepJa: ${extraInJa.slice(0, 20).join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `fieldDeepZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `fieldDeepJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `fieldDeepZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `fieldDeepJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('getFieldDeepTranslator returns referentially stable translators and falls back cleanly to zh-CN', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const mod = await server.ssrLoadModule('/src/i18n/field-deep.ts');

  const tZh = mod.getFieldDeepTranslator('zh-CN');
  const tJa = mod.getFieldDeepTranslator('ja');
  assert.strictEqual(tZh, mod.getFieldDeepTranslator('zh-CN'));
  assert.strictEqual(tJa, mod.getFieldDeepTranslator('ja'));
  assert.notStrictEqual(tZh, tJa);

  const sampleKey = Object.keys(mod.fieldDeepZh)[0]!;
  assert.ok(tZh(sampleKey).trim().length > 0);
  assert.ok(tJa(sampleKey).trim().length > 0);

  const miniZh = { ok: '确认', blank: '中文兜底', missing: '缺失兜底' } as const;
  const miniJa = { ok: '確定', blank: '   ' };
  const scoped = i18n.createScopedTranslator(miniZh, { ja: miniJa });
  assert.equal(scoped('ja')('ok'), '確定');
  assert.equal(scoped('ja')('blank'), '中文兜底');
  assert.equal(scoped('ja')('missing'), '缺失兜底');
});

test('every src/i18n/field-deep*.ts file is <= 350 lines, never imports glossary.ts, and guarded components stay within limits', () => {
  const i18nDir = new URL('src/i18n/', root);
  const deepFiles = readdirSync(i18nDir)
    .filter(file => /^field-deep(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(deepFiles.includes('field-deep.ts'), 'src/i18n/field-deep.ts must exist');
  assert.ok(deepFiles.some(file => /-zh\.ts$/.test(file)), 'expected split field-deep-*-zh.ts catalog files');
  assert.ok(deepFiles.some(file => /-ja\.ts$/.test(file)), 'expected split field-deep-*-ja.ts catalog files');

  for (const file of deepFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }

  // Guarded component line limits
  assert.ok(countLines('src/components/FieldSettingsTeammatePresenceSubpage.tsx') <= 400,
    `FieldSettingsTeammatePresenceSubpage.tsx must stay <= 400 lines (got ${countLines('src/components/FieldSettingsTeammatePresenceSubpage.tsx')})`);
  assert.ok(countLines('src/components/FieldTempBoothPicker.tsx') <= 350,
    `FieldTempBoothPicker.tsx must stay <= 350 lines (got ${countLines('src/components/FieldTempBoothPicker.tsx')})`);
  assert.ok(countLines('src/components/FieldThumbnailHoverPreview.tsx') <= 300,
    `FieldThumbnailHoverPreview.tsx must stay <= 300 lines (got ${countLines('src/components/FieldThumbnailHoverPreview.tsx')})`);
  assert.ok(countLines('src/components/FieldImageViewer.tsx') <= 360,
    `FieldImageViewer.tsx must stay <= 360 lines (got ${countLines('src/components/FieldImageViewer.tsx')})`);

  // Page entrypoints must NEVER import showcase / login / glossary corpora
  for (const rel of ['src/components/FieldPage.tsx', 'src/components/EventFieldPage.tsx']) {
    const src = readSource(rel);
    assert.doesNotMatch(src, /i18n\/(?:showcase|login|glossary)/, `${rel} must not pull portal/glossary corpus into #field`);
  }
});

test('fieldDeepJa aligns with authentic Japanese doujin event glossary and never uses corporate ブース', async () => {
  const mod = await server.ssrLoadModule('/src/i18n/field-deep.ts');
  const allJaText = Object.values(mod.fieldDeepJa as Record<string, string>).join('\n');

  assert.ok(DOUJIN_GLOSSARY.length >= 20, 'glossary reference must be available');
  const requiredTerms = [
    'スペース',
    'サークル',
    'お品書き',
    '頒布物',
    '完売',
    '後回し',
    'サイン待機',
    'ルート',
    '一時追加',
    '配置番号',
    'ホール',
    '精算',
    '再訪',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `fieldDeepJa missing authentic doujin event term: ${term}`);
  }
  assert.equal(allJaText.includes('ブース'), false, 'fieldDeepJa must use スペース instead of corporate term ブース');
});

/* ============================================================================
 * 2. Bilingual SSR rendering across representative field-deep components
 * ============================================================================ */

test('FieldSettingsExtraSubpages, FieldSettingsTeammatePresenceSubpage, FieldSettingsMapSubpages, and FieldSettingsTaskCardSubpage localize cleanly', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { DeferralSubpage, NavDeviceSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsExtraSubpages.tsx') as
    typeof import('../src/components/FieldSettingsExtraSubpages.tsx');
  const { TeammatePresenceSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsTeammatePresenceSubpage.tsx') as
    typeof import('../src/components/FieldSettingsTeammatePresenceSubpage.tsx');
  const { MapDisplaySubpage, MapHighlightsSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsMapSubpages.tsx') as
    typeof import('../src/components/FieldSettingsMapSubpages.tsx');
  const { TaskCardSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsTaskCardSubpage.tsx') as
    typeof import('../src/components/FieldSettingsTaskCardSubpage.tsx');

  const prefs = defaultFieldPreferences();
  prefs.deferral.dualEnabled = true;
  const baseProps = {
    preferences: prefs,
    onChange() {},
    routeArrowStyle: { ...defaultFieldRouteArrowStyle },
    onRouteArrowStyleChange() {},
    client: null as never,
    userId: '00000000-0000-4000-8000-000000000001',
    markCommands: {
      snapshot: { personal: { items: [], revision: 0 }, shared: { items: [], revision: 0 }, canManage: false },
      commands: [],
      loading: false,
      saving: false,
      error: '',
      refresh: async () => {},
      save: async () => {},
    } as never,
    imagePreload: { current: undefined, summary: undefined, start() {}, stop() {}, refreshSummary() {} } as never,
    subpage: null,
    onSubpageChange() {},
    markExitGuardRef: { current: null },
  };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const deferralProps = {
        ...baseProps,
        eventDeferral: {
          mode: 'dual' as const,
          lists: [
            { id: 'general', name: '', icon: 'clock' as const, color: 'amber' as const, builtIn: true },
            { id: 'signing', name: '', icon: 'pen' as const, color: 'violet' as const, builtIn: true },
          ],
          activeCounts: new Map<string, number>(),
          canManage: true,
          syncStatus: 'idle' as const,
          syncError: null,
          onSavePatch: async () => {},
        },
      };
      const deferralHtml = renderToStaticMarkup(createElement(DeferralSubpage, deferralProps));
      const navHtml = renderToStaticMarkup(createElement(NavDeviceSubpage, deferralProps));
      const presHtml = renderToStaticMarkup(createElement(TeammatePresenceSubpage, baseProps));
      const mapHtml = renderToStaticMarkup(createElement(MapDisplaySubpage, baseProps));
      const hlHtml = renderToStaticMarkup(createElement(MapHighlightsSubpage, baseProps));
      const cardHtml = renderToStaticMarkup(createElement(TaskCardSubpage, baseProps));

      for (const html of [deferralHtml, navHtml, presHtml, mapHtml, hlHtml, cardHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(deferralHtml, /後回し/);
        assert.match(deferralHtml, /サイン/);
        assert.doesNotMatch(deferralHtml, /启用滞后|双滞后|多滞后/);
        assert.match(navHtml, /下部|回転/);
        assert.doesNotMatch(navHtml, /底部菜单|旋转设备时切换地图和待办|长按「待办」进入/);
        assert.match(presHtml, /メンバー位置アイコン|表示/);
        assert.doesNotMatch(presHtml, /在地图上显示队友位置图标|渐隐与失效|失效时间/);
        assert.match(mapHtml, /マップ|スペース/);
        assert.doesNotMatch(mapHtml, /地图显示|浮动按钮位置|摊位格子操作/);
        assert.match(hlHtml, /ハイライト/);
        assert.doesNotMatch(hlHtml, /高亮颜色与优先级|即时效果预览/);
        assert.match(cardHtml, /カード|スワイプ|プレビュー/);
        assert.doesNotMatch(cardHtml, /快捷方案|卡片高度|勾选框位置/);
      } else {
        assert.ok(deferralHtml.includes('启用滞后'));
        assert.ok(deferralHtml.includes('双滞后'));
        assert.ok(deferralHtml.includes('添加列表'));
        assert.ok(navHtml.includes('底部菜单'));
        assert.ok(navHtml.includes('编辑'));
        assert.ok(presHtml.includes('在地图上显示队友位置图标'));
        assert.ok(mapHtml.includes('地图显示'));
        assert.ok(hlHtml.includes('高亮颜色与优先级'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('FieldDeferral, FieldMarkPanel, FieldBoothDetailSections, LiveFieldTaskCard, and FieldEventMenu localize and preserve raw user data verbatim', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: FieldDeferral } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx') as
    typeof import('../src/components/FieldDeferral.tsx');
  const { default: FieldMarkPanel } = await server.ssrLoadModule('/src/components/FieldMarkPanel.tsx') as
    typeof import('../src/components/FieldMarkPanel.tsx');
  const { FieldBoothProducts, FieldBoothNotes } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as
    typeof import('../src/components/FieldBoothDetailSections.tsx');
  const { default: LiveFieldTaskCard } = await server.ssrLoadModule('/src/components/LiveFieldTaskCard.tsx') as
    typeof import('../src/components/LiveFieldTaskCard.tsx');
  const { default: FieldEventMenu } = await server.ssrLoadModule('/src/components/FieldEventMenu.tsx') as
    typeof import('../src/components/FieldEventMenu.tsx');

  const RAW_CIRCLE = '月見工房_RAWサークル';
  const RAW_ITEM = '限定新刊セット_RAW';
  const RAW_NOTE = '折れ注意・特典袋優先_RAW';
  const RAW_HALL = '東1ホール_RAW';
  const RAW_CMD = '列最後尾_RAW';
  const RAW_EVENT = '冬コミC109_RAW';
  const RAW_CUSTOMER = '依頼者A_RAW';

  const task: CloudDemandTask = {
    taskId: 't-1',
    taskVersion: '1',
    requestId: 'req-1',
    eventBoothId: 'b-1',
    eventMapId: 'm-1',
    boothIsMapped: true,
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: RAW_HALL,
    boothCode: 'A-01a',
    boothName: RAW_CIRCLE,
    customerRef: 'cust-1',
    customerName: RAW_CUSTOMER,
    itemName: RAW_ITEM,
    quantityRequested: 2,
    unitLabel: '冊',
    referenceUnitPriceMinor: 1000,
    maxUnitPriceMinor: 1500,
    priority: 'high',
    note: RAW_NOTE,
    boothTaskNote: { text: RAW_NOTE, images: [] },
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
  } as unknown as CloudDemandTask;

  const summary = summarizeFieldBoothTodos([task]);
  const scope = { client: {} as never, teamId: 'team-1', eventId: 'event-1', userId: 'u-1' };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const deferHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        draftScope: 'test:defer',
        eventDay: '2026-12-30',
        startsAt: '2026-12-30T01:00:00Z',
        endsAt: '2026-12-30T07:00:00Z',
        defaultTime: '12:00',
        step: 5,
        leadMinutes: 10,
        messageTemplate: '{booth} {time}',
        dualDeferralEnabled: true,
        existing: {
          id: 'd-1',
          taskId: 't-1',
          deferralKind: 'general',
          dueAt: '2026-12-30T03:00:00Z',
          leadMinutes: 10,
          messageTemplate: '',
          audienceLabel: '提醒全员',
          revision: '1',
          canEdit: true,
        } as never,
        onSave() {},
        onResolve() {},
      }));

      const markHtml = renderToStaticMarkup(createElement(FieldMarkPanel, {
        halls: [{ id: 'h-1', name: RAW_HALL }],
        booths: [{ id: 'b-1', code: 'A-01a', hallId: 'h-1', mapId: 'm-1', hasTasks: true, name: RAW_CIRCLE }],
        initialHallId: 'h-1',
        commands: [{ id: 'c-1', label: RAW_CMD, template: '外列40分 {q}' }],
        onMark() {},
      }));

      const productsHtml = renderToStaticMarkup(createElement(FieldBoothProducts, {
        rows: [task],
        scope,
        onEdit() {},
      }));
      const notesHtml = renderToStaticMarkup(createElement(FieldBoothNotes, {
        rows: [task],
        scope,
      }));

      const cardHtml = renderToStaticMarkup(createElement(LiveFieldTaskCard, {
        task,
        tasks: [task],
        summary,
        status: 'pending',
        preferences: defaultFieldPreferences().normal,
        onSelect() {},
        onStartSelect() {},
        swipeDirection: null,
        onSwipeDirectionChange() {},
        onSwipeStart() {},
        onAction() {},
        onImage() {},
        assigneeLabel: '佐藤花子_RAW',
      }));

      const menuHtml = renderToStaticMarkup(createElement(FieldEventMenu, {
        open: true,
        onOpenChange() {},
        onBack() {},
        onLog() {},
        eventName: RAW_EVENT,
        selectedDay: '2026-12-30',
        eventDays: ['2026-12-30'],
        daySummaries: [{ date: '2026-12-30', label: '1日目', selected: true, remainingBooths: 1, totalBooths: 2, progressText: '剩 1/2 摊', tone: 'active' } as never],
      }));

      assert.ok(markHtml.includes(RAW_HALL), `FieldMarkPanel (${locale}) must preserve hall name`);
      assert.ok(markHtml.includes(RAW_CMD), `FieldMarkPanel (${locale}) must preserve custom mark command label`);
      assert.ok(productsHtml.includes(RAW_ITEM), `FieldBoothProducts (${locale}) must preserve raw item name`);
      assert.ok(notesHtml.includes(RAW_NOTE), `FieldBoothNotes (${locale}) must preserve raw note text`);
      assert.ok(cardHtml.includes(RAW_CIRCLE) && cardHtml.includes(RAW_ITEM) && cardHtml.includes('佐藤花子_RAW'),
        `LiveFieldTaskCard (${locale}) must preserve raw circle/item/assignee data`);
      assert.ok(menuHtml.includes(RAW_EVENT), `FieldEventMenu (${locale}) must preserve raw event name`);

      for (const html of [deferHtml, markHtml, productsHtml, notesHtml, cardHtml, menuHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(deferHtml, /後回し|再訪/);
        assert.doesNotMatch(deferHtml, /调整滞后时间|完成任务并结案|仅取消返摊/);
        assert.match(markHtml, /ホール|スペース|マーク/);
        assert.doesNotMatch(markHtml, /标记展厅|标记摊位|快捷指令/);
        assert.match(productsHtml, /頒布物|参考|数量|必要/);
        assert.doesNotMatch(productsHtml, /编辑商品明细|参考单价|需要数/);
        assert.match(notesHtml, /メモ/);
        assert.doesNotMatch(notesHtml, />备注</);
        assert.match(cardHtml, /合計|担当/);
        assert.doesNotMatch(cardHtml, />合计<|指派：|更多操作/);
        assert.match(menuHtml, /操作履歴|開催日/);
        assert.doesNotMatch(menuHtml, /查看操作记录|切换举办日期/);
      } else {
        assert.ok(deferHtml.includes('完成任务并结案') && deferHtml.includes('仅取消返摊'));
        assert.ok(markHtml.includes('标记展厅') && markHtml.includes('标记摊位'));
        assert.ok(productsHtml.includes('编辑商品明细'));
        assert.ok(cardHtml.includes('合计'));
        assert.ok(menuHtml.includes('查看操作记录'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('Image Viewer v2, Chat Composer, MentionToast, and FieldRouteArrowSettings localize cleanly in zh-CN and ja', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: ViewerChrome } = await server.ssrLoadModule('/src/components/image-viewer/ViewerChrome.tsx') as
    typeof import('../src/components/image-viewer/ViewerChrome.tsx');
  const { default: ViewerHelpPanel } = await server.ssrLoadModule('/src/components/image-viewer/ViewerHelpPanel.tsx') as
    typeof import('../src/components/image-viewer/ViewerHelpPanel.tsx');
  const { default: ViewerHintBar } = await server.ssrLoadModule('/src/components/image-viewer/ViewerHintBar.tsx') as
    typeof import('../src/components/image-viewer/ViewerHintBar.tsx');
  const { default: ViewerContextMenu } = await server.ssrLoadModule('/src/components/image-viewer/ViewerContextMenu.tsx') as
    typeof import('../src/components/image-viewer/ViewerContextMenu.tsx');
  const { UnifiedChatComposer } = await server.ssrLoadModule('/src/components/chat-composer/UnifiedChatComposer.tsx') as
    typeof import('../src/components/chat-composer/UnifiedChatComposer.tsx');
  const { default: FieldMentionToast } = await server.ssrLoadModule('/src/components/FieldMentionToast.tsx') as
    typeof import('../src/components/FieldMentionToast.tsx');
  const { FieldRouteArrowStyleEditor } = await server.ssrLoadModule('/src/components/FieldRouteArrowSettings.tsx') as
    typeof import('../src/components/FieldRouteArrowSettings.tsx');

  const RAW_SENDER = '鈴木一郎_RAW';
  const RAW_BODY = '東1 A-01a 買えました！_RAW';

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const chromeHtml = renderToStaticMarkup(createElement(ViewerChrome, {
        visible: true, compact: false, input: 'mouse', title: 'お品書き 1', index: 0, total: 3,
        zoomRatio: 1, canTransform: true, helpOpen: false,
        onClose() {}, onPrevious() {}, onNext() {}, onZoomIn() {}, onZoomOut() {}, onZoomReset() {},
        onRotate() {}, onMore() {}, onToggleHelp() {},
      }));
      const helpHtml = renderToStaticMarkup(createElement(ViewerHelpPanel, {
        input: 'mouse', open: true, onClose() {}, mac: false, multiple: true,
      }));
      const hintHtml = renderToStaticMarkup(createElement(ViewerHintBar, {
        input: 'touch', multiple: true, visible: true,
      }));
      const ctxHtml = renderToStaticMarkup(createElement(ViewerContextMenu, {
        menu: { imageId: 'img-1', x: 10, y: 10, input: 'touch' },
        menuRef: { current: null },
        input: 'touch',
        canCopyImage: true, canSaveImage: true, canCopyUrl: true,
        onCopyImage() {}, onSaveImage() {}, onCopyUrl() {}, onOpenHelp() {}, onDismiss() {},
      }));
      const composerHtml = renderToStaticMarkup(createElement(UnifiedChatComposer, {
        value: '', onChange() {}, onSend() {}, onAttachFiles() {}, onMentionTrigger() {},
      }));
      const toastHtml = renderToStaticMarkup(createElement(FieldMentionToast, {
        sender: RAW_SENDER, body: RAW_BODY, more: 2, onOpen() {}, onDismiss() {},
      }));
      const routeStyleHtml = renderToStaticMarkup(createElement(FieldRouteArrowStyleEditor, {
        value: { ...defaultFieldRouteArrowStyle },
        onChange() {},
      }));

      assert.ok(toastHtml.includes(RAW_SENDER) && toastHtml.includes(RAW_BODY),
        `FieldMentionToast (${locale}) must preserve raw sender and body`);

      for (const html of [chromeHtml, helpHtml, hintHtml, ctxHtml, composerHtml, toastHtml, routeStyleHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(chromeHtml, /拡大|縮小|回転|閉じる/);
        assert.doesNotMatch(chromeHtml, /退出图片阅览器|操作说明|顺时针旋转图片/);
        assert.match(helpHtml, /操作|キーボード|マウス/);
        assert.doesNotMatch(helpHtml, /操作说明|键盘|鼠标/);
        assert.match(hintHtml, /ピンチ|スワイプ|タップ/);
        assert.doesNotMatch(hintHtml, /双指张合|左右滑动切换/);
        assert.match(ctxHtml, /保存|コピー|操作/);
        assert.doesNotMatch(ctxHtml, /保存到手机相册|复制图片 URL/);
        assert.match(composerHtml, /画像|送信|メンション/);
        assert.doesNotMatch(composerHtml, /添加图片|提及成员或展厅|aria-label="发送"/);
        assert.match(toastHtml, /メンション/);
        assert.doesNotMatch(toastHtml, /提及了你|另有 2 条|关闭提及通知/);
        assert.match(routeStyleHtml, /ルート|線|矢印|スペース/);
        assert.doesNotMatch(routeStyleHtml, /路线颜色|箭头顶点|共线绕行|邻近免绘距离/);
      } else {
        assert.ok(chromeHtml.includes('退出图片阅览器'));
        assert.ok(helpHtml.includes('操作说明'));
        assert.ok(ctxHtml.includes('保存到手机相册'));
        assert.ok(toastHtml.includes(`${RAW_SENDER} 提及了你`));
        assert.ok(routeStyleHtml.includes('路线颜色'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('FieldTemporaryOrder keeps persisted default customer identity locale-independent while translating display label', () => {
  const src = readSource('src/components/FieldTemporaryOrder.tsx');
  assert.match(src, /const DEFAULT_PERSISTED_CUSTOMER = '现场追加';/);
  assert.match(src, /const customerName = customer\.trim\(\) \|\| DEFAULT_PERSISTED_CUSTOMER;/);
  assert.match(src, /isDefault \? defaultCustomerLabel : name/);
  assert.doesNotMatch(src, /const customerName = customer\.trim\(\) \|\| defaultCustomerLabel;/);
});

test('fieldMoney and FieldBoothProducts localize pending-price button cleanly in ja without 待补价 leak', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { fieldMoney } = await server.ssrLoadModule('/src/lib/field-money.ts');
  const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx');

  assert.equal(fieldMoney(null, 'zh-CN'), '待补价');
  assert.equal(fieldMoney(null, 'ja'), '価格未入力');
  assert.equal(fieldMoney(1500, 'ja'), '￥1,500');

  const unpricedRow = {
    taskId: 't-unpriced-1',
    eventId: 'ev-1',
    teamId: 'tm-1',
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: '東1ホール',
    boothCode: 'A-01a',
    boothName: '星屑サークル',
    itemName: '新刊セット',
    quantityRequested: 2,
    unitLabel: '冊',
    referenceUnitPriceMinor: null,
    maxUnitPriceMinor: null,
    customerName: '依頼者A',
    priority: 'normal',
    note: '',
    boothInfoUrl: null,
    itemImages: [],
    noteImages: [],
  };

  try {
    i18n.setLocale('ja');
    const jaHtml = renderToStaticMarkup(createElement(FieldBoothProducts, {
      rows: [unpricedRow] as never,
      scope: { teamId: 'tm-1', eventId: 'ev-1', accessToken: null } as never,
      onEdit() {},
    }));
    assert.ok(jaHtml.includes('価格未入力'), 'ja FieldBoothProducts editable price button must show 価格未入力');
    assert.equal(jaHtml.includes('待补价'), false, 'ja FieldBoothProducts must not leak 待补价');

    i18n.setLocale('zh-CN');
    const zhHtml = renderToStaticMarkup(createElement(FieldBoothProducts, {
      rows: [unpricedRow] as never,
      scope: { teamId: 'tm-1', eventId: 'ev-1', accessToken: null } as never,
      onEdit() {},
    }));
    assert.ok(zhHtml.includes('待补价'), 'zh-CN FieldBoothProducts editable price button must show 待补价');
  } finally {
    i18n.setLocale('zh-CN');
  }
});
