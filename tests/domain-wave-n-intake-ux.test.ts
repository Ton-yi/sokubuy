import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../src/i18n/index.ts';
import { portalIntakeEn } from '../src/i18n/portal-intake-en.ts';
import { portalIntakeJa } from '../src/i18n/portal-intake-ja.ts';
import { portalIntakeZh } from '../src/i18n/portal-intake-zh.ts';
import { tasksPortalRulesEn } from '../src/i18n/tasks-portal-rules-en.ts';
import { tasksPortalRulesJa } from '../src/i18n/tasks-portal-rules-ja.ts';
import { tasksPortalRulesZh } from '../src/i18n/tasks-portal-rules-zh.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  buildCustomerPortalUrl,
  type CustomerPortalEventHallOption,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import type {
  CustomerPortalIntakeClaimResult,
  CustomerPortalIntakeSnapshot,
  RememberedIntakeClaim,
} from '../src/lib/customer-portal-intake-model.ts';

type HubModule = typeof import('../src/components/customer-portal-links/PortalIntakeHubCard.tsx');
type IntakePageModule = typeof import('../src/components/CustomerPortalIntakePage.tsx');
type I18nModule = typeof import('../src/i18n/index.ts');
type ClaimSuccess = Extract<CustomerPortalIntakeClaimResult, { ok: true }>;

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();

const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);
const TOKEN_C = 'c'.repeat(64);
const CHILD_TOKEN = '1234567890abcdef'.repeat(4);

const DAY1 = '2026-12-30';
const DAY2 = '2026-12-31';
const EVENT_DAYS = [DAY1, DAY2];
const VENUE_ID = '00000000-0000-4000-8000-0000000000d1';
const EAST_ID = '00000000-0000-4000-8000-0000000000e1';
const WEST_ID = '00000000-0000-4000-8000-0000000000e2';
const EVENT_HALLS: CustomerPortalEventHallOption[] = [
  { id: EAST_ID, name: '東1ホール', venueId: VENUE_ID, venueName: '東京ビッグサイト', sortOrder: 1, mappedDays: [DAY1, DAY2] },
  { id: WEST_ID, name: '西1ホール', venueId: VENUE_ID, venueName: '東京ビッグサイト', sortOrder: 2, mappedDays: [DAY2] },
];

let server: ViteDevServer;
let i18nMod: I18nModule;
let hubMod: HubModule;
let intakePageMod: IntakePageModule;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  i18nMod = (await server.ssrLoadModule('/src/i18n/index.ts')) as I18nModule;
  hubMod = (await server.ssrLoadModule('/src/components/customer-portal-links/PortalIntakeHubCard.tsx')) as HubModule;
  intakePageMod = (await server.ssrLoadModule('/src/components/CustomerPortalIntakePage.tsx')) as IntakePageModule;
});

after(async () => {
  await server.close();
});

function withWindowLocation<T>(origin: string, pathname: string, run: () => T): T {
  const prev = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { location: { origin, pathname } },
  });
  try {
    return run();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: prev });
    }
  }
}

function withLocale<T>(locale: SupportedLocale, run: () => T): T {
  i18nMod.setLocale(locale);
  try {
    return run();
  } finally {
    i18nMod.setLocale('zh-CN');
  }
}

