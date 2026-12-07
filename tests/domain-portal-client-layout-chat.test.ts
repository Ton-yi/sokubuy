import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { CustomerPortalAuthorizedChatRoom } from '../src/lib/customer-portal.ts';

let server: ViteDevServer;
let portalPageMod: typeof import('../src/components/CustomerPortalPage.tsx');
let chatPanelMod: typeof import('../src/components/CustomerPortalChatPanel.tsx');

const DAYS = ['2026-12-30', '2026-12-31'] as const;

const ROOMS: readonly CustomerPortalAuthorizedChatRoom[] = [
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
    label: '第 1 天现场',
    permission: 'read',
    canSend: false,
  },
  {
    roomId: '10000000-0000-4000-8000-000000000003',
    kind: 'venue',
    eventDay: '2026-12-31',
    venueId: '20000000-0000-4000-8000-000000000001',
    label: '东馆',
    permission: 'write',
    canSend: true,
  },
];

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  portalPageMod = (await server.ssrLoadModule('/src/components/CustomerPortalPage.tsx')) as
    typeof import('../src/components/CustomerPortalPage.tsx');
  chatPanelMod = (await server.ssrLoadModule('/src/components/CustomerPortalChatPanel.tsx')) as
    typeof import('../src/components/CustomerPortalChatPanel.tsx');
});

after(() => server.close());

function extractRoomTabButtons(html: string): string[] {
  return html.match(/<button\b[^>]*class="portal-chat__room-pill"[\s\S]*?<\/button>/g) ?? [];
}

test('formatPortalExpiryTokyo formats valid timestamps strictly as YYYY-MM-DD HH:MM in Asia/Tokyo', () => {
  const { formatPortalExpiryTokyo } = portalPageMod;
  const strictRe = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

  const preMidnight = formatPortalExpiryTokyo('2026-12-31T14:59:00.000Z');
  assert.equal(preMidnight, '2026-12-31 23:59');
  assert.match(preMidnight!, strictRe);

  // UTC 15:00 rolls over to 00:00 next year in Asia/Tokyo (must never format as 24:00).
  const midnightRollover = formatPortalExpiryTokyo('2026-12-31T15:00:00.000Z');
  assert.equal(midnightRollover, '2027-01-01 00:00');
  assert.match(midnightRollover!, strictRe);

  const explicitJst = formatPortalExpiryTokyo('2026-01-02T00:05:00+09:00');
  assert.equal(explicitJst, '2026-01-02 00:05');
  assert.match(explicitJst!, strictRe);

  assert.equal(formatPortalExpiryTokyo(null), null);
  assert.equal(formatPortalExpiryTokyo(undefined), null);
  assert.equal(formatPortalExpiryTokyo(''), null);
  assert.equal(formatPortalExpiryTokyo('   '), null);
  assert.equal(formatPortalExpiryTokyo('not-a-timestamp'), null);
});

test('PortalTopbarNoticeSlot and PortalNoticeExpiryBar handle notice + expiry branches cleanly', () => {
  const { PortalTopbarNoticeSlot, PortalNoticeExpiryBar } = portalPageMod;
  const expiresAt = '2026-12-31T14:59:00.000Z';

  // 1. Notice present + expiry present: topbar keeps notice button; dialog bar shows formatted expiry.
  const desktopNoticeHtml = renderToStaticMarkup(
    createElement(PortalTopbarNoticeSlot, {
      scene: 'crisp',
      isMobileTouch: false,
      hasNotice: true,
      expiresAt,
      onOpenNotice() {},
    }),
  );
  assert.match(desktopNoticeHtml, /<button\b/);
  assert.match(desktopNoticeHtml, /customer-portal__notice-trigger/);
  assert.match(desktopNoticeHtml, /填写须知/);
  assert.equal(desktopNoticeHtml.includes('customer-portal__expiry-pill'), false);
  assert.equal(desktopNoticeHtml.includes('2026-12-31 23:59'), false);

  const mobileNoticeHtml = renderToStaticMarkup(
    createElement(PortalTopbarNoticeSlot, {
      scene: 'expressive',
      isMobileTouch: true,
      hasNotice: true,
      expiresAt,
      onOpenNotice() {},
    }),
  );
  assert.match(mobileNoticeHtml, /customer-portal__notice-trigger/);
  assert.equal(mobileNoticeHtml.includes('>填写须知<'), false);

  const dialogExpiryHtml = renderToStaticMarkup(
    createElement(PortalNoticeExpiryBar, { expiresAt }),
  );
  assert.match(dialogExpiryHtml, /customer-portal-notice-dialog__expiry/);
  assert.match(dialogExpiryHtml, /链接有效至/);
  assert.match(dialogExpiryHtml, /<time[^>]*>2026-12-31 23:59<\/time>/);

  // 2. Notice present + no expiry: dialog expiry bar renders nothing.
  assert.equal(renderToStaticMarkup(createElement(PortalNoticeExpiryBar, { expiresAt: null })), '');
  assert.equal(renderToStaticMarkup(createElement(PortalNoticeExpiryBar, { expiresAt: 'invalid' })), '');

  // 3. No notice + expiry present: topbar renders read-only YYYY-MM-DD HH:MM pill (not a button).
  for (const isMobileTouch of [false, true]) {
    const expirySlotHtml = renderToStaticMarkup(
      createElement(PortalTopbarNoticeSlot, {
        scene: isMobileTouch ? 'expressive' : 'crisp',
        isMobileTouch,
        hasNotice: false,
        expiresAt,
        onOpenNotice() {},
      }),
    );
    assert.equal(expirySlotHtml.includes('<button'), false);
    assert.equal(expirySlotHtml.includes('填写须知'), false);
    assert.match(expirySlotHtml, /<span[^>]*class="customer-portal__expiry-pill ui-num"/);
    assert.match(expirySlotHtml, /<time dateTime="2026-12-31T14:59:00\.000Z">2026-12-31 23:59<\/time>/);
    const visibleText = expirySlotHtml.replace(/<[^>]+>/g, '').trim();
    assert.equal(visibleText, '2026-12-31 23:59');
  }

  // 4. No notice + no expiry: renders zero empty placeholder.
  assert.equal(
    renderToStaticMarkup(
      createElement(PortalTopbarNoticeSlot, {
        scene: 'crisp',
        isMobileTouch: false,
        hasNotice: false,
        expiresAt: null,
        onOpenNotice() {},
      }),
    ),
    '',
  );
});

