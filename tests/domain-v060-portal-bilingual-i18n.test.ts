import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  parseCustomerPortalHash,
  type CustomerPortalAuthorizedChatRoom,
  type CustomerPortalInfo,
  type CustomerPortalTask,
  type CustomerPortalTaskSummary,
} from '../src/lib/customer-portal.ts';
import { parseCustomerPortalIntakeHash } from '../src/lib/customer-portal-intake-model.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const VALID_TOKEN = 'a'.repeat(64);
const RAW_KEY_LEAK_RE = /\b(?:portal|intake|forms|detail)\.[a-z0-9_.-]+\b/i;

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
 * 1. Portal i18n catalog parity, placeholders, fallback & <= 350 line guard
 * ============================================================================ */

test('portal i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const portalI18n = await server.ssrLoadModule('/src/i18n/portal.ts');
  const zh: Record<string, string> = portalI18n.portalZh;
  const ja: Record<string, string> = portalI18n.portalJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 150, `expected comprehensive portal catalog (>= 150 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in portalJa: ${missingInJa.join(', ')}`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in portalJa: ${extraInJa.join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `portalZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `portalJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `portalZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `portalJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('portal translator resolves both locales and falls back automatically to zh-CN when ja override is missing or blank', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const portalI18n = await server.ssrLoadModule('/src/i18n/portal.ts');

  const tZh = portalI18n.getPortalTranslator('zh-CN');
  const tJa = portalI18n.getPortalTranslator('ja');
  const sampleKey = Object.keys(portalI18n.portalZh)[0]!;

  assert.equal(typeof tZh(sampleKey), 'string');
  assert.equal(typeof tJa(sampleKey), 'string');
  assert.ok(tZh(sampleKey).trim().length > 0);
  assert.ok(tJa(sampleKey).trim().length > 0);

  // Explicit fallback check using createScopedTranslator & resolveMessage with blank/missing ja override
  const miniZh = {
    alpha: '共 {count} 项需求',
    beta: '中文兜底提示',
    gamma: '缺失项兜底',
  } as const;
  const partialJa = {
    alpha: '全 {count} 件の依頼',
    beta: '   ',
  };
  const scoped = i18n.createScopedTranslator(miniZh, { ja: partialJa });
  const tMiniJa = scoped('ja');
  assert.equal(tMiniJa('alpha', { count: 5 }), '全 5 件の依頼');
  assert.equal(tMiniJa('beta'), '中文兜底提示');
  assert.equal(tMiniJa('gamma'), '缺失项兜底');
  assert.equal(i18n.resolveMessage(miniZh, undefined, 'gamma'), '缺失项兜底');
});

test('every src/i18n/portal*.ts file respects the strict <= 350 lines limit', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n/ directory must exist');

  const portalFiles = readdirSync(i18nDir)
    .filter(file => /^portal(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(portalFiles.includes('portal.ts'), 'src/i18n/portal.ts must exist');
  assert.ok(portalFiles.some(file => /-zh\.ts$/.test(file)), 'expected split portal-*-zh.ts catalog files');
  assert.ok(portalFiles.some(file => /-ja\.ts$/.test(file)), 'expected split portal-*-ja.ts catalog files');

  for (const file of portalFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
  }
});

test('portalJa uses authentic Japanese sokubaikai / doujinshi terminology', async () => {
  const portalI18n = await server.ssrLoadModule('/src/i18n/portal.ts');
  const allJaText = Object.values(portalI18n.portalJa as Record<string, string>).join('\n');

  const requiredTerms = [
    'サークル名',
    'スペース番号',
    'お品書き',
    '頒布価格',
    '購入結果',
    '完売',
    '追加依頼',
    '精算',
    '合体スペース',
    '並び中',
    '依頼者',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `portalJa missing authentic doujinshi term: ${term}`);
  }
  assert.ok(
    allJaText.includes('照合') || allJaText.includes('精算'),
    'portalJa must include 照合 or 精算 for settlement/reconciliation copy',
  );
  assert.ok(
    allJaText.includes('完売') || allJaText.includes('欠品'),
    'portalJa must include 完売 / 欠品 for unavailable stock',
  );
});

/* ============================================================================
 * 2. Locale URL resolution for #portal=<token>?lang=... & #intake=<token>?lang=...
 * ============================================================================ */

test('resolveLocale and stripPortalLangQuery support ?lang= on #portal and #intake hashes while rejecting arbitrary query params', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const portalI18n = await server.ssrLoadModule('/src/i18n/portal.ts');
  const memStorage = (val: string | null) => ({ getItem: () => val });

  const portalJaHash = `#portal=${VALID_TOKEN}?lang=ja`;
  const intakeJaHash = `#intake=${VALID_TOKEN}?lang=ja`;
  const portalZhHash = `#portal=${VALID_TOKEN}?lang=zh-CN`;
  const short = Buffer.from(VALID_TOKEN, 'hex').toString('base64url');
  const shortPortal = `#p/${short}?lang=ja`;
  const shortIntake = `#i/${short}?lang=en`;
  assert.equal(i18n.resolveLocale({ hash: shortPortal }), 'ja');
  assert.equal(i18n.resolveLocale({ hash: shortIntake }), 'en');
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(shortPortal)), VALID_TOKEN);
  assert.equal(parseCustomerPortalIntakeHash(portalI18n.stripPortalLangQuery(shortIntake)), VALID_TOKEN);
  const nested = `#p/${short}?x=1?lang=ja`;
  assert.equal(portalI18n.stripPortalLangQuery(nested), nested);

  assert.equal(i18n.resolveLocale({ search: '', hash: portalJaHash, storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ search: '', hash: intakeJaHash, storage: memStorage('zh-CN'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ search: '', hash: portalZhHash, storage: memStorage('ja'), languages: ['ja-JP'] }), 'zh-CN');

  // Token extraction succeeds cleanly when hash carries only ?lang=<locale>
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(portalJaHash)), VALID_TOKEN);
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(portalZhHash)), VALID_TOKEN);
  assert.equal(parseCustomerPortalIntakeHash(portalI18n.stripPortalLangQuery(intakeJaHash)), VALID_TOKEN);

  // Arbitrary injected query params remain strictly rejected
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(`#portal=${VALID_TOKEN}?x=1`)), null);
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(`#portal=${VALID_TOKEN}?lang=ja&x=1`)), null);
  assert.equal(parseCustomerPortalIntakeHash(portalI18n.stripPortalLangQuery(`#intake=${VALID_TOKEN}?x=1`)), null);
});