function makeMotherLink(
  overrides: Partial<CustomerPortalTypedIntakeLinkSummary> = {},
): CustomerPortalTypedIntakeLinkSummary {
  return {
    intakeId: '00000000-0000-4000-8000-000000000301',
    label: 'Twitter 公开招单',
    status: 'active',
    token: TOKEN_A,
    tokenHint: 'aaaa',
    expiresAt: null,
    revokedAt: null,
    maxClaims: 40,
    claimCount: 5,
    maxVisits: 0,
    visitCount: 12,
    activeSpawnedCount: 5,
    spawnedWithRecordedCount: 0,
    verificationMode: 'none',
    verificationQuestion: '',
    passcode: '',
    answers: [],
    accessMode: 'editable',
    childExpiryMode: 'follow_mother',
    childExpiryDays: null,
    childExpiryOffsetDays: 0,
    childExpiryExactAt: null,
    showTeamName: false,
    showEventName: true,
    allowRealtimeImportOverride: null,
    cutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    fieldPolicyOverride: null,
    effectiveFieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    noticeOverride: null,
    effectiveNotice: null,
    chatPermissionsOverride: false,
    chatPermissions: [],
    effectiveChatPermissions: [],
    lastClaimedAt: null,
    lastVisitedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    revision: 1,
    allowedEventDays: null,
    allowedHallIds: null,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<CustomerPortalIntakeSnapshot> = {}): CustomerPortalIntakeSnapshot {
  return {
    intakeId: '00000000-0000-4000-8000-000000000301',
    teamName: '星屑代购队',
    showTeamName: true,
    showEventName: true,
    eventName: 'C109 冬季同人展',
    eventStatus: 'prepared',
    eventPriorityMode: 'five_tier',
    label: 'Twitter 公开招单',
    available: true,
    unavailableReason: null,
    canRecoverExisting: true,
    accessMode: 'editable',
    verificationMode: 'passcode',
    verificationQuestion: '',
    maxClaims: 50,
    claimCount: 12,
    expiresAt: null,
    notice: null,
    allowedEventDays: null,
    allowedHalls: null,
    ...overrides,
  };
}

function makeClaimSuccess(overrides: Partial<ClaimSuccess> = {}): ClaimSuccess {
  return {
    ok: true,
    token: CHILD_TOKEN,
    linkId: '00000000-0000-4000-8000-000000000701',
    customerName: '小明',
    baseName: '小明',
    nameSuffix: '',
    hasCollision: false,
    expiresAt: null,
    ...overrides,
  };
}

/* ============================================================================
 * 1. PortalIntakeHubCard: single vs multi mother-link copy chips & animation
 * ============================================================================ */

test('PortalIntakeHubCard keeps a single clean copy button when only 1 copyable mother link exists', () => {
  withWindowLocation('https://skby.app', '/', () => {
    // 1 live copyable link (even alongside a legacy token:null live link)
    const html = renderToStaticMarkup(createElement(hubMod.PortalIntakeHubCard, {
      intakeLinks: [
        makeMotherLink({ intakeId: 'id-1', label: '主入口', token: TOKEN_A }),
        makeMotherLink({ intakeId: 'id-2', label: '旧入口', token: null }),
      ],
      eventEndsAt: null,
      eventClosed: false,
      isCopied: () => false,
      onCopy() {},
      onOpenManage() {},
      onCreateIntake() {},
      eventDays: EVENT_DAYS,
      eventHalls: EVENT_HALLS,
    }));

    assert.ok(html.includes('复制母链接'), 'single copy button label rendered');
    assert.equal(html.includes('portal-intake-hub__multi-copy'), false, 'no multi-copy wrapper for single copyable link');
    assert.equal(html.includes('portal-intake-hub__multi-tray'), false, 'no chip tray for single copyable link');
    assert.equal(html.includes('aria-expanded='), false, 'no disclosure aria-expanded on single copy button');
  });
});

test('PortalIntakeHubCard renders localized multi-link trigger, ordered chips with fallback labels, independent copied state, and preserves scope badge', () => {
  const activeNamed = makeMotherLink({
    intakeId: 'id-active-named',
    label: 'Day 1 东馆专场',
    status: 'active',
    token: TOKEN_A,
    tokenHint: 'aaaa',
    allowedEventDays: [DAY1],
    allowedHallIds: [EAST_ID],
  });
  const cappedBlank = makeMotherLink({
    intakeId: 'id-capped-blank',
    label: '   ',
    status: 'full',
    token: TOKEN_B,
    tokenHint: 'bbbb',
  });
  const activeSecond = makeMotherLink({
    intakeId: 'id-active-second',
    label: '亲友群通道',
    status: 'active',
    token: TOKEN_C,
    tokenHint: 'cccc',
  });
  const revokedIgnored = makeMotherLink({
    intakeId: 'id-revoked',
    label: '已停用入口',
    status: 'revoked',
    token: 'd'.repeat(64),
    tokenHint: 'dddd',
  });

  const expectedTriggers: Record<SupportedLocale, string> = {
    'zh-CN': '复制母链接 · 3',
    ja: '公開リンクをコピー · 3',
    en: 'Copy links · 3',
  };
  const expectedFallbacks: Record<SupportedLocale, string> = {
    'zh-CN': '公开招单入口 #bbbb',
    ja: '公開受付窓口 #bbbb',
    en: 'Public request link #bbbb',
  };

  withWindowLocation('https://skby.app', '/', () => {
    for (const locale of SUPPORTED_LOCALES) {
      withLocale(locale, () => {
        const html = renderToStaticMarkup(createElement(hubMod.PortalIntakeHubCard, {
          intakeLinks: [cappedBlank, activeNamed, revokedIgnored, activeSecond],
          eventEndsAt: null,
          eventClosed: false,
          isCopied: id => id === 'id-active-second',
          onCopy() {},
          onOpenManage() {},
          onCreateIntake() {},
          eventDays: EVENT_DAYS,
          eventHalls: EVENT_HALLS,
        }));

        assert.ok(html.includes('portal-intake-hub__multi-copy'), `${locale}: multi-copy wrapper`);
        assert.ok(html.includes('data-open="false"'), `${locale}: closed by default`);
        assert.ok(html.includes('aria-expanded="false"'), `${locale}: trigger aria-expanded=false`);
        assert.ok(html.includes(expectedTriggers[locale]), `${locale}: trigger label ${expectedTriggers[locale]}`);
        assert.ok(html.includes('portal-intake-hub__multi-tray'), `${locale}: chip tray`);
        assert.ok(html.includes('aria-hidden="true"'), `${locale}: tray aria-hidden when collapsed`);
        assert.equal(html.includes('已停用入口'), false, `${locale}: revoked link excluded`);

        // Active links precede capped links; blank label falls back to localized default label
        const idxNamed = html.indexOf('Day 1 东馆专场');
        const idxSecond = html.indexOf('亲友群通道');
        const idxFallback = html.indexOf(expectedFallbacks[locale]);
        assert.ok(idxNamed > 0 && idxSecond > idxNamed && idxFallback > idxSecond, `${locale}: active-first ordering & fallback label`);

        // Only the copied chip carries data-copied="true"; capped chip carries data-capped="true"
        assert.equal(html.split('data-copied="true"').length - 1, 1, `${locale}: independent copied feedback on 1 chip`);
        assert.equal(html.split('data-capped="true"').length - 1, 1, `${locale}: capped chip styled independently`);
        assert.equal(html.split('tabindex="-1"').length - 1, 3, `${locale}: closed chips removed from tab order`);

        // Scope badge preserved for primary link
        assert.ok(html.includes('portal-intake-chip--scope'), `${locale}: primary scope badge kept`);
      });
    }
  });
});

test('PortalIntakeHubCard source & CSS enforce iOS horizontal inline/stack expand, hover buffer, Escape/outside close, drawer/disclosure animations & reduced motion', () => {
  const hubSrc = readSource('src/components/customer-portal-links/PortalIntakeHubCard.tsx');
  const linksPageSrc = readSource('src/components/CustomerPortalLinksPage.tsx');
  const settingsSrc = readSource('src/components/customer-portal-links/EventSettingsPanel.tsx');
  const cssSrc = stripCssComments(readSource('src/components/customer-portal-links.css'));

  assert.match(hubSrc, /LEAVE_CLOSE_DELAY_MS\s*=\s*200/, 'hover leave delay ~200ms buffer');
  assert.match(hubSrc, /data-layout=\{layout\}/, 'multi-copy exposes dynamic inline/stack layout');
  assert.match(hubSrc, /measureTrayLayout/, 'measures hub room before choosing inline vs stack');
  assert.match(hubSrc, /addEventListener\('pointerdown'/, 'outside pointerdown closes tray');
  assert.match(hubSrc, /event\.key\s*!==\s*'Escape'/, 'Escape closes tray');
  assert.match(hubSrc, /onClick=\{\(\) => onCopy\(link, url\)\}/, 'chip click calls onCopy without forcing close');
  assert.match(cssSrc, /--hub-tray-ease:\s*cubic-bezier\(0\.32,\s*0\.72,\s*0,\s*1\)/, 'uses iOS spring curve for hub tray');
  assert.match(cssSrc, /\.portal-intake-hub__multi-copy\[data-layout='inline'\]\[data-open='false'\]\s*>\s*\.portal-intake-hub__multi-tray[\s\S]*?grid-template-columns:\s*minmax\(0,\s*0fr\)/, 'inline horizontal collapse uses minmax(0, 0fr)');
  assert.match(cssSrc, /@media\s*\(max-width:\s*680px\)[\s\S]*?\.portal-intake-hub__multi-tray[\s\S]*?grid-template-rows:\s*1fr/, 'mobile switches to in-flow grid-row reveal');
  assert.match(cssSrc, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.portal-intake-hub__multi-tray/, 'reduced-motion disables tray transition');
  assert.match(linksPageSrc, /viewportClassName="portal-page__drawer-viewport"/, 'PortalDrawer uses dedicated drawer viewport');
  assert.match(linksPageSrc, /backdropClassName="portal-page__drawer-backdrop"/, 'PortalDrawer uses dedicated drawer backdrop');
  assert.match(cssSrc, /\.portal-page__drawer-content\[data-starting-style\][\s\S]*?translate:\s*calc\(100%\s*\+\s*24px\)\s+0/, 'desktop drawer slides fully from right edge');
  assert.match(hubSrc, /portal-intake-hub__multi-clip/, 'multi-copy tray wraps recessed mobile bed in clip wrapper');
  assert.match(cssSrc, /\.portal-page__drawer-content\s*\{[\s\S]*?border-radius:\s*20px\s+20px\s+0\s+0/, 'mobile drawer renders as full-width bottom sheet');
  assert.match(settingsSrc, /portal-page__disclosure-collapse[\s\S]*?inert=\{!open\}/, 'SettingsDisclosure animates height while keeping collapsed fields inert');
  assert.match(cssSrc, /\.portal-page__disclosure-collapse[\s\S]*?grid-template-rows:\s*0fr/, 'disclosure uses grid-template-rows collapse animation');
  const intakePageSrc = readSource('src/components/CustomerPortalIntakePage.tsx');
  const intakeCssSrc = stripCssComments(readSource('src/components/customer-portal-intake.css'));
  assert.match(intakePageSrc, /cpi-pin-disclosure__collapse[\s\S]*?inert=\{!pinExpanded\}/, 'Handoff PIN disclosure animates smoothly both ways with inert');
  assert.match(intakeCssSrc, /\.cpi-pin-disclosure__collapse[\s\S]*?grid-template-rows:\s*0fr/, 'PIN disclosure uses grid-template-rows collapse');
  assert.match(intakeCssSrc, /@media\s*\(max-width:\s*640px\)[\s\S]*?font-size:\s*16px/, 'mobile #intake inputs stay >= 16px to prevent iOS Safari zoom');
  assert.doesNotMatch(hubSrc, COLOR_LITERAL_RE, 'PortalIntakeHubCard.tsx has zero color literals');
  assert.doesNotMatch(cssSrc, COLOR_LITERAL_RE, 'customer-portal-links.css has zero color literals');
});

/* ============================================================================
 * 2. CustomerPortalIntakePage (#intake): unified pre-claim declutter & auto-recover
 * ============================================================================ */

test('CustomerPortalIntakePage consolidates pre-claim into one airy card without SegmentedControl, verification badge, or verbose prose', () => {
  const pageSrc = readSource('src/components/CustomerPortalIntakePage.tsx');
  assert.equal(pageSrc.includes('SegmentedControl'), false, 'SegmentedControl removed from #intake');

  const snapshot = makeSnapshot({
    verificationMode: 'passcode',
    allowedEventDays: [DAY1, DAY2],
    allowedHalls: [
      { id: EAST_ID, name: '東1ホール', venueName: '東京ビッグサイト' },
      { id: WEST_ID, name: '西1ホール', venueName: '東京ビッグサイト' },
    ],
    notice: {
      title: '填写前请确认',
      body: '仅接 **东馆与西馆** 需求。',
      images: [],
      version: 1,
      contentHash: 'h1',
    },
  });

  const html = withLocale('zh-CN', () =>
    renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
      hash: `#intake=${TOKEN_A}`,
      initialSnapshot: snapshot,
    })),
  );

  // Single unified main card
  assert.equal(html.split('cpi-card--unified').length - 1, 1, 'exactly one unified primary card');
  assert.ok(html.includes('C109 冬季同人展'));
  assert.ok(html.includes('cpi-event__team') && html.includes('星屑代购队'));

  // Redundant verification badge & verbose helper prose removed
  assert.equal(html.includes(portalIntakeZh.intakeVerifyPasscode), false, 'no passcode verification badge pill');
  assert.equal(html.includes(portalIntakeZh.intakeVerifyNone), false, 'no none verification badge pill');
  assert.equal(html.includes(portalIntakeZh.intakeAccessEditable), false, 'no redundant editable pill');
  assert.equal(html.includes(portalIntakeZh.intakeClaimNameHint), false, 'no verbose claim name hint');

  // Single-line muted scope caption replaces bulky .cpi-scope box; venue named once across its halls
  assert.ok(html.includes('class="cpi-scope-caption"'), 'renders quiet single-line scope caption');
  assert.equal(html.includes('class="cpi-scope"'), false, 'legacy boxed .cpi-scope panel removed');
  assert.ok(html.includes('开放范围：'), 'localized scope prefix');
  assert.ok(html.includes('東京ビッグサイト · 東1ホール、西1ホール'), 'groups same-venue halls cleanly');

  // Notice markdown & passcode field with 暗号 wording
  assert.ok(html.includes('cpi-notice__markdown') && html.includes('<strong>东馆与西馆</strong>'));
  assert.ok(html.includes('暗号验证'), 'uses 暗号验证 label');
  assert.ok(html.includes('请输入主办方提供的领取暗号'), 'uses 暗号 placeholder');
  assert.ok(html.includes('aria-label="显示暗号"'), 'uses 暗号 toggle aria-label');
  assert.equal(html.includes('口令'), false, 'zero 口令 in rendered zh-CN page');

  // Quiet footer link to recover
  assert.ok(html.includes('cpi-card__footer') && html.includes(portalIntakeZh.intakeFooterToRecover));
});