test('PortalChatRoomTabs renders full metadata only on the selected chip and label-only on unselected chips', () => {
  const { PortalChatRoomTabs } = chatPanelMod;

  // Main room selected: full metadata on room 0, compact label-only on rooms 1 and 2.
  const htmlMainSelected = renderToStaticMarkup(
    createElement(PortalChatRoomTabs, {
      rooms: ROOMS,
      days: DAYS,
      selectedRoomId: ROOMS[0]!.roomId,
      onSelectRoom() {},
      className: 'customer-portal__chat-rooms',
    }),
  );
  assert.match(htmlMainSelected, /portal-chat__rooms customer-portal__chat-rooms/);
  const mainButtons = extractRoomTabButtons(htmlMainSelected);
  assert.equal(mainButtons.length, 3);

  // Selected main room has kind + label + perm (no day for main room).
  assert.match(mainButtons[0]!, /aria-selected="true"/);
  assert.match(mainButtons[0]!, /data-selected="true"/);
  assert.equal(mainButtons[0]!.includes('data-compact'), false);
  assert.match(mainButtons[0]!, /portal-chat__room-kind">主聊天室</);
  assert.match(mainButtons[0]!, /portal-chat__room-label">主聊天室</);
  assert.match(mainButtons[0]!, /portal-chat__room-perm"[^>]*>可发言</);

  // Unselected day & venue rooms render ONLY room.label (no kind/day/perm spans), while keeping aria-label + title.
  for (const [idx, expectedLabel] of [[1, '第 1 天现场'], [2, '东馆']] as const) {
    const btn = mainButtons[idx]!;
    assert.match(btn, /aria-selected="false"/);
    assert.match(btn, /data-compact="true"/);
    assert.equal(btn.includes('portal-chat__room-kind'), false);
    assert.equal(btn.includes('portal-chat__room-day'), false);
    assert.equal(btn.includes('portal-chat__room-perm'), false);
    assert.match(btn, /title="[^"]+"/);
    assert.equal(btn.replace(/<[^>]+>/g, '').trim(), expectedLabel);
  }

  // Switch selection to day room while sending: day room shows full info (kind/date/label/仅查看) and stays enabled; others disabled & label-only.
  const htmlDaySelected = renderToStaticMarkup(
    createElement(PortalChatRoomTabs, {
      rooms: ROOMS,
      days: DAYS,
      selectedRoomId: ROOMS[1]!.roomId,
      sendingRoomId: ROOMS[1]!.roomId,
      onSelectRoom() {},
    }),
  );
  const dayButtons = extractRoomTabButtons(htmlDaySelected);
  assert.equal(dayButtons.length, 3);

  assert.match(dayButtons[1]!, /aria-selected="true"/);
  assert.equal(dayButtons[1]!.includes('disabled'), false);
  assert.match(dayButtons[1]!, /portal-chat__room-kind">活动日</);
  assert.match(dayButtons[1]!, /portal-chat__room-day ui-num">第 1 天 · 12\/30</);
  assert.match(dayButtons[1]!, /portal-chat__room-label">第 1 天现场</);
  assert.match(dayButtons[1]!, /portal-chat__room-perm"[^>]*>仅查看</);

  for (const [idx, expectedLabel] of [[0, '主聊天室'], [2, '东馆']] as const) {
    const btn = dayButtons[idx]!;
    assert.match(btn, /disabled/);
    assert.match(btn, /data-compact="true"/);
    assert.equal(btn.includes('portal-chat__room-kind'), false);
    assert.equal(btn.includes('portal-chat__room-day'), false);
    assert.equal(btn.includes('portal-chat__room-perm'), false);
    assert.equal(btn.replace(/<[^>]+>/g, '').trim(), expectedLabel);
  }
});

test('CustomerPortalPage and stylesheets enforce footer removal, detail scroll chaining, and chat viewport lock invariants', () => {
  const portalPageSource = readFileSync(new URL('../src/components/CustomerPortalPage.tsx', import.meta.url), 'utf8');
  const portalCss = readFileSync(new URL('../src/components/customer-portal.css', import.meta.url), 'utf8');
  const chatCss = readFileSync(new URL('../src/components/customer-portal-chat.css', import.meta.url), 'utf8');

  // 1. Page footer removed from TSX and CSS.
  assert.equal(portalPageSource.includes('customer-portal__footer'), false);
  assert.equal(portalCss.includes('.customer-portal__footer'), false);
  assert.equal(chatCss.includes('.customer-portal__footer'), false);

  // 2. Notice dialog wires expiresAt into PortalNoticeExpiryBar, and topbar uses PortalTopbarNoticeSlot.
  assert.match(portalPageSource, /<PortalNoticeExpiryBar expiresAt=\{expiresAt\} \/>/);
  assert.match(portalPageSource, /<PortalNoticeDialog[\s\S]*expiresAt=\{portal\.expiresAt\}/);
  assert.match(portalPageSource, /<PortalTopbarNoticeSlot[\s\S]*hasNotice=\{Boolean\(activeNotice\)\}/);

  // 3. Desktop view bar places PortalChatRoomTabs on the same row when effectiveTab === 'chat' and hides duplicate panel strip.
  assert.match(portalPageSource, /className="customer-portal__view-bar"[\s\S]*effectiveTab === 'chat'[\s\S]*<PortalChatRoomTabs[\s\S]*className="customer-portal__chat-rooms"/);
  assert.match(portalPageSource, /hideRoomTabs=\{!isMobileTouch\}/);

  // 4. Right detail panel hides scrollbars and enables vertical scroll chaining to outer page.
  const detailRuleMatch = portalCss.match(/\.customer-portal__detail\s*\{[\s\S]*?\}/);
  assert.ok(detailRuleMatch, '.customer-portal__detail rule exists');
  assert.match(detailRuleMatch[0], /scrollbar-width:\s*none/);
  assert.match(detailRuleMatch[0], /overscroll-behavior-y:\s*auto/);
  assert.equal(detailRuleMatch[0].includes('overscroll-behavior: contain'), false);
  assert.match(portalCss, /\.customer-portal__detail::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/);

  // 5. Desktop room strip right-aligns via margin-left: auto without overflow-clipping justify-content: flex-end.
  assert.match(portalCss, /\.customer-portal__chat-rooms\s*\{[\s\S]*margin-left:\s*auto;/);
  const roomsRuleMatch = chatCss.match(/\.portal-chat__rooms\s*\{[\s\S]*?\}/);
  assert.ok(roomsRuleMatch, '.portal-chat__rooms rule exists');
  assert.match(roomsRuleMatch[0], /flex-wrap:\s*nowrap/);
  assert.match(roomsRuleMatch[0], /scrollbar-width:\s*none/);
  assert.equal(roomsRuleMatch[0].includes('justify-content: flex-end'), false);

  // 6. Full-viewport lock in chat tab prevents outer page scrolling while transcript scrolls internally,
  //    suppressing demand/onboarding banners on chat tab and keeping composer reachable on short viewports.
  assert.match(portalPageSource, /\{effectiveTab === 'demands' && <>[\s\S]*PortalIntakeWelcomeBanner[\s\S]*<\/>\}/);
  assert.match(chatCss, /html:has\(\.customer-portal\[data-active-tab='chat'\]\)[\s\S]*overflow:\s*hidden/);
  assert.match(chatCss, /\.customer-portal\[data-active-tab='chat'\]\s*\{[\s\S]*height:\s*100dvh;[\s\S]*overflow:\s*hidden;/);
  assert.match(chatCss, /\.customer-portal\[data-active-tab='chat'\]\s+\.portal-chat__shell\s*\{[\s\S]*overflow:\s*hidden auto;/);
  assert.match(chatCss, /\.customer-portal\[data-active-tab='chat'\]\s+\.portal-chat__transcript\s*\{[\s\S]*flex:\s*1 1 0;[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto;/);
});
