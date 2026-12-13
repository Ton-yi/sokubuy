import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createOptimisticSendEntry,
  markOptimisticSendFailed,
  markOptimisticSendRetrying,
  reconcileOptimisticSendEntries,
  type OptimisticSendEntry,
} from '../src/lib/field-chat-send-state.ts';

function readWorktreeFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function extractBalancedMediaBlocks(css: string, predicate: (header: string) => boolean): string {
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const start = css.indexOf('@media', cursor);
    if (start < 0) break;
    const openBrace = css.indexOf('{', start);
    if (openBrace < 0) break;
    const header = css.slice(start, openBrace);
    let depth = 1;
    let index = openBrace + 1;
    while (index < css.length && depth > 0) {
      const ch = css[index];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      index += 1;
    }
    if (predicate(header)) {
      blocks.push(css.slice(openBrace + 1, Math.max(openBrace + 1, index - 1)));
    }
    cursor = index;
  }
  return blocks.join('\n');
}

// ============================================================================
// C4-3: Optimistic Send State Pure Helpers
// ============================================================================

test('optimistic send state helpers create, fail, retry, and reconcile entries immutably', () => {
  const first: OptimisticSendEntry = createOptimisticSendEntry({
    operationId: 'op-1',
    roomOrTaskKey: 'room-a',
    body: '东1排队中',
    createdAt: '2026-12-30T01:00:00.000Z',
  });
  assert.equal(first.operationId, 'op-1');
  assert.equal(first.roomOrTaskKey, 'room-a');
  assert.equal(first.body, '东1排队中');
  assert.equal(first.createdAt, '2026-12-30T01:00:00.000Z');
  assert.equal(first.imageCount, 0);
  assert.equal(first.status, 'sending');
  assert.equal(first.errorMessage, undefined);

  const second = createOptimisticSendEntry({
    operationId: 'op-2',
    roomOrTaskKey: 'room-a',
    body: '附图确认',
    createdAt: '2026-12-30T01:00:05.000Z',
    imageCount: 2,
  });
  assert.equal(second.imageCount, 2);
  assert.equal(second.status, 'sending');

  const initial: readonly OptimisticSendEntry[] = [first, second];

  // Failing op-1 updates only op-1 without mutating input array or items.
  const afterFail = markOptimisticSendFailed(initial, 'op-1', '网络连接超时');
  assert.notEqual(afterFail, initial);
  assert.equal(first.status, 'sending');
  assert.equal(first.errorMessage, undefined);
  assert.equal(afterFail[0]?.status, 'failed');
  assert.equal(afterFail[0]?.errorMessage, '网络连接超时');
  assert.equal(afterFail[1]?.status, 'sending');
  assert.equal(afterFail[1]?.errorMessage, undefined);

  // Unknown operationId leaves entries intact.
  const unchanged = markOptimisticSendFailed(afterFail, 'op-missing', 'ignored');
  assert.equal(unchanged.length, 2);
  assert.equal(unchanged[0]?.status, 'failed');
  assert.equal(unchanged[1]?.status, 'sending');

  // Retrying op-1 resets status back to sending and clears errorMessage immutably.
  const afterRetry = markOptimisticSendRetrying(afterFail, 'op-1');
  assert.notEqual(afterRetry, afterFail);
  assert.equal(afterFail[0]?.status, 'failed');
  assert.equal(afterRetry[0]?.status, 'sending');
  assert.equal(afterRetry[0]?.errorMessage, undefined);
  assert.equal(afterRetry[1]?.status, 'sending');

  // Reconciling removes confirmed operations whether sending or failed (e.g. realtime arrived after HTTP timeout).
  const mixed = markOptimisticSendFailed(afterRetry, 'op-2', '发送结果未确认');
  const afterConfirmOne = reconcileOptimisticSendEntries(mixed, new Set(['op-2']));
  assert.deepEqual(
    afterConfirmOne.map(entry => entry.operationId),
    ['op-1'],
  );

  const afterConfirmNone = reconcileOptimisticSendEntries(afterConfirmOne, new Set());
  assert.deepEqual(
    afterConfirmNone.map(entry => entry.operationId),
    ['op-1'],
  );

  const afterConfirmAll = reconcileOptimisticSendEntries(mixed, new Set(['op-1', 'op-2']));
  assert.deepEqual(afterConfirmAll, []);
});

// ============================================================================
// C4-3: FieldChat & FieldTaskComments Motion + Left-Side Sending Spinner
// ============================================================================