test('CustomerPortalIntakePage omits scope caption when unrestricted and jumps straight to recover when unavailable but recoverable', () => {
  const unrestrictedHtml = withLocale('en', () =>
    renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
      hash: `#intake=${TOKEN_A}`,
      initialSnapshot: makeSnapshot({
        allowedEventDays: null,
        allowedHalls: null,
        verificationMode: 'qa',
        verificationQuestion: 'What is our circle name?',
        canRecoverExisting: false,
      }),
    })),
  );
  assert.equal(unrestrictedHtml.includes('cpi-scope-caption'), false, 'unrestricted link takes zero scope caption space');
  assert.equal(unrestrictedHtml.includes('cpi-card__footer'), false, 'no recover footer link when canRecoverExisting is false');
  assert.ok(unrestrictedHtml.includes('What is our circle name?'), 'Q&A question preserved');

  // Unavailable + canRecoverExisting -> directly lands on recover form with concise status note and no dead footer switch
  const directRecoverHtml = withLocale('zh-CN', () =>
    renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
      hash: `#intake=${TOKEN_A}`,
      initialSnapshot: makeSnapshot({
        available: false,
        unavailableReason: 'claim_limit_reached',
        canRecoverExisting: true,
        verificationMode: 'passcode',
      }),
    })),
  );
  assert.ok(directRecoverHtml.includes('id="cpi-recover-name"'), 'directly renders recover name input');
  assert.ok(directRecoverHtml.includes('id="cpi-recover-pin"'), 'directly renders recover 6-digit PIN input');
  assert.equal(directRecoverHtml.includes('id="cpi-claim-name"'), false, 'does not show closed claim form');
  assert.ok(directRecoverHtml.includes(portalIntakeZh.intakeUnavailableClaimLimit), 'shows concise unavailable reason');
  assert.equal(directRecoverHtml.includes(portalIntakeZh.intakeRecoverDesc), false, 'no verbose recover prose');
  assert.equal(directRecoverHtml.includes('cpi-card__footer'), false, 'no dead switch back to closed claim form');

  // Remembered device claim still renders compact quick-return card
  const remembered: RememberedIntakeClaim = {
    token: CHILD_TOKEN,
    linkId: '00000000-0000-4000-8000-000000000701',
    customerName: '小明',
    baseName: '小明',
    nameSuffix: '',
    claimedAt: '2026-12-10T00:00:00.000Z',
  };
  const resumeHtml = withLocale('ja', () =>
    renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
      hash: `#intake=${TOKEN_A}`,
      initialSnapshot: makeSnapshot(),
      initialRemembered: remembered,
    })),
  );
  assert.ok(resumeHtml.includes('cpi-card--resume') && resumeHtml.includes('小明'));
  assert.equal(resumeHtml.includes(portalIntakeJa.intakeResumeDesc), false, 'resume card omits verbose paragraph');
});

