import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { AddDemandFormProps, AddSession, PortalActions } from '../src/components/customer-portal/portal-model.ts';
import { SUPPORTED_LOCALES } from '../src/i18n/index.ts';
import { portalEn, portalJa, portalZh } from '../src/i18n/portal.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  type CustomerPortalCatalog,
  type CustomerPortalInfo,
  type CustomerPortalTask,
  type CustomerPortalTaskSummary,
} from '../src/lib/customer-portal.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

type PortalPageMod = typeof import('../src/components/CustomerPortalPage.tsx');
type MobileShellMod = typeof import('../src/components/CustomerPortalMobileShell.tsx');
type AddFormMod = typeof import('../src/components/customer-portal/AddDemandForm.tsx');
type TaskDetailsMod = typeof import('../src/components/customer-portal/PortalTaskDetails.tsx');
type DictionaryMod = typeof import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
type I18nMod = typeof import('../src/i18n/index.ts');

let server: ViteDevServer;
let portalPageMod: PortalPageMod;
let mobileShellMod: MobileShellMod;
let addFormMod: AddFormMod;
let taskDetailsMod: TaskDetailsMod;
let dictionaryMod: DictionaryMod;
let i18nMod: I18nMod;

const DAY1 = '2026-12-30';
const DAY2 = '2026-12-31';
const EVENT_DAYS = [DAY1, DAY2] as const;
const VENUE = '東京ビッグサイト';
const EAST_ID = '00000000-0000-4000-8000-0000000000e1';
const WEST_ID = '00000000-0000-4000-8000-0000000000e2';
const BOOTH_BLANK_ID = '00000000-0000-4000-8000-0000000000b1';
const BOOTH_FULL_ID = '00000000-0000-4000-8000-0000000000b2';
const BOOTH_WEST_ID = '00000000-0000-4000-8000-0000000000b3';

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  i18nMod = (await server.ssrLoadModule('/src/i18n/index.ts')) as I18nMod;
  portalPageMod = (await server.ssrLoadModule('/src/components/CustomerPortalPage.tsx')) as PortalPageMod;
  mobileShellMod = (await server.ssrLoadModule('/src/components/CustomerPortalMobileShell.tsx')) as MobileShellMod;
  addFormMod = (await server.ssrLoadModule('/src/components/customer-portal/AddDemandForm.tsx')) as AddFormMod;
  taskDetailsMod = (await server.ssrLoadModule('/src/components/customer-portal/PortalTaskDetails.tsx')) as TaskDetailsMod;
  dictionaryMod = (await server.ssrLoadModule('/src/lib/customer-portal/portal-booth-dictionary-cache.ts')) as DictionaryMod;
});

after(async () => {
  i18nMod?.setLocale('zh-CN');
  await server.close();
});

const notCalled = async (): Promise<never> => { throw new Error('unexpected call in SSR test'); };
const makeImageDraft = (): AddDemandFormProps['draft'] => ({ add() {}, commit() {}, retain() {}, pending: () => [] });
const PORTAL_ACTIONS: PortalActions = {
  edit: notCalled,
  add: notCalled,
  updateBoothPriority: notCalled,
  uploadDemandImage: notCalled,
  discardDemandImages() {},
  getEditDraft: makeImageDraft,
  signedUrls: new Map(),
  failedImagePaths: new Set(),
  onImageError() {},
  onRetryImage() {},
  onOpenPreview() {},
  reportError: () => '',
  reload() {},
};

function makeManagedTask(id: string, eventDay: string | null, venueName: string, hallName: string): ManagedTask {
  return {
    row: {
      taskId: id,
      requestId: id,
      itemName: `商品-${id}`,
      eventDay,
      eventMapId: '',
      eventBoothId: BOOTH_BLANK_ID,
      venueName,
      hallName,
      boothCode: 'A-01a',
      customerName: '小明',
      customerRef: 'c1',
      priority: 'normal',
      quantityRequested: 1,
      unitLabel: '',
      maxUnitPriceMinor: null,
      boothURL: null,
      note: null,
      boothCustomerNote: null,
      resultStatus: 'not_recorded',
      executionStatus: 'assigned',
    },
    state: {
      taskId: id,
      version: '1',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      purchase: null,
      provisional: null,
    },
  };
}

function makeCatalog(options: { days?: string[]; halls?: CustomerPortalCatalog['halls'] } = {}): CustomerPortalCatalog {
  return {
    days: options.days ?? [DAY1],
    canAdd: true,
    halls: options.halls ?? [
      {
        id: EAST_ID,
        day: DAY1,
        name: '东 1 馆',
        venueName: VENUE,
        mapId: null,
        canAdd: true,
        boothsLoaded: true,
        booths: [
          { id: BOOTH_BLANK_ID, code: 'A-01a', prefix: 'A', number: 1, suffix: 'a' },
          {
            id: BOOTH_FULL_ID,
            code: 'A-02a',
            prefix: 'A',
            number: 2,
            suffix: 'a',
            boothName: '星屑工房',
            boothInfoUrl: 'https://example.com/circle',
            hasCatalogImages: true,
          },
        ],
      },
    ],
  };
}

