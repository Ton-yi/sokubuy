import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { DOUJIN_GLOSSARY } from '../src/i18n/glossary.ts';
import { createTaskCheckpoint, type CheckpointTaskSnapshot } from '../src/lib/task-manual-checkpoints.ts';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const RAW_KEY_LEAK_RE = /\b(?:tasks|tasksShared|tasksManage|tasksEntry|tasksBooth|tasksAi|tasksReconcile|tasksSettlement|tasksImport|tasksPortal)\.[a-z0-9_.-]+\b/i;

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

function makeSnapshot(taskId: string, overrides: Partial<CheckpointTaskSnapshot> = {}): CheckpointTaskSnapshot {
  return {
    taskId,
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト_RAW',
    hallName: '東1ホール_RAW',
    boothCode: 'A-01a',
    boothName: '星屑工房_RAW',
    customerName: '依頼者A_RAW',
    itemName: '限定新刊セット_RAW',
    quantityRequested: 2,
    unitLabel: '冊',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'normal',
    note: '折れ注意_RAW',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    purchasedQuantity: null,
    actualUnitPriceMinor: null,
    actualAmountMinor: null,
    recordedAt: null,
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
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Catalog parity, placeholder parity, fallback & <= 350 line guard
 * ============================================================================ */

test('tasks i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const tasksI18n = await server.ssrLoadModule('/src/i18n/tasks.ts');
  const zh: Record<string, string> = tasksI18n.tasksZh;
  const ja: Record<string, string> = tasksI18n.tasksJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 1500, `expected comprehensive Domain C catalog (>= 1500 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in tasksJa (${missingInJa.length}): ${missingInJa.slice(0, 15).join(', ')}`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in tasksJa: ${extraInJa.slice(0, 15).join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `tasksZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `tasksJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `tasksZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `tasksJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('tasks translator is referentially stable per locale and falls back automatically to zh-CN when ja override is missing or blank', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const tasksI18n = await server.ssrLoadModule('/src/i18n/tasks.ts');

  const tZh = tasksI18n.getTasksTranslator('zh-CN');
  const tJa = tasksI18n.getTasksTranslator('ja');
  assert.strictEqual(tZh, tasksI18n.getTasksTranslator('zh-CN'));
  assert.strictEqual(tJa, tasksI18n.getTasksTranslator('ja'));
  assert.notStrictEqual(tZh, tJa);

  const miniZh = {
    count: '共 {count} 项任务',
    blank: '中文回退文案',
    missing: '缺失键回退',
  } as const;
  const scoped = i18n.createScopedTranslator(miniZh, { ja: { count: '全 {count} 件の依頼', blank: '   ' } });
  const tMiniJa = scoped('ja');
  assert.equal(tMiniJa('count', { count: 7 }), '全 7 件の依頼');
  assert.equal(tMiniJa('blank'), '中文回退文案');
  assert.equal(tMiniJa('missing'), '缺失键回退');
});

test('every src/i18n/tasks*.ts file is <= 350 lines and NEVER statically imports glossary.ts; component line & import guards hold', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n/ directory must exist');

  const tasksFiles = readdirSync(i18nDir)
    .filter(file => /^tasks(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(tasksFiles.includes('tasks.ts'), 'src/i18n/tasks.ts must exist');
  assert.ok(tasksFiles.some(file => /-zh\.ts$/.test(file)), 'expected modular tasks-*-zh.ts files');
  assert.ok(tasksFiles.some(file => /-ja\.ts$/.test(file)), 'expected modular tasks-*-ja.ts files');

  for (const file of tasksFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }

  // Critical existing component invariants
  assert.ok(countLines('src/components/TaskManualCheckpoints.tsx') <= 350, 'TaskManualCheckpoints.tsx must stay <= 350 lines');
  assert.ok(countLines('src/components/TaskManualCheckpointsDiff.tsx') <= 350, 'TaskManualCheckpointsDiff.tsx must stay <= 350 lines');
  assert.ok(countLines('src/components/TaskManagementPage.tsx') < 1200, 'TaskManagementPage.tsx must stay < 1200 lines');
  assert.match(
    readSource('src/components/excel-io/ExcelIoModals.tsx'),
    /import \{ useLocale \} from '\.\.\/\.\.\/i18n\/index\.ts';/u,
    'ExcelIoModals.tsx must preserve verbatim useLocale import',
  );
});

test('tasksJa aligns with authentic Japanese doujin terminology and contains ZERO corporate ブース', async () => {
  const tasksI18n = await server.ssrLoadModule('/src/i18n/tasks.ts');
  const allJaText = Object.values(tasksI18n.tasksJa as Record<string, string>).join('\n');

  assert.ok(DOUJIN_GLOSSARY.length >= 20, 'glossary reference must be available');
  const requiredTerms = [
    'サークル',
    'スペース',
    'お品書き',
    '頒布物',
    '頒布価格',
    '依頼者',
    '照合',
    '精算',
    '不足分の割り当て',
    '日別確定',
    'チェックポイント',
    '完売',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `tasksJa missing authentic doujin term: ${term}`);
  }
  assert.equal(allJaText.includes('ブース'), false, 'tasksJa must use スペース instead of corporate ブース');
});

/* ============================================================================
 * 2. Bilingual SSR rendering + raw user-data red line across representative components
 * ============================================================================ */

test('TaskManualCheckpoints, TaskManualCheckpointsDiff, and FieldTaskActivityLog render bilingual copy and preserve raw user data verbatim', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: TaskManualCheckpoints } = await server.ssrLoadModule('/src/components/TaskManualCheckpoints.tsx');
  const { default: FieldTaskActivityLog } = await server.ssrLoadModule('/src/components/FieldTaskActivityLog.tsx');

  const RAW_LABEL = '開場前最終チェック_RAW';
  const RAW_CIRCLE = '月光書房_RAW';
  const RAW_ITEM = '冬コミ限定新刊_RAW';
  const RAW_CUSTOMER = '山田太郎_RAW';

  const savedCheckpoint = createTaskCheckpoint({
    checkpointId: 'cp-bilingual-1',
    teamId: 'team-1',
    eventId: 'event-1',
    createdAt: '2026-12-30T01:00:00Z',
    createdBy: 'u-1',
    note: RAW_LABEL,
    tasks: [makeSnapshot('t1', { boothName: RAW_CIRCLE, itemName: RAW_ITEM, customerName: RAW_CUSTOMER, quantityRequested: 1 })],
  });
  const currentTasks = [
    makeSnapshot('t1', {
      boothName: RAW_CIRCLE,
      itemName: RAW_ITEM,
      customerName: RAW_CUSTOMER,
      quantityRequested: 3,
      resultStatus: 'purchased',
      purchasedQuantity: 3,
      actualAmountMinor: 4500,
    }),
    makeSnapshot('t2', { boothCode: 'B-02b', boothName: RAW_CIRCLE, itemName: '追加アクスタ_RAW', customerName: RAW_CUSTOMER }),
  ];

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);
      const cpHtml = renderToStaticMarkup(createElement(TaskManualCheckpoints, {
        client: {} as never,
        userId: 'u-1',
        teamId: 'team-1',
        eventId: 'event-1',
        canManage: true,
        onTask: () => {},
        initialCheckpoints: [savedCheckpoint],
        initialCurrentTasks: currentTasks,
      }));
      const logHtml = renderToStaticMarkup(createElement(FieldTaskActivityLog, {
        client: {} as never,
        userId: 'u-1',
        teamId: 'team-1',
        eventId: 'event-1',
      }));

      // Raw user data preserved verbatim
      assert.ok(cpHtml.includes(RAW_LABEL), `TaskManualCheckpoints (${locale}) must preserve raw checkpoint note`);
      assert.ok(cpHtml.includes(RAW_CUSTOMER), `TaskManualCheckpoints (${locale}) must preserve raw customer name`);
      assert.ok(cpHtml.includes('B-02b'), `TaskManualCheckpoints (${locale}) must preserve booth code`);
      assert.doesNotMatch(cpHtml, RAW_KEY_LEAK_RE);
      assert.doesNotMatch(logHtml, RAW_KEY_LEAK_RE);
      assert.equal(cpHtml.includes('undefined'), false);
      assert.equal(logHtml.includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(cpHtml, /チェックポイント/);
        assert.match(cpHtml, /JSON/);
        assert.doesNotMatch(cpHtml, /保存当前检查点|导入 JSON 比对|只读快照|摊位／数量／价格/);
        assert.match(logHtml, /チェックポイント/);
        assert.doesNotMatch(logHtml, /变更流水|手动检查点|日本时间 \(JST\)/);
      } else {
        assert.match(cpHtml, /保存当前检查点/);
        assert.match(cpHtml, /导入 JSON 比对/);
        assert.match(cpHtml, /只读快照/);
        assert.match(logHtml, /变更流水/);
        assert.match(logHtml, /手动检查点/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('TaskAiQuickBar, CrossDayBoothSyncControls, ProductQuickPresetBar, and FilterPopoverSelect localize cleanly in zh-CN and ja', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: TaskAiQuickBar } = await server.ssrLoadModule('/src/components/TaskAiQuickBar.tsx');
  const { CrossDayBoothSyncControls } = await server.ssrLoadModule('/src/components/CrossDayBoothSyncControls.tsx');
  const { default: ProductQuickPresetBar } = await server.ssrLoadModule('/src/components/ProductQuickPresetBar.tsx');
  const { default: FilterPopoverSelect } = await server.ssrLoadModule('/src/components/FilterPopoverSelect.tsx');

  const RAW_PRESET = '限定サイン本_RAW';
  const RAW_DAY_LABEL = '2日目 · 東4_RAW';
  const RAW_OPTION = '蒼天サークル_RAW';

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const aiHtml = renderToStaticMarkup(createElement(TaskAiQuickBar, {
        client: null,
        teamId: 't-1',
        eventId: 'e-1',
        catalog: { days: ['2026-12-30'], customers: [], canAdd: true, halls: [] },
        eventDays: ['2026-12-30'],
        onApplyToForm() {},
      }));
      const xdayHtml = renderToStaticMarkup(createElement(CrossDayBoothSyncControls, {
        days: ['2026-12-31'],
        selected: ['2026-12-31'],
        onChange() {},
        candidates: [{
          boothId: 'b-other',
          day: RAW_DAY_LABEL,
          code: 'A-01a',
          boothName: '星屑_RAW',
          catalogImages: [{ path: 'a/b/c/note/1.jpg', url: 'https://example.com/1.jpg' }, { path: 'a/b/c/note/2.jpg', url: 'https://example.com/2.jpg' }],
          existingProducts: [{ name: '新刊' }, { name: 'アクスタ' }],
        }],
        onUse() {},
      }));
      const presetHtml = renderToStaticMarkup(createElement(ProductQuickPresetBar, {
        presets: [{ id: 'p1', shortLabel: RAW_PRESET, fillText: RAW_PRESET, applyMode: 'overwrite', sortOrder: 0 }],
        value: '',
        onChange() {},
        canManage: true,
        onOpenManage() {},
      }));
      const filterHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
        multiple: true,
        values: ['opt-1', 'opt-2', 'opt-3'],
        onChange() {},
        allLabel: locale === 'ja' ? 'すべての依頼者' : '全部客户',
        ariaLabelPrefix: locale === 'ja' ? '依頼者で絞り込み' : '按客户筛选',
        listboxLabel: locale === 'ja' ? '依頼者一覧' : '客户列表',
        options: [
          { value: 'opt-1', label: RAW_OPTION },
          { value: 'opt-2', label: '顧客2' },
          { value: 'opt-3', label: '顧客3' },
        ],
      }));

      assert.ok(xdayHtml.includes(RAW_DAY_LABEL), `CrossDayBoothSyncControls (${locale}) must preserve raw day label`);
      assert.ok(presetHtml.includes(RAW_PRESET), `ProductQuickPresetBar (${locale}) must preserve raw preset text`);
      assert.ok(filterHtml.includes(RAW_OPTION), `FilterPopoverSelect (${locale}) must preserve raw option label`);
      assert.doesNotMatch(aiHtml + xdayHtml + presetHtml + filterHtml, RAW_KEY_LEAK_RE);
      assert.equal((aiHtml + xdayHtml + presetHtml + filterHtml).includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(aiHtml, /AI/);
        assert.doesNotMatch(aiHtml, /粘贴推文／Booth／网页或图片链接|上传品书图片/);
        assert.match(xdayHtml, /お品書き|頒布物|他の開催日/);
        assert.doesNotMatch(xdayHtml, /一键引用|同步摊位信息与品书图至其他举办日/);
        assert.doesNotMatch(presetHtml, /快捷词条|商品名快捷输入/);
        assert.doesNotMatch(filterHtml, /等 3 项/);
      } else {
        assert.match(aiHtml, /AI 添加/);
        assert.match(xdayHtml, /一键引用/);
        assert.match(presetHtml, /快捷词条/);
        assert.match(filterHtml, /等 3 项/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('ReconciliationCustomerSelect, DesktopLedgerActions, and portal controls localize cleanly and preserve raw user data', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: ReconciliationCustomerSelect } = await server.ssrLoadModule('/src/components/ReconciliationCustomerSelect.tsx');
  const { DesktopLedgerLineDetail } = await server.ssrLoadModule('/src/components/DesktopLedgerActions.tsx');
  const { AccessControl, OverrideGroupHead } = await server.ssrLoadModule('/src/components/customer-portal-links/controls.tsx');

  const RAW_CUSTOMER = '佐藤花子_RAW';
  const RAW_CIRCLE = '青空工房_RAW';
  const RAW_ITEM = '限定画集_RAW';
  const RAW_BUYER = '田中太郎_RAW';

  const sampleLine: ReconciliationLine = {
    requestId: 'req-rec-1',
    taskId: 't-rec-1',
    eventDay: '2026-12-30',
    eventBoothId: 'b-1',
    boothCode: 'A-01a',
    boothName: RAW_CIRCLE,
    hallName: '東1ホール_RAW',
    venueName: '東京ビッグサイト_RAW',
    customerName: RAW_CUSTOMER,
    itemName: RAW_ITEM,
    quantityRequested: 2,
    unitLabel: '冊',
    referenceUnitPriceMinor: 1000,
    plannedMinor: 2000n,
    quantity: 2,
    actualUnitPriceMinor: 1000,
    actualMinor: 2000n,
    correctionMinor: 0n,
    resultStatus: 'purchased',
    purchaseId: 'p-1',
    buyerId: 'u-buyer',
    buyerName: RAW_BUYER,
    recorderId: 'u-rec',
    recorderName: '記録者_RAW',
    recordedAt: '2026-12-30T02:00:00Z',
    reviewRevision: '1',
    boothPricing: null,
    proposal: null,
  } as unknown as ReconciliationLine;

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const custHtml = renderToStaticMarkup(createElement(ReconciliationCustomerSelect, {
        values: [],
        options: [{ value: RAW_CUSTOMER, label: RAW_CUSTOMER, count: 2 }],
        totalCount: 2,
        onChange() {},
      }));
      const detailHtml = renderToStaticMarkup(createElement(DesktopLedgerLineDetail, {
        line: sampleLine,
        day: '2026-12-30',
        draftWritable: true,
        frozen: false,
        busy: false,
        transferDays: ['2026-12-30'],
        memberNames: new Map([['u-buyer', RAW_BUYER]]),
        onSave: async () => {},
        onPrevious() {},
        onNext() {},
        position: { current: 1, total: 3 },
        onOpenTask() {},
      }));
      const portalCtrlHtml = renderToStaticMarkup(createElement(
        'div',
        null,
        createElement(AccessControl, { value: 'editable', onChange() {}, idPrefix: 'test-portal' }),
        createElement(OverrideGroupHead, { id: 'test-override', customCount: 2 }),
      ));

      assert.ok(detailHtml.includes(RAW_CUSTOMER), `DesktopLedgerDetail (${locale}) must preserve raw customer`);
      assert.ok(detailHtml.includes(RAW_CIRCLE), `DesktopLedgerDetail (${locale}) must preserve raw circle`);
      assert.ok(detailHtml.includes(RAW_ITEM), `DesktopLedgerDetail (${locale}) must preserve raw item`);
      assert.ok(detailHtml.includes(RAW_BUYER), `DesktopLedgerDetail (${locale}) must preserve raw buyer`);
      assert.doesNotMatch(custHtml + detailHtml + portalCtrlHtml, RAW_KEY_LEAK_RE);
      assert.equal((custHtml + detailHtml + portalCtrlHtml).includes('undefined'), false);

      if (locale === 'ja') {
        assert.match(custHtml, /依頼者/);
        assert.doesNotMatch(custHtml, /全部客户/);
        assert.match(detailHtml, /買い出し担当|予定|実績|前へ|次へ/);
        assert.doesNotMatch(detailHtml, /买手|录入人|上一项|下一项|在任务管理查看/);
        assert.match(portalCtrlHtml, /閲覧のみ|編集/);
        assert.doesNotMatch(portalCtrlHtml, /只读查看|可编辑需求|进阶与覆写规则/);
      } else {
        assert.match(custHtml, /全部客户/);
        assert.match(detailHtml, /买手/);
        assert.match(detailHtml, /录入人/);
        assert.match(detailHtml, /上一项/);
        assert.match(portalCtrlHtml, /只读查看/);
        assert.match(portalCtrlHtml, /可编辑需求/);
        assert.match(portalCtrlHtml, /进阶与覆写规则/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('frosted-datetime-model and unified task-management ja labels localize cleanly without Chinese leaks', async () => {
  const {
    getCalendarWeekdayLabels,
    getFollowMotherTabLabel,
    getCustomExpiryTabLabel,
    describeFollowMotherOffset,
  } = await server.ssrLoadModule('/src/lib/frosted-datetime-model.ts');
  const tasksI18n = await server.ssrLoadModule('/src/i18n/tasks.ts');
  const ja = tasksI18n.tasksJa as Record<string, string>;

  assert.deepEqual(getCalendarWeekdayLabels('ja'), ['月', '火', '水', '木', '金', '土', '日']);
  assert.equal(getFollowMotherTabLabel({ mode: 'follow_mother', offsetDays: 0 }, 'ja'), '親リンクに連動');
  assert.equal(getFollowMotherTabLabel({ mode: 'follow_mother', offsetDays: -2 }, 'ja'), '親リンクの 2日前');
  assert.equal(getFollowMotherTabLabel({ mode: 'follow_mother', offsetDays: 3 }, 'ja'), '親リンクの 3日後');
  assert.equal(getCustomExpiryTabLabel({ mode: 'follow_mother', offsetDays: 0 }, 'ja'), '日時を指定');
  assert.equal(getCustomExpiryTabLabel({ mode: 'custom', days: 7, exactAt: null }, 'ja'), '発行後 7日間');
  assert.equal(getCustomExpiryTabLabel({ mode: 'custom', days: 0, exactAt: null }, 'ja'), '指定（無期限）');
  assert.equal(describeFollowMotherOffset(0, 'ja'), '親リンクと同時');
  assert.equal(describeFollowMotherOffset(-1, 'ja'), '1日前');
  assert.equal(describeFollowMotherOffset(2, 'ja'), '2日後');

  assert.equal(ja.tmvUnassignedCount.replace('{count}', '').trim(), '件 担当未設定');
  assert.equal(ja.tmReviewActiveBtn, '確認');
  assert.equal(ja.tmFiltAllMembers, '全メンバー');
  assert.equal(ja.commonStatusCancelled, 'キャンセル');
  assert.equal(ja.cprFollowEventDefault, '既定ルール');
  assert.equal(ja.dtpEventEnd, '終了');
});