/* ============================================================================
 * 3. CustomerPortalIntakePage Handoff: focal CTA + short link bar + folded PIN + inline collision
 * ============================================================================ */

test('CustomerPortalIntakePage handoff prioritizes enter CTA and single-line link copy bar, folds optional PIN, and inlines collision suffix', () => {
  const expectedUrl = buildCustomerPortalUrl('https://skby.app', '/', CHILD_TOKEN);

  withWindowLocation('https://skby.app', '/', () => {
    for (const locale of SUPPORTED_LOCALES) {
      withLocale(locale, () => {
        const html = renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
          hash: `#intake=${TOKEN_A}`,
          initialSnapshot: makeSnapshot(),
          initialClaimResult: makeClaimSuccess({
            customerName: '小明 #A3F7',
            baseName: '小明',
            nameSuffix: 'A3F7',
            hasCollision: true,
          }),
        }));

        // Collision suffix rendered inline next to name without duplicating #A3F7 or stacking .cpi-alert--info
        assert.ok(html.includes('cpi-handoff__suffix') && html.includes('#A3F7'), `${locale}: inline suffix pill`);
        assert.ok(html.includes('cpi-handoff__identity-note'), `${locale}: quiet inline collision explanation`);
        assert.equal(html.includes('cpi-alert--info'), false, `${locale}: bulky info alert box removed`);
        assert.ok(html.includes('>小明<'), `${locale}: trailing #suffix stripped so name does not repeat it`);

        // Focal primary CTA + single-line short link copy bar appear before recovery PIN disclosure
        const ctaIdx = html.indexOf('cpi-handoff__cta');
        const barIdx = html.indexOf('cpi-link-bar');
        const pinIdx = html.indexOf('cpi-pin-disclosure');
        assert.ok(ctaIdx > 0 && barIdx > ctaIdx && pinIdx > barIdx, `${locale}: CTA -> link bar -> folded PIN order`);
        assert.ok(html.includes(expectedUrl), `${locale}: link bar displays buildCustomerPortalUrl output`);

        // Optional 6-digit recovery PIN is collapsed by default
        assert.ok(html.includes('aria-expanded="false"'), `${locale}: PIN disclosure collapsed by default`);
        assert.ok(html.includes('aria-controls="cpi-handoff-pin-panel"'), `${locale}: disclosure controls panel id`);
        assert.equal(html.includes('id="cpi-handoff-pin"'), false, `${locale}: PIN input hidden until expanded`);
      });
    }

    // Non-collision claim shows clean name without suffix pill or note
    const cleanHtml = withLocale('zh-CN', () =>
      renderToStaticMarkup(createElement(intakePageMod.CustomerPortalIntakePage, {
        hash: `#intake=${TOKEN_A}`,
        initialSnapshot: makeSnapshot(),
        initialClaimResult: makeClaimSuccess({ customerName: '小红', hasCollision: false, nameSuffix: '' }),
      })),
    );
    assert.ok(cleanHtml.includes('>小红<'));
    assert.equal(cleanHtml.includes('cpi-handoff__suffix'), false);
    assert.equal(cleanHtml.includes('cpi-handoff__identity-note'), false);
  });
});