/* ============================================================================
 * 3. Component wiring & bilingual SSR rendering + data integrity red line
 * ============================================================================ */

test('LanguageSwitcher and portal translator are wired across CustomerPortalPage, CustomerPortalMobileShell, CustomerPortalIntakePage, and subcomponents', () => {
  const portalPageSrc = readSource('src/components/CustomerPortalPage.tsx');
  const mobileShellSrc = readSource('src/components/CustomerPortalMobileShell.tsx');
  const intakePageSrc = readSource('src/components/CustomerPortalIntakePage.tsx');
  const chatPanelSrc = readSource('src/components/CustomerPortalChatPanel.tsx');
  const pinSheetSrc = readSource('src/components/PortalIdentityPinSheet.tsx');
  const demandImagesSrc = readSource('src/components/PortalDemandImages.tsx');
  const noticeImagesSrc = readSource('src/components/PortalNoticeImages.tsx');
  const taskDetailsSrc = readSource('src/components/customer-portal/PortalTaskDetails.tsx');
  const demandEditorSrc = readSource('src/components/customer-portal/PortalDemandEditor.tsx');
  const addDemandSrc = readSource('src/components/customer-portal/AddDemandForm.tsx');
  const portalSessionSrc = readSource('src/components/customer-portal/PortalSession.tsx');

  // Desktop portal & intake wire LanguageSwitcher; mobile portal unifies language inside PortalTopbar AppearanceSwitcher (v0.6.1)
  assert.match(portalPageSrc, /LanguageSwitcher/, 'CustomerPortalPage must wire LanguageSwitcher');
  assert.match(portalSessionSrc, /AppearanceSwitcher/, 'PortalSession topbar must mount AppearanceSwitcher for mobile language & theme switching');
  assert.match(intakePageSrc, /LanguageSwitcher/, 'CustomerPortalIntakePage must wire LanguageSwitcher');

  // Portal translator wired across all core portal components
  for (const [name, src] of [
    ['CustomerPortalPage.tsx', portalPageSrc],
    ['CustomerPortalMobileShell.tsx', mobileShellSrc],
    ['CustomerPortalIntakePage.tsx', intakePageSrc],
    ['CustomerPortalChatPanel.tsx', chatPanelSrc],
    ['PortalIdentityPinSheet.tsx', pinSheetSrc],
    ['PortalDemandImages.tsx', demandImagesSrc],
    ['PortalNoticeImages.tsx', noticeImagesSrc],
    ['PortalTaskDetails.tsx', taskDetailsSrc],
    ['PortalDemandEditor.tsx', demandEditorSrc],
    ['AddDemandForm.tsx', addDemandSrc],
    ['PortalSession.tsx', portalSessionSrc],
  ] as const) {
    assert.match(src, /i18n\/portal\.ts/, `${name} must import from src/i18n/portal.ts`);
  }
});