function renderAddForm(overrides: Partial<AddDemandFormProps> & { catalogRaw?: CustomerPortalCatalog } = {}): string {
  const { catalogRaw, ...rest } = overrides;
  const catalog = dictionaryMod.portalCatalogIndex(catalogRaw ?? makeCatalog(), []);
  return renderToStaticMarkup(createElement(addFormMod.AddDemandForm, {
    scene: 'crisp',
    compact: false,
    client: null,
    token: null,
    sessionKey: 1,
    draft: makeImageDraft(),
    sessions: { current: new Map<number, AddSession>() },
    transitioning: false,
    catalog,
    productQuickPresets: [],
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    effectiveAi: { aiAutofillEnabled: false, allowedAiModels: null, allowAiVision: false, allowCatalogImageUpload: true },
    priorityMode: 'three_tier',
    allowedPriorities: ['high', 'normal', 'low'],
    frozenDays: [],
    days: [DAY1, DAY2],
    target: {},
    actions: PORTAL_ACTIONS,
    onClose() {},
    onAdded: async () => {},
    onDirtyChange() {},
    detectSourceUrl: () => null,
    ...rest,
  }));
}

/* --------------------------------------------------------------------------
   1. 72-hour expiry helper & topbar identity / status popovers
   -------------------------------------------------------------------------- */

test('isPortalExpiringSoon flags links expiring within <= 72 hours and ignores > 72h or invalid values', () => {
  const { PORTAL_EXPIRY_SOON_MS, isPortalExpiringSoon } = portalPageMod;
  assert.equal(PORTAL_EXPIRY_SOON_MS, 72 * 60 * 60 * 1000);
  const now = Date.parse('2026-12-20T00:00:00.000Z');

  assert.equal(isPortalExpiringSoon(new Date(now + PORTAL_EXPIRY_SOON_MS).toISOString(), now), true);
  assert.equal(isPortalExpiringSoon(new Date(now + 60 * 60 * 1000).toISOString(), now), true);
  assert.equal(isPortalExpiringSoon(new Date(now - 1000).toISOString(), now), true);

  assert.equal(isPortalExpiringSoon(new Date(now + PORTAL_EXPIRY_SOON_MS + 1).toISOString(), now), false);
  assert.equal(isPortalExpiringSoon(new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(), now), false);
  assert.equal(isPortalExpiringSoon(null, now), false);
  assert.equal(isPortalExpiringSoon(undefined, now), false);
  assert.equal(isPortalExpiringSoon('', now), false);
  assert.equal(isPortalExpiringSoon('not-a-date', now), false);
});