/* ============================================================================
 * 4. i18n「暗号」unification, trilingual parity, line cap, and CSS token hygiene
 * ============================================================================ */

test('portal-intake and tasks-portal-rules enforce zh-CN 暗号 wording, trilingual parity, <=350 line cap, and zero color literals', () => {
  // Zero 口令 in owned zh-CN files
  const portalIntakeZhSrc = readSource('src/i18n/portal-intake-zh.ts');
  const rulesZhSrc = readSource('src/i18n/tasks-portal-rules-zh.ts');
  assert.doesNotMatch(portalIntakeZhSrc, /口令/, 'portal-intake-zh.ts must use 暗号 instead of 口令');
  assert.doesNotMatch(rulesZhSrc, /口令/, 'tasks-portal-rules-zh.ts must not contain 口令');
  assert.ok(tasksPortalRulesZh.cpeIntakeDefaultHeading.includes('暗号'));

  // Trilingual parity + placeholder parity for both owned catalogs
  for (const [label, zh, ja, en] of [
    ['portal-intake', portalIntakeZh, portalIntakeJa, portalIntakeEn],
    ['tasks-portal-rules', tasksPortalRulesZh, tasksPortalRulesJa, tasksPortalRulesEn],
  ] as const) {
    const keys = Object.keys(zh).sort();
    assert.deepEqual(Object.keys(ja).sort(), keys, `${label}: ja keys match zh`);
    assert.deepEqual(Object.keys(en).sort(), keys, `${label}: en keys match zh`);
    for (const key of keys) {
      const z = (zh as Record<string, string>)[key]!;
      const j = (ja as Record<string, string>)[key]!;
      const e = (en as Record<string, string>)[key]!;
      assert.ok(z.trim() && j.trim() && e.trim(), `${label}.${key} non-empty`);
      assert.deepEqual(placeholders(j), placeholders(z), `${label}.${key} ja placeholders`);
      assert.deepEqual(placeholders(e), placeholders(z), `${label}.${key} en placeholders`);
    }
  }

  // Newly added Wave N keys must be distinctly localized in ja and en
  const waveNPortalKeys = [
    'intakeOpenRangePrefix',
    'intakeFooterToRecover',
    'intakeFooterToClaim',
    'intakeHandoffCollisionInline',
    'intakeCopyShort',
    'intakePinCollapseBtn',
  ] as const;
  for (const key of waveNPortalKeys) {
    assert.notEqual(portalIntakeJa[key], portalIntakeZh[key], `portal-intake.${key} ja translated`);
    assert.notEqual(portalIntakeEn[key], portalIntakeZh[key], `portal-intake.${key} en translated`);
  }
  const waveNRulesKeys = ['cplIntakeHubCopyMulti', 'cplIntakeHubCopyTrayAria', 'cplIntakeHubCopyChipAria'] as const;
  for (const key of waveNRulesKeys) {
    assert.notEqual(tasksPortalRulesJa[key], tasksPortalRulesZh[key], `tasks-portal-rules.${key} ja translated`);
    assert.notEqual(tasksPortalRulesEn[key], tasksPortalRulesZh[key], `tasks-portal-rules.${key} en translated`);
  }

  // Portal i18n file line limit
  for (const rel of ['src/i18n/portal-intake-zh.ts', 'src/i18n/portal-intake-ja.ts', 'src/i18n/portal-intake-en.ts']) {
    assert.ok(countLines(rel) <= 350, `${rel} must stay <= 350 lines`);
  }

  // Zero color literals in CustomerPortalIntakePage & CSS + reduced motion support
  const intakeTsx = readSource('src/components/CustomerPortalIntakePage.tsx');
  const intakeCss = stripCssComments(readSource('src/components/customer-portal-intake.css'));
  assert.doesNotMatch(intakeTsx, COLOR_LITERAL_RE, 'CustomerPortalIntakePage.tsx has zero color literals');
  assert.doesNotMatch(intakeCss, COLOR_LITERAL_RE, 'customer-portal-intake.css has zero color literals');
  assert.match(intakeCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.cpi-pin-disclosure__panel/, 'reduced motion disables disclosure panel animation');
});