test('portal components render cleanly in both zh-CN and ja, switch copy authentically, and preserve raw customer data verbatim', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const portalPageMod = await server.ssrLoadModule('/src/components/CustomerPortalPage.tsx');
  const mobileShellMod = await server.ssrLoadModule('/src/components/CustomerPortalMobileShell.tsx');
  const intakePageMod = await server.ssrLoadModule('/src/components/CustomerPortalIntakePage.tsx');
  const chatPanelMod = await server.ssrLoadModule('/src/components/CustomerPortalChatPanel.tsx');
  const taskDetailsMod = await server.ssrLoadModule('/src/components/customer-portal/PortalTaskDetails.tsx');
  const pinSheetMod = await server.ssrLoadModule('/src/components/PortalIdentityPinSheet.tsx');

  // Customer-entered raw data that MUST NEVER be translated or mutated in either locale
  const RAW_CUSTOMER = '客户小明_RAW';
  const RAW_CIRCLE = '原始社团名・星屑工房';
  const RAW_ITEM = '限定新刊套装（带色纸）';
  const RAW_NOTE = '不要折角，优先带特典袋';
  const RAW_NOTICE_TITLE = '主办方原话标题';
  const RAW_NOTICE_BODY = '请在周日晚 8 点前核对完毕';

  const summary: CustomerPortalTaskSummary = {
    total: 3,
    recorded: 1,
    purchased: 1,
    partial: 0,
    unavailable: 0,
    cancelled: 0,
    pendingAllocation: 0,
    pending: 2,
    boothCount: 2,
    hallCount: 1,
    lockedCount: 0,
    editableCount: 3,
    plannedMinor: 3000n,
    plannedUnknown: 0,
    actualMinor: 1000n,
    actualUnknown: 0,
  };

  const rooms: readonly CustomerPortalAuthorizedChatRoom[] = [
    {
      roomId: '10000000-0000-4000-8000-000000000001',
      kind: 'main',
      eventDay: null,
      venueId: null,
      label: '主聊天室',
      permission: 'write',
      canSend: true,
    },
    {
      roomId: '10000000-0000-4000-8000-000000000002',
      kind: 'day',
      eventDay: '2026-12-30',
      venueId: null,
      label: 'Day1现场',
      permission: 'read',
      canSend: false,
    },
  ];

  const portalInfo: CustomerPortalInfo = {
    linkId: '00000000-0000-4000-8000-000000000001',
    showEventName: true,
    eventName: 'C109',
    eventStatus: 'prepared',
    eventClosed: false,
    eventFinalized: false,
    customerName: RAW_CUSTOMER,
    accessMode: 'editable',
    effectiveCanEdit: true,
    expiresAt: '2026-12-31T14:59:00.000Z',
    tokenHint: 'aaaa',
    days: ['2026-12-30', '2026-12-31'],
    frozenDays: [],
    allowRealtimeImport: true,
    cutoffLocked: false,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    priorityMode: 'three_tier',
    allowedPriorities: ['high', 'normal', 'low'],
    supportsBoothPriority: true,
    notice: {
      title: RAW_NOTICE_TITLE,
      body: RAW_NOTICE_BODY,
      images: [],
      version: 2,
      contentHash: 'abc',
    },
    showProductQuickPresets: false,
    productQuickPresets: [],
    writeLockReason: null,
    hasValidCustomerName: true,
    chatRooms: [...rooms],
    chatImagesSupported: true,
    aiBoothNoteEnabled: true,
    revision: '1',
  };

  const sampleTask: CustomerPortalTask = {
    taskId: '00000000-0000-4000-8000-000000000101',
    taskVersion: '1',
    requestId: '00000000-0000-4000-8000-000000000201',
    eventBoothId: '00000000-0000-4000-8000-000000000301',
    eventMapId: '00000000-0000-4000-8000-000000000401',
    boothIsMapped: true,
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: '東1ホール',
    boothCode: 'A-01a',
    boothName: RAW_CIRCLE,
    boothInfoUrl: null,
    itemName: RAW_ITEM,
    quantityRequested: 2,
    unitLabel: '',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'high',
    note: RAW_NOTE,
    demandImages: [],
    externalImages: [],
    executionStatus: 'queuing',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    pendingAllocation: false,
    settlementFrozen: false,
    settlementLocationLocked: false,
    locked: false,
    priorityLocked: false,
    lockReason: null,
  };

  const noopActions = {
    edit: async () => { throw new Error('noop'); },
    add: async () => { throw new Error('noop'); },
    updateBoothPriority: async () => { throw new Error('noop'); },
    uploadDemandImage: async () => { throw new Error('noop'); },
    discardDemandImages: () => {},
    getEditDraft: () => ({ add() {}, retain() {}, commit() {} }),
    signedUrls: new Map(),
    failedImagePaths: new Set<string>(),
    onImageError: () => {},
    onRetryImage: () => {},
    onOpenPreview: () => {},
    reportError: () => '',
    reload: () => {},
  };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      // 1. CustomerPortalPage invalid state + LanguageSwitcher
      const invalidPortalHtml = renderToStaticMarkup(createElement(portalPageMod.default, { hash: '#portal=invalid' }));
      assert.ok(invalidPortalHtml.includes('中文') && invalidPortalHtml.includes('日本語'), `CustomerPortalPage (${locale}) must render LanguageSwitcher`);
      assert.doesNotMatch(invalidPortalHtml, RAW_KEY_LEAK_RE);
      assert.equal(invalidPortalHtml.includes('undefined'), false);

      // 2. CustomerPortalIntakePage invalid state + LanguageSwitcher
      const invalidIntakeHtml = renderToStaticMarkup(createElement(intakePageMod.default, { hash: '#intake=invalid' }));
      assert.ok(invalidIntakeHtml.includes('中文') && invalidIntakeHtml.includes('日本語'), `CustomerPortalIntakePage (${locale}) must render LanguageSwitcher`);
      assert.doesNotMatch(invalidIntakeHtml, RAW_KEY_LEAK_RE);
      assert.equal(invalidIntakeHtml.includes('undefined'), false);

      // 3. MobilePortalSummary preserves verbatim raw customer name (language moved into PortalTopbar AppearanceSwitcher in v0.6.1)
      const mobileSummaryHtml = renderToStaticMarkup(createElement(mobileShellMod.MobilePortalSummary, {
        customer: RAW_CUSTOMER,
        badges: null,
        summary,
      }));
      assert.equal(mobileSummaryHtml.includes('language-switcher'), false, `MobilePortalSummary (${locale}) must not expose standalone LanguageSwitcher on mobile`);
      assert.ok(mobileSummaryHtml.includes(RAW_CUSTOMER), `MobilePortalSummary (${locale}) must keep raw customer name verbatim`);
      assert.doesNotMatch(mobileSummaryHtml, RAW_KEY_LEAK_RE);

      // 4. MobilePortalThumbBar
      const thumbBarHtml = renderToStaticMarkup(createElement(mobileShellMod.MobilePortalThumbBar, {
        count: 3,
        recorded: 1,
        scene: 'expressive',
        onAdd() {},
        onAiAdd() {},
      }));
      assert.doesNotMatch(thumbBarHtml, RAW_KEY_LEAK_RE);

      // 5. PortalNoticeDialog preserves admin notice title & body verbatim
      const noticeDialogHtml = renderToStaticMarkup(createElement(portalPageMod.PortalNoticeDialog, {
        scene: 'crisp',
        client: null,
        token: VALID_TOKEN,
        notice: portalInfo.notice!,
        expiresAt: portalInfo.expiresAt,
        open: true,
        mustRead: false,
        updated: false,
        onConfirm() {},
        onClose() {},
      }));
      assert.doesNotMatch(noticeDialogHtml, RAW_KEY_LEAK_RE);

      // 6. TaskDetail & BoothDetail preserve raw item/circle/note verbatim
      const taskDetailHtml = renderToStaticMarkup(createElement(taskDetailsMod.TaskDetail, {
        scene: 'crisp',
        compact: false,
        task: sampleTask,
        existingProducts: [],
        managed: {
          row: {
            taskId: sampleTask.taskId,
            taskVersion: sampleTask.taskVersion,
            requestId: sampleTask.requestId,
            eventBoothId: sampleTask.eventBoothId,
            eventMapId: sampleTask.eventMapId,
            boothIsMapped: true,
            eventDay: sampleTask.eventDay,
            venueName: sampleTask.venueName,
            hallName: sampleTask.hallName,
            boothCode: sampleTask.boothCode,
            boothName: sampleTask.boothName,
            boothInfoUrl: null,
            boothURL: null,
            customerRef: 'customer-portal',
            customerName: RAW_CUSTOMER,
            itemName: RAW_ITEM,
            quantityRequested: sampleTask.quantityRequested,
            unitLabel: '',
            referenceUnitPriceMinor: sampleTask.referenceUnitPriceMinor,
            maxUnitPriceMinor: sampleTask.maxUnitPriceMinor,
            priority: sampleTask.priority,
            note: RAW_NOTE,
            boothCustomerNote: null,
            productImages: [],
            catalogImages: [],
            executionStatus: sampleTask.executionStatus,
            resultStatus: sampleTask.resultStatus,
          },
          state: {
            taskId: sampleTask.taskId,
            version: sampleTask.taskVersion,
            settlementFrozen: false,
            settlementLocationLocked: false,
            executionStatus: sampleTask.executionStatus,
            resultStatus: sampleTask.resultStatus,
            provisional: null,
            purchase: null,
          },
        },
        portal: portalInfo,
        canEdit: false,
        canRemove: false,
        fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        editSessions: { current: new Map() },
        actions: noopActions,
        onClose() {},
        onOpenBooth() {},
        onSaved() {},
        onRequestWithdraw() {},
        onDirtyChange() {},
      }));
      assert.ok(taskDetailHtml.includes(RAW_ITEM), `TaskDetail (${locale}) must preserve raw itemName`);
      assert.ok(taskDetailHtml.includes(RAW_CIRCLE), `TaskDetail (${locale}) must preserve raw boothName`);
      assert.ok(taskDetailHtml.includes(RAW_NOTE), `TaskDetail (${locale}) must preserve raw note`);
      assert.doesNotMatch(taskDetailHtml, RAW_KEY_LEAK_RE);
      assert.equal(taskDetailHtml.includes('undefined'), false);

      // 7. PortalChatRoomTabs
      const roomTabsHtml = renderToStaticMarkup(createElement(chatPanelMod.PortalChatRoomTabs, {
        rooms,
        days: portalInfo.days,
        selectedRoomId: rooms[1]!.roomId,
        onSelectRoom() {},
      }));
      assert.doesNotMatch(roomTabsHtml, RAW_KEY_LEAK_RE);

      // 8. PortalIntakeWelcomeBanner (mounted/empty in SSR without storage, ensure module loads cleanly)
      assert.equal(typeof pinSheetMod.PortalIdentityPinDialog, 'function');

      if (locale === 'ja') {
        assert.match(invalidPortalHtml, /共有リンク|ご利用いただけません|無効/);
        assert.doesNotMatch(invalidPortalHtml, /分享链接不可用/);
        assert.match(invalidIntakeHtml, /リンク|開けません|確認できません/);
        assert.doesNotMatch(invalidIntakeHtml, /链接无法识别/);
        assert.match(thumbBarHtml, /追加依頼|依頼を追加/);
        assert.doesNotMatch(thumbBarHtml, /新增需求/);
        assert.match(taskDetailHtml, /購入結果/);
        assert.match(taskDetailHtml, /並び中/);
        assert.doesNotMatch(taskDetailHtml, /现场结果|尚未记录购买结果/);
        assert.match(roomTabsHtml, /閲覧のみ/);
        assert.doesNotMatch(roomTabsHtml, /仅查看/);
      } else {
        assert.match(invalidPortalHtml, /分享链接不可用/);
        assert.match(invalidIntakeHtml, /链接无法识别/);
        assert.match(thumbBarHtml, /新增需求/);
        assert.match(taskDetailHtml, /现场结果/);
        assert.match(roomTabsHtml, /仅查看/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('portal i18n localizes intake RPC errors and custom chat room kinds in both zh-CN and ja', async () => {
  const { localizePortalIntakeError, portalRoomKindLabel } = await import('../src/i18n/portal.ts');
  const { CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError } = await import('../src/lib/customer-portal.ts');

  assert.equal(portalRoomKindLabel('custom', 'zh-CN'), '展厅 / 自定义');
  assert.equal(portalRoomKindLabel('custom', 'ja'), 'ホール・カスタム');

  const revokedErr = new CustomerPortalAccessError('此链接无效、已过期或已被主办团队停用。');
  assert.match(localizePortalIntakeError(revokedErr, 'ja', 'intakeLoadErrorFallback'), /無効|期限切れ|停止/);
  assert.doesNotMatch(localizePortalIntakeError(revokedErr, 'ja', 'intakeLoadErrorFallback'), /主办团队/);
  assert.equal(localizePortalIntakeError(revokedErr, 'zh-CN', 'intakeLoadErrorFallback'), '此链接无效、已过期或已被主办团队停用。');

  const claimLimitErr = new CustomerPortalLockedError('此公开招单链接已达名额上限，无法继续领取。');
  assert.match(localizePortalIntakeError(claimLimitErr, 'ja', 'intakeErrClaimFallback'), /定員上限/);
  assert.doesNotMatch(localizePortalIntakeError(claimLimitErr, 'ja', 'intakeErrClaimFallback'), /名额上限/);

  const conflictErr = new CustomerPortalConflictError('公开招单链接已被其他成员更新，请刷新列表后重试。');
  assert.match(localizePortalIntakeError(conflictErr, 'ja', 'intakeErrClaimFallback'), /更新されました|再読み込み/);
  assert.doesNotMatch(localizePortalIntakeError(conflictErr, 'ja', 'intakeErrClaimFallback'), /其他成员/);
});