test('PortalIdentityPopover and body deduplicate collision suffix, show PIN & edit entries conditionally, and always offer short-link copy', () => {
  const { PortalIdentityPopover, PortalIdentityPopoverBody } = portalPageMod;
  i18nMod.setLocale('zh-CN');

  // 1. Plain customer without collision or public intake
  const plainTrigger = renderToStaticMarkup(createElement(PortalIdentityPopover, {
    scene: 'crisp',
    isMobileTouch: false,
    portal: { identity: null, recoveryPin: null },
    customerName: '小明',
    portalUrl: 'https://skby.app/#p/abc123',
    onOpenDialog() {},
  }));
  assert.match(plainTrigger, /customer-portal__identity-pill/);
  assert.match(plainTrigger, />小明</);
  assert.equal(plainTrigger.includes('customer-portal__suffix-tag'), false);

  const plainBody = renderToStaticMarkup(createElement(PortalIdentityPopoverBody, {
    portal: { identity: null, recoveryPin: null },
    customerName: '小明',
    portalUrl: 'https://skby.app/#p/abc123',
    onOpenDialog() {},
  }));
  assert.ok(plainBody.includes('复制专属短链接'));
  assert.equal(plainBody.includes('修改名称 / 尾码'), false);
  assert.equal(plainBody.includes('6 位找回码'), false);

  // 2. Collision customer where server already appended " #A3F7" — suffix must render only once as inline tag
  const collisionPortal = {
    identity: {
      baseName: '小明',
      nameSuffix: 'A3F7',
      displayName: '小明 #A3F7',
      hasCollision: true,
      canEditIdentity: true,
    },
    recoveryPin: {
      fromPublicIntake: true,
      enabled: false,
      updatedAt: null,
      locked: false,
    },
  };
  const collisionTrigger = renderToStaticMarkup(createElement(PortalIdentityPopover, {
    scene: 'crisp',
    isMobileTouch: false,
    portal: collisionPortal,
    customerName: '小明 #A3F7',
    portalUrl: 'https://skby.app/#p/abc123',
    onOpenDialog() {},
  }));
  const visibleCollisionTrigger = collisionTrigger.replace(/<[^>]+>/g, '').trim();
  assert.equal(visibleCollisionTrigger, '小明#A3F7', 'suffix renders once in visible trigger text, never duplicated');
  assert.match(collisionTrigger, /customer-portal__identity-pill-name"[^>]*>小明</);
  assert.match(collisionTrigger, /customer-portal__suffix-tag ui-mono">#A3F7</);

  const collisionBody = renderToStaticMarkup(createElement(PortalIdentityPopoverBody, {
    portal: collisionPortal,
    customerName: '小明 #A3F7',
    portalUrl: 'https://skby.app/#p/abc123',
    onOpenDialog() {},
  }));
  assert.ok(collisionBody.includes('当前活动存在同名客户'));
  assert.ok(collisionBody.includes('6 位找回码'));
  assert.ok(collisionBody.includes('未设置'));
  assert.ok(collisionBody.includes('设置找回码'));
  assert.ok(collisionBody.includes('修改名称 / 尾码'));
  assert.ok(collisionBody.includes('复制专属短链接'));

  // 3. Locked identity + enabled PIN hides edit button and switches PIN CTA to manage
  const lockedBody = renderToStaticMarkup(createElement(PortalIdentityPopoverBody, {
    portal: {
      identity: { ...collisionPortal.identity, canEditIdentity: false },
      recoveryPin: { fromPublicIntake: true, enabled: true, updatedAt: '2026-12-01T00:00:00Z', locked: false },
    },
    customerName: '小明 #A3F7',
    portalUrl: 'https://skby.app/#p/abc123',
    onOpenDialog() {},
  }));
  assert.equal(lockedBody.includes('修改名称 / 尾码'), false);
  assert.ok(lockedBody.includes('已设置'));
  assert.ok(lockedBody.includes('管理找回码'));
});

test('PortalLinkStatusPopover and body show concise mode, <=72h amber dot, live sync, Tokyo expiry, and open scope', () => {
  const { PortalLinkStatusPopover, PortalLinkStatusPopoverBody } = portalPageMod;
  i18nMod.setLocale('zh-CN');

  const basePortal: Parameters<typeof PortalLinkStatusPopover>[0]['portal'] = {
    effectiveCanEdit: true,
    writeLockReason: null,
    eventClosed: false,
    eventFinalized: false,
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    expiresAt: '2026-12-31T14:59:00.000Z',
    allowedEventDays: null,
    allowedHalls: null,
  };

  // 1. Editable, NOT expiring soon, NOT live -> concise label, no amber dot, no live dot
  const calmPill = renderToStaticMarkup(createElement(PortalLinkStatusPopover, {
    scene: 'crisp',
    isMobileTouch: false,
    portal: basePortal,
    days: EVENT_DAYS,
    isLiveDirectThrough: false,
    expiresSoon: false,
  }));
  assert.match(calmPill, /customer-portal__status-pill/);
  assert.match(calmPill, /data-mode="editable"/);
  assert.ok(calmPill.includes('>可编辑<'));
  assert.equal(calmPill.includes('customer-portal__expiry-dot'), false);
  assert.equal(calmPill.includes('customer-portal__live-dot'), false);
  assert.equal(calmPill.includes('2026-12-31'), false, 'exact expiry stays in secondary popover');

  // 2. Editable + live direct-through + expiring <= 72h -> renders both dots and popover details
  const urgentPill = renderToStaticMarkup(createElement(PortalLinkStatusPopover, {
    scene: 'expressive',
    isMobileTouch: true,
    portal: basePortal,
    days: EVENT_DAYS,
    isLiveDirectThrough: true,
    expiresSoon: true,
  }));
  assert.match(urgentPill, /data-expiring="true"/);
  assert.match(urgentPill, /data-live="true"/);
  assert.ok(urgentPill.includes('customer-portal__expiry-dot'));
  assert.ok(urgentPill.includes('customer-portal__live-dot'));

  const urgentBody = renderToStaticMarkup(createElement(PortalLinkStatusPopoverBody, {
    portal: {
      ...basePortal,
      allowedEventDays: [DAY2],
      allowedHalls: [{ id: EAST_ID, name: '东 1 馆', venueName: VENUE }],
    },
    days: [],
    isLiveDirectThrough: true,
    expiresSoon: true,
  }));
  assert.ok(urgentBody.includes('即时直通中'));
  assert.match(urgentBody, /<time[^>]*dateTime="2026-12-31T14:59:00\.000Z"[^>]*>2026-12-31 23:59<\/time>/);
  assert.ok(urgentBody.includes('日本时间'));
  assert.ok(urgentBody.includes('即将到期'));
  assert.ok(urgentBody.includes(`${DAY2} · ${VENUE} · 东 1 馆`), 'restricted day renders raw date instead of false Day 1');

  // 3. Read-only / cutoff locked with no expiry
  const cutoffPill = renderToStaticMarkup(createElement(PortalLinkStatusPopover, {
    scene: 'crisp',
    isMobileTouch: false,
    portal: { ...basePortal, effectiveCanEdit: false, writeLockReason: 'cutoff_locked', expiresAt: null },
    days: EVENT_DAYS,
    isLiveDirectThrough: false,
    expiresSoon: false,
  }));
  assert.match(cutoffPill, /data-mode="read_only"/);
  assert.ok(cutoffPill.includes('>已截单<'));

  const noExpiryBody = renderToStaticMarkup(createElement(PortalLinkStatusPopoverBody, {
    portal: { ...basePortal, effectiveCanEdit: false, writeLockReason: 'cutoff_locked', expiresAt: null },
    days: EVENT_DAYS,
    isLiveDirectThrough: false,
    expiresSoon: false,
  }));
  assert.ok(noExpiryBody.includes('长期有效'));
  assert.ok(noExpiryBody.includes('全部举办日 · 全部展厅'));
});

/* --------------------------------------------------------------------------
   2. Single-day / single-hall filter auto-hiding
   -------------------------------------------------------------------------- */

test('resolvePortalToolbarFilterVisibility hides single-choice day/hall filters unless active value hides existing tasks', () => {
  const { resolvePortalToolbarFilterVisibility } = portalPageMod;
  const eastKey = JSON.stringify([VENUE, '东 1 馆']);
  const westKey = JSON.stringify([VENUE, '西 1 馆']);
  const t1 = makeManagedTask('1', DAY1, VENUE, '东 1 馆');
  const t2 = makeManagedTask('2', DAY2, VENUE, '西 1 馆');

  // Single day + single hall -> both hidden
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [DAY1],
    hasUndated: false,
    hallOptions: [[eastKey, `${VENUE} · 东 1 馆`]],
    day: DAY1,
    hall: eastKey,
    managed: [t1],
  }), { showDayFilter: false, showHallFilter: false });

  // Empty list with 0 options -> both hidden
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [],
    hasUndated: false,
    hallOptions: [],
    day: '',
    hall: '',
    managed: [],
  }), { showDayFilter: false, showHallFilter: false });

  // Two days, one hall -> only day shown
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [DAY1, DAY2],
    hasUndated: false,
    hallOptions: [[eastKey, `${VENUE} · 东 1 馆`]],
    day: '',
    hall: '',
    managed: [t1, makeManagedTask('3', DAY2, VENUE, '东 1 馆')],
  }), { showDayFilter: true, showHallFilter: false });

  // One dated day + undated task -> day shown so user can switch between dated and undated
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [DAY1],
    hasUndated: true,
    hallOptions: [[eastKey, `${VENUE} · 东 1 馆`]],
    day: '',
    hall: '',
    managed: [t1, makeManagedTask('4', null, VENUE, '东 1 馆')],
  }), { showDayFilter: true, showHallFilter: false });

  // One day, two halls -> only hall shown
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [DAY1],
    hasUndated: false,
    hallOptions: [[eastKey, '东 1 馆'], [westKey, '西 1 馆']],
    day: '',
    hall: '',
    managed: [t1, makeManagedTask('5', DAY1, VENUE, '西 1 馆')],
  }), { showDayFilter: false, showHallFilter: true });

  // Safety guard: even if option list shrunk to 1, an active filter hiding an existing task keeps the dropdown visible
  assert.deepEqual(resolvePortalToolbarFilterVisibility({
    dayOptions: [DAY1],
    hasUndated: false,
    hallOptions: [[eastKey, '东 1 馆']],
    day: DAY1,
    hall: eastKey,
    managed: [t1, t2],
  }), { showDayFilter: true, showHallFilter: true });
});