test('PortalIntakeHubCard disambiguates duplicate nonempty mother-link labels with token hints and scope details', () => {
  const dupA = makeMotherLink({
    intakeId: '00000000-0000-4000-8000-000000000311',
    label: 'C109 常规委托',
    token: TOKEN_A,
    tokenHint: 'aaaa',
    allowedEventDays: [DAY1],
  });
  const dupB = makeMotherLink({
    intakeId: '00000000-0000-4000-8000-000000000312',
    label: 'C109 常规委托',
    token: TOKEN_B,
    tokenHint: 'bbbb',
    allowedEventDays: [DAY2],
  });
  const html = withWindowLocation('https://skby.app', '/', () =>
    withLocale('zh-CN', () => renderToStaticMarkup(createElement(hubMod.PortalIntakeHubCard, {
      intakeLinks: [dupA, dupB],
      eventClosed: false,
      isCopied: () => false,
      onCopy() {},
      onOpenManage() {},
      onCreateIntake() {},
      eventDays: EVENT_DAYS,
      eventHalls: EVENT_HALLS,
    }))),
  );
  assert.ok(html.includes('C109 常规委托 · #aaaa'), 'duplicate label A includes token hint');
  assert.ok(html.includes('C109 常规委托 · #bbbb'), 'duplicate label B includes token hint');
});