test('FieldChat wires optimistic sending/retry state, left-side loading spinner, and upward enter animation with reduced-motion fallback', () => {
  const chatSource = readWorktreeFile('src/components/FieldChat.tsx');
  const chatCss = readWorktreeFile('src/components/field-chat.css');

  assert.match(chatSource, /field-chat-send-state\.ts/, 'FieldChat must import field-chat-send-state helpers');
  assert.match(chatSource, /createOptimisticSendEntry/, 'FieldChat must create optimistic send entries');
  assert.match(chatSource, /markOptimisticSendFailed/, 'FieldChat must transition optimistic entries to failed state');
  assert.match(chatSource, /markOptimisticSendRetrying/, 'FieldChat must support retrying failed optimistic entries');
  assert.match(chatSource, /reconcileOptimisticSendEntries/, 'FieldChat must reconcile optimistic entries when server confirms');
  assert.match(chatSource, /data-send-state/, 'FieldChat must expose data-send-state on optimistic message bubbles');
  assert.match(chatSource, /data-enter|field-chat-message--enter|data-message-enter/, 'FieldChat must mark newly added messages for upward enter animation');
  assert.match(chatSource, /spinner|sending-indicator|send-status/i, 'FieldChat must render compact sending spinner/status beside bubble');
  assert.match(chatSource, /重试/, 'FieldChat must expose a retry control on failed optimistic messages');

  // Upward enter animation (positive Y -> 0) and spinner animation.
  assert.match(
    chatCss,
    /@keyframes\s+[\w-]*(?:message|enter|in|rise)[\w-]*\s*\{[\s\S]*?translate(?:3d|Y)\([^)]*(?:[1-9]\d*(?:\.\d+)?px|0?\.[1-9]\d*rem)[\s\S]*?(?:translate(?:3d|Y)\([^)]*0|transform\s*:\s*none)/,
    'field-chat.css must define an upward enter @keyframes animation for new messages',
  );
  const hasCssSpinner = /@keyframes\s+[\w-]*spin[\w-]*\s*\{[\s\S]*?rotate\((?:360deg|1turn)\)/.test(chatCss);
  const hasUtilitySpinner = /\banimate-spin\b/.test(chatSource);
  assert.ok(
    hasCssSpinner || hasUtilitySpinner,
    'FieldChat must provide a compact spinning loading animation via CSS keyframes or animate-spin',
  );
  assert.match(
    chatCss,
    /\[data-send-state=['"]?sending['"]?\][\s\S]*?\.field-chat-bubble|\.field-chat-bubble[\s\S]*?\[data-send-state=['"]?sending['"]?\]/,
    'field-chat.css must style sending bubble as muted/grayed',
  );
  assert.match(
    chatCss,
    /\[data-send-state=['"]?failed['"]?\]/,
    'field-chat.css must style failed optimistic message state',
  );

  // Reduced motion fallback must cover the message enter animation.
  const reducedMotionCss = extractBalancedMediaBlocks(chatCss, header => /prefers-reduced-motion\s*:\s*reduce/.test(header));
  assert.ok(reducedMotionCss.length > 0, 'field-chat.css must define @media (prefers-reduced-motion: reduce)');
  assert.match(
    reducedMotionCss,
    /field-chat-message[\s\S]*?animation\s*:\s*none|animation\s*:\s*none[\s\S]*?field-chat-message/,
    'prefers-reduced-motion must disable new message enter animation',
  );
});

test('FieldTaskComments wires optimistic sending/retry state, left-side loading spinner, and upward enter animation with reduced-motion fallback', () => {
  const commentsSource = readWorktreeFile('src/components/FieldTaskComments.tsx');
  const commentsCss = readWorktreeFile('src/components/field-task-comments.css');
  const chatCss = readWorktreeFile('src/components/field-chat.css');
  const combinedCss = `${chatCss}\n${commentsCss}`;

  assert.match(commentsSource, /field-chat-send-state\.ts/, 'FieldTaskComments must import field-chat-send-state helpers');
  assert.match(commentsSource, /createOptimisticSendEntry/, 'FieldTaskComments must create optimistic comment entries');
  assert.match(commentsSource, /markOptimisticSendFailed/, 'FieldTaskComments must mark failed optimistic comments');
  assert.match(commentsSource, /markOptimisticSendRetrying/, 'FieldTaskComments must support retrying failed comments');
  assert.match(commentsSource, /reconcileOptimisticSendEntries/, 'FieldTaskComments must reconcile confirmed comments');
  assert.match(commentsSource, /data-send-state/, 'FieldTaskComments must expose data-send-state on optimistic comments');
  assert.match(
    commentsSource,
    /data-enter|field-chat-message--enter|field-task-comment--enter|data-message-enter/,
    'FieldTaskComments must mark newly added comments for upward enter animation',
  );
  assert.match(commentsSource, /spinner|sending-indicator|send-status/i, 'FieldTaskComments must render compact sending spinner/status beside comment');
  assert.match(commentsSource, /重试/, 'FieldTaskComments must render a clear retry action on failed optimistic comments');

  assert.match(combinedCss, /\[data-send-state=['"]?sending['"]?\]/, 'CSS must style sending comments as muted/grayed');
  const reducedMotionCss = extractBalancedMediaBlocks(combinedCss, header => /prefers-reduced-motion\s*:\s*reduce/.test(header));
  assert.match(
    reducedMotionCss,
    /field-(?:chat-message|task-comment)[\s\S]*?animation\s*:\s*none/,
    'prefers-reduced-motion must disable comment enter animation',
  );
});

// ============================================================================
// C3-4: CustomerPortalChatPanel Redundant Hint Removal & Compact Layout
// ============================================================================

test('CustomerPortalChatPanel removes the three redundant hints and maximizes vertical message feed area', () => {
  const portalChatSource = readWorktreeFile('src/components/CustomerPortalChatPanel.tsx');
  const portalChatCss = readWorktreeFile('src/components/customer-portal-chat.css');

  // 1. Bottom-right character count UI removed (while keeping MAX_CHAT_BODY submit guard intact).
  assert.equal(portalChatSource.includes('portal-chat__char-count'), false, 'bottom-right char count element must be removed');
  assert.equal(portalChatSource.includes('{draftLength} / {MAX_CHAT_BODY}'), false, 'bottom-right draftLength / MAX_CHAT_BODY text must be removed');
  assert.equal(portalChatCss.includes('.portal-chat__char-count'), false, 'unused .portal-chat__char-count CSS must be removed');
  assert.match(portalChatSource, /MAX_CHAT_BODY/, 'functional MAX_CHAT_BODY validation guard must remain');

  // 2. Bottom composer speaking/guidance hint removed.
  assert.equal(portalChatSource.includes('portal-chat__privacy-hint'), false, 'bottom speaking/privacy hint element must be removed');
  assert.equal(portalChatSource.includes('此聊天室与跑摊现场联通'), false, 'bottom composer guidance text must be removed');
  assert.equal(portalChatSource.includes('发言将显示为'), false, 'bottom composer speaking identity text must be removed');
  assert.equal(portalChatCss.includes('.portal-chat__privacy-hint'), false, 'unused .portal-chat__privacy-hint CSS must be removed');

  // 3. Top sync-frequency hint removed.
  assert.equal(portalChatSource.includes('每 5 秒自动同步'), false, 'top "每 5 秒自动同步" sync-frequency hint must be removed');
  assert.equal(portalChatSource.includes('自动同步'), false, 'top auto-sync frequency hint must be removed');
  if (portalChatSource.includes('portal-chat__sync-status')) {
    assert.match(
      portalChatSource,
      /status\s*!==\s*['"]ready['"][\s\S]{0,160}portal-chat__sync-status/,
      'if .portal-chat__sync-status remains for abnormal states, it must not render when status === "ready"',
    );
  }

  // 4. Compact chrome layout maximizing vertical transcript height (no always-empty composer meta footer).
  assert.match(
    portalChatCss,
    /\.customer-portal\[data-active-tab='chat'\]\s+\.portal-chat__transcript\s*\{[\s\S]*?flex\s*:\s*1 1 0;[\s\S]*?min-height\s*:\s*0;/,
    'transcript must remain flex: 1 1 0 with min-height: 0 to claim maximum vertical space',
  );
  const headerPadding = portalChatCss.match(/\.portal-chat__header\s*\{[^}]*padding(?:-block)?\s*:\s*(\d+)px/);
  assert.ok(headerPadding && Number(headerPadding[1]) <= 8, `expected compact .portal-chat__header vertical padding <= 8px, got ${headerPadding?.[1] ?? 'none'}`);
  const footerPadding = portalChatCss.match(/\.portal-chat__footer\s*\{[^}]*padding(?:-block)?\s*:\s*(\d+)px/);
  assert.ok(footerPadding && Number(footerPadding[1]) <= 10, `expected compact .portal-chat__footer vertical padding <= 10px, got ${footerPadding?.[1] ?? 'none'}`);
});