/* --------------------------------------------------------------------------
   3. AddDemandForm: single-day/hall hiding, collapsed fill-if-empty, single-item de-noising
   -------------------------------------------------------------------------- */

test('resolveAddDemandLocationVisibility and AddDemandForm hide single day/hall selects and surface muted inline location', () => {
  const { resolveAddDemandLocationVisibility } = addFormMod;
  i18nMod.setLocale('zh-CN');

  const eastHall = { id: EAST_ID, name: '东 1 馆', venueName: VENUE };
  const westHall = { id: WEST_ID, name: '西 1 馆', venueName: VENUE };

  assert.deepEqual(resolveAddDemandLocationVisibility({ dayOptions: [DAY1], halls: [eastHall] }), {
    hideDaySelect: true, hideHallSelect: true,
  });
  assert.deepEqual(resolveAddDemandLocationVisibility({ dayOptions: [DAY1, DAY2], halls: [eastHall] }), {
    hideDaySelect: false, hideHallSelect: true,
  });
  assert.deepEqual(resolveAddDemandLocationVisibility({ dayOptions: [DAY1], halls: [eastHall, westHall] }), {
    hideDaySelect: true, hideHallSelect: false,
  });
  assert.deepEqual(resolveAddDemandLocationVisibility({ dayOptions: [DAY1, DAY2], halls: [eastHall, westHall] }), {
    hideDaySelect: false, hideHallSelect: false,
  });
  assert.deepEqual(resolveAddDemandLocationVisibility({ dayOptions: [DAY1], halls: [eastHall, westHall], allowedHalls: [eastHall] }), {
    hideDaySelect: true, hideHallSelect: true,
  });

  // 1. Single day + single hall: zero <select> in form, muted inline day · hall on booth combobox heading
  const singleBothHtml = renderAddForm();
  assert.equal((singleBothHtml.match(/<select\b/g) ?? []).length, 0);
  assert.match(singleBothHtml, /customer-portal-detail__location-inline[^>]*>· 第 1 天 · 12\/30 · 東京ビッグサイト · 东 1 馆</);

  // 2. Two days + single hall: 1 <select> (day only), hall muted inline
  const twoDaysOneHallHtml = renderAddForm({
    catalogRaw: makeCatalog({
      days: [DAY1, DAY2],
      halls: [
        makeCatalog().halls[0]!,
        { ...makeCatalog().halls[0]!, day: DAY2, booths: [{ id: BOOTH_WEST_ID, code: 'B-01a', prefix: 'B', number: 1, suffix: 'a' }] },
      ],
    }),
  });
  assert.equal((twoDaysOneHallHtml.match(/<select\b/g) ?? []).length, 1);
  assert.match(twoDaysOneHallHtml, /customer-portal-detail__location-inline[^>]*>· 東京ビッグサイト · 东 1 馆</);

  // 3. Two days + two halls: 2 <select> elements, no inline location tag
  const twoBothHtml = renderAddForm({
    catalogRaw: makeCatalog({
      days: [DAY1, DAY2],
      halls: [
        makeCatalog().halls[0]!,
        {
          id: WEST_ID, day: DAY1, name: '西 1 馆', venueName: VENUE, mapId: null, canAdd: true, boothsLoaded: true,
          booths: [{ id: BOOTH_WEST_ID, code: 'W-01a', prefix: 'W', number: 1, suffix: 'a' }],
        },
        {
          ...makeCatalog().halls[0]!, day: DAY2,
          booths: [{ id: '00000000-0000-4000-8000-0000000000b4', code: 'E-02a', prefix: 'E', number: 2, suffix: 'a' }],
        },
      ],
    }),
  });
  assert.equal((twoBothHtml.match(/<select\b/g) ?? []).length, 2);
  assert.equal(twoBothHtml.includes('customer-portal-detail__location-inline'), false);

  // 4. Regression guard: restored unselected draft (hallId === '') on a narrowed single-hall catalog
  //    MUST keep the hall <select> visible until a hall is selected (and useAddDemandDraft reconciles it).
  const unselectedSessions = new Map<number, AddSession>([[1, {
    day: DAY1,
    hallId: '',
    boothValue: '',
    draftBoothName: '',
    draftBoothInfoUrl: '',
    pendingCatalogFiles: [],
    priority: 'normal',
    note: '',
    demandImages: [],
    products: [{ id: 1, name: '', quantity: '1', price: '', cap: '' }],
    nextId: 2,
    error: '',
    submitting: false,
  }]]);
  const unselectedSingleHallHtml = renderAddForm({ sessions: { current: unselectedSessions } });
  assert.equal((unselectedSingleHallHtml.match(/<select\b/g) ?? []).length, 1, 'hall select stays visible while hallId is empty');
  const draftHookSrc = readFileSync(new URL('../src/components/customer-portal/useAddDemandDraft.ts', import.meta.url), 'utf8');
  assert.match(draftHookSrc, /if \(!hallId\) \{[\s\S]*setHallId\(uniqueHallId\)/);
});

test('AddDemandForm collapses optional booth fill by default, auto-expands with pending AI data, removes verbose hint, and hides Item #1 header', () => {
  i18nMod.setLocale('zh-CN');

  // 1. Blank booth selected: fill block collapsed to single-line toggle, no verbose addBoothMetaHint, single item hides "商品 1"
  const collapsedHtml = renderAddForm({ target: { day: DAY1, hallId: EAST_ID, boothId: BOOTH_BLANK_ID } });
  assert.match(collapsedHtml, /customer-portal-detail__booth-fill-toggle"[^>]*aria-expanded="false"/);
  assert.ok(collapsedHtml.includes('补充社团名、链接或品书图（选填）'));
  assert.match(collapsedHtml, /customer-portal-detail__booth-fill-collapse"[^>]*data-open="false"[^>]*aria-hidden="true"/);
  assert.match(collapsedHtml, /customer-portal-detail__booth-fill-collapse"[^>]*inert/);
  assert.equal(collapsedHtml.includes(portalZh.addBoothMetaHint), false);
  assert.match(collapsedHtml, /customer-portal-detail__product"[^>]*data-single="true"/);
  assert.equal(collapsedHtml.includes('customer-portal-detail__product-head'), false);
  assert.equal(collapsedHtml.includes('>商品 1<'), false);

  // 2. Booth with all metadata already filled: neither toggle nor fill block rendered
  const fullBoothHtml = renderAddForm({ target: { day: DAY1, hallId: EAST_ID, boothId: BOOTH_FULL_ID } });
  assert.equal(fullBoothHtml.includes('customer-portal-detail__booth-fill-toggle'), false);
  assert.equal(fullBoothHtml.includes('class="customer-portal-detail__booth-fill"'), false);

  // 3. Pending booth metadata (e.g. from AI autofill) + 2 items: fill block auto-expanded AND numbered product headers visible
  const sessions = new Map<number, AddSession>([[1, {
    day: DAY1,
    hallId: EAST_ID,
    boothValue: 'A-01a',
    boothId: BOOTH_BLANK_ID,
    draftBoothName: 'AI 识别社团',
    draftBoothInfoUrl: '',
    pendingCatalogFiles: [],
    priority: 'normal',
    note: '',
    demandImages: [],
    products: [
      { id: 1, name: '新刊 A', quantity: '1', price: '1000', cap: '' },
      { id: 2, name: '新刊 B', quantity: '2', price: '500', cap: '' },
    ],
    nextId: 3,
    error: '',
    submitting: false,
  }]]);
  const expandedHtml = renderAddForm({
    sessions: { current: sessions },
    target: { day: DAY1, hallId: EAST_ID, boothId: BOOTH_BLANK_ID },
  });
  assert.match(expandedHtml, /customer-portal-detail__booth-fill-toggle"[^>]*aria-expanded="true"/);
  assert.match(expandedHtml, /customer-portal-detail__booth-fill-collapse"[^>]*data-open="true"/);
  assert.match(expandedHtml, /class="customer-portal-detail__booth-fill"/);
  assert.ok(expandedHtml.includes('AI 识别社团'));
  assert.equal(expandedHtml.includes('data-single="true"'), false);
  assert.ok(expandedHtml.includes('>商品 1<'));
  assert.ok(expandedHtml.includes('>商品 2<'));
});

/* --------------------------------------------------------------------------
   4. Banner removal, welcome strip, empty dual CTA, mobile shell, details & i18n
   -------------------------------------------------------------------------- */

test('CustomerPortalPage removes legacy banners/expiry pill, wires dual empty CTA, compact welcome strip, and mobile shell slots', () => {
  const pageSrc = readFileSync(new URL('../src/components/CustomerPortalPage.tsx', import.meta.url), 'utf8');
  const imagesSrc = readFileSync(new URL('../src/components/PortalDemandImages.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/customer-portal.css', import.meta.url), 'utf8');
  const mobileCss = readFileSync(new URL('../src/components/customer-portal-mobile.css', import.meta.url), 'utf8');

  // Legacy noisy banners & exposed topbar expiry pill are gone
  assert.equal(pageSrc.includes("t('bannerExpiresSoon'"), false);
  assert.equal(pageSrc.includes("t('bannerCollisionPrefix'"), false);
  assert.equal(pageSrc.includes('customer-portal__expiry-pill'), false);

  // Topbar popovers + compact welcome strip + empty dual CTA wired
  assert.match(pageSrc, /<PortalIdentityPopover/);
  assert.match(pageSrc, /<PortalLinkStatusPopover/);
  assert.match(pageSrc, /<PortalWelcomeStrip/);
  assert.match(pageSrc, /emptyGuideAiBtn/);
  assert.match(pageSrc, /emptyGuideManualBtn/);
  assert.match(pageSrc, /<MobilePortalSummary[^>]*identitySlot=\{identityPopover\}[^>]*badges=\{statusPopover\}/);

  // ImageHdToggle preserved in PortalDemandImages
  assert.match(imagesSrc, /import \{ ImageHdToggle \} from '\.\/ImageHdToggle\.tsx';/);
  assert.match(imagesSrc, /<ImageHdToggle\b/);

  // Refined CSS rules present (amber expiry dot, popovers, balanced pricing row, welcome strip, full-width mobile search)
  assert.match(css, /\.customer-portal__expiry-dot\s*\{/);
  assert.match(css, /\.customer-portal-popover\s*\{/);
  assert.match(css, /\.customer-portal__welcome-strip\s*\{/);
  assert.match(css, /\.customer-portal-detail__pricing-row\s*\{[\s\S]*1\.45fr/);
  assert.match(mobileCss, /\.portal-mobile-summary__identity\[data-slotted\]/);
  assert.match(mobileCss, /\.customer-portal__toolbar:not\(:has\(> \.portal-mobile-filter-trigger\)\)/);

  // MobilePortalSummary renders identitySlot when supplied and stays backward-compatible without it
  const summary: CustomerPortalTaskSummary = {
    total: 0, recorded: 0, purchased: 0, partial: 0, unavailable: 0, cancelled: 0, pendingAllocation: 0, pending: 0,
    boothCount: 0, hallCount: 0, lockedCount: 0, editableCount: 0, plannedMinor: null, plannedUnknown: 0,
    actualMinor: null, actualUnknown: 0,
  };
  const slottedHtml = renderToStaticMarkup(createElement(mobileShellMod.MobilePortalSummary, {
    customer: '测试客户',
    identitySlot: createElement('button', { type: 'button', className: 'customer-portal__identity-pill' }, '自定义胶囊'),
    badges: createElement('button', { type: 'button', className: 'customer-portal__status-pill' }, '可编辑'),
    summary,
  }));
  assert.ok(slottedHtml.includes('data-slotted="true"'));
  assert.ok(slottedHtml.includes('自定义胶囊'));
  assert.ok(slottedHtml.includes('可编辑'));

  // PortalWelcomeStrip stays hidden when recoveryPin.enabled is true
  const hiddenStrip = renderToStaticMarkup(createElement(portalPageMod.PortalWelcomeStrip, {
    linkId: 'link-1',
    portalUrl: 'https://skby.app/#p/abc123',
    recoveryPin: { fromPublicIntake: true, enabled: true, updatedAt: null, locked: false },
    onOpenPinDialog() {},
  }));
  assert.equal(hiddenStrip, '');
});

test('TaskDetail, BoothDetail, and trilingual Wave N portal catalogs stay complete, localized, and within 350 lines', () => {
  const samplePortal: CustomerPortalInfo = {
    linkId: '00000000-0000-4000-8000-000000000401',
    eventName: 'C109',
    eventStatus: 'prepared',
    eventClosed: false,
    eventFinalized: false,
    customerName: '测试客户',
    accessMode: 'editable',
    effectiveCanEdit: true,
    expiresAt: null,
    tokenHint: 'abcd',
    revision: '1',
    days: [...EVENT_DAYS],
    frozenDays: [],
    allowRealtimeImport: true,
    cutoffLocked: false,
    writeLockReason: null,
    hasValidCustomerName: true,
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    priorityMode: 'three_tier',
    supportsBoothPriority: true,
    allowedPriorities: ['high', 'normal', 'low'],
    notice: null,
    showProductQuickPresets: false,
    productQuickPresets: [],
    chatRooms: [],
  };
  const sampleTask: CustomerPortalTask = {
    taskId: '00000000-0000-4000-8000-000000000501',
    taskVersion: '1',
    requestId: '00000000-0000-4000-8000-000000000502',
    eventBoothId: BOOTH_BLANK_ID,
    eventMapId: '00000000-0000-4000-8000-000000000503',
    boothIsMapped: true,
    eventDay: DAY1,
    venueName: VENUE,
    hallName: '东 1 馆',
    boothCode: 'A-01a',
    boothName: '星屑工房',
    boothInfoUrl: 'https://example.com',
    itemName: '新刊套装',
    quantityRequested: 2,
    unitLabel: '',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'high',
    note: '不要折角',
    demandImages: [],
    externalImages: [],
    executionStatus: 'assigned',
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
  const managedTask = makeManagedTask(sampleTask.taskId, DAY1, VENUE, '东 1 馆');

  for (const locale of SUPPORTED_LOCALES) {
    i18nMod.setLocale(locale);
    const taskHtml = renderToStaticMarkup(createElement(taskDetailsMod.TaskDetail, {
      scene: 'crisp',
      compact: false,
      task: sampleTask,
      existingProducts: [],
      managed: managedTask,
      portal: samplePortal,
      canEdit: true,
      canRemove: true,
      fieldPolicy: samplePortal.fieldPolicy,
      editSessions: { current: new Map() },
      actions: PORTAL_ACTIONS,
      onClose() {},
      onOpenBooth() {},
      onSaved() {},
      onRequestWithdraw() {},
      onDirtyChange() {},
    }));
    assert.match(taskHtml, /customer-portal-detail__compare/);
    assert.match(taskHtml, /customer-portal-detail__compare-label/);

    const boothHtml = renderToStaticMarkup(createElement(taskDetailsMod.BoothDetail, {
      scene: 'crisp',
      compact: false,
      task: sampleTask,
      boothTasks: [sampleTask],
      portal: samplePortal,
      canEdit: true,
      canAdd: true,
      actions: PORTAL_ACTIONS,
      onClose() {},
      onOpenTask() {},
      onAdd() {},
      onAiAdd() {},
      onBoothPriorityUpdated() {},
    }));
    assert.match(boothHtml, /customer-portal-detail__item-name/);
    assert.match(boothHtml, /customer-portal-detail__item-amount/);
  }
  i18nMod.setLocale('zh-CN');

  // Trilingual parity across zh-CN, ja, en and <= 350 lines limit
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  const zhKeys = Object.keys(portalZh).sort();
  assert.deepEqual(Object.keys(portalJa).sort(), zhKeys);
  assert.deepEqual(Object.keys(portalEn).sort(), zhKeys);
  for (const key of zhKeys as (keyof typeof portalZh)[]) {
    assert.ok(portalZh[key].trim() && portalJa[key].trim() && portalEn[key].trim(), key);
    assert.deepEqual(placeholders(portalJa[key]), placeholders(portalZh[key]), `ja ${key}`);
    assert.deepEqual(placeholders(portalEn[key]), placeholders(portalZh[key]), `en ${key}`);
  }
  const i18nDir = new URL('../src/i18n/', import.meta.url);
  for (const name of readdirSync(i18nDir).filter(f => /^portal.*\.ts$/.test(f))) {
    const lines = readFileSync(new URL(name, i18nDir), 'utf8').replace(/\r?\n$/, '').split('\n').length;
    assert.ok(lines <= 350, `${name}: ${lines} lines (limit <= 350)`);
  }
});

test('portal priority selectors render compact single-row segmented rails for 3-tier and 5-tier groups and animate mobile disclosures', () => {
  i18nMod.setLocale('zh-CN');
  const threeHtml = renderAddForm({ allowedPriorities: ['high', 'normal', 'low'] });
  assert.match(threeHtml, /customer-portal-detail__radio-options"[^>]*data-count="3"/);
  assert.ok(threeHtml.includes('>高优先<'), '3-tier keeps full label');

  const fiveHtml = renderAddForm({ allowedPriorities: ['must', 'high', 'normal', 'low', 'casual'] });
  assert.match(fiveHtml, /customer-portal-detail__radio-options"[^>]*data-count="5"/);
  assert.ok(fiveHtml.includes('>必得<') && fiveHtml.includes('>高<') && fiveHtml.includes('>随缘<'), '5-tier uses concise short labels on single row');

  const editorSrc = readFileSync(new URL('../src/components/customer-portal/PortalDemandEditor.tsx', import.meta.url), 'utf8');
  assert.match(editorSrc, /customer-portal-detail__radio-options" data-count=\{allowedPriorities\.length\}/);

  const detailsSrc = readFileSync(new URL('../src/components/customer-portal/PortalTaskDetails.tsx', import.meta.url), 'utf8');
  assert.match(detailsSrc, /customer-portal-detail__priority-head/);
  assert.match(detailsSrc, /customer-portal-detail__priority-pills" data-count=\{allowedPriorities\.length\}/);

  const portalCss = readFileSync(new URL('../src/components/customer-portal.css', import.meta.url), 'utf8');
  assert.match(portalCss, /container:\s*portal-priority\s*\/\s*inline-size/);
  assert.match(portalCss, /\[data-count='3'\]\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(portalCss, /\[data-count='5'\]\s*\{[\s\S]*?grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);

  const popoverSrc = readFileSync(new URL('../src/ui/Popover.tsx', import.meta.url), 'utf8');
  assert.match(popoverSrc, /transition-\[opacity,scale,translate,transform\]/, 'Popover animates Tailwind v4 scale/translate');

  const mobileShellSrc = readFileSync(new URL('../src/components/CustomerPortalMobileShell.tsx', import.meta.url), 'utf8');
  assert.match(mobileShellSrc, /className="portal-mobile-collapse"[\s\S]*?inert=\{!open\}/, 'MobilePortalSummary and MobileBoothCard keep collapsed DOM inert for smooth animation');
});
