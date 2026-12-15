import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { formatFieldMessageTime } from '../src/lib/field-message-time.ts';
import {
  canAcceptComposerDrop,
  computeComposerKeyboardOffset,
  evaluateUnifiedComposerState,
  extractClipboardImageFiles,
} from '../src/components/chat-composer/chat-composer-state.ts';

let server: ViteDevServer | undefined;
let UnifiedChatComposer: (typeof import('../src/components/chat-composer/UnifiedChatComposer.tsx'))['UnifiedChatComposer'];

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const mod = (await server.ssrLoadModule('/src/components/chat-composer/UnifiedChatComposer.tsx')) as
    typeof import('../src/components/chat-composer/UnifiedChatComposer.tsx');
  UnifiedChatComposer = mod.UnifiedChatComposer;
});

after(async () => {
  await server?.close();
});

function readSource(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

// ============================================================================
// 1. Unified composer state contract (input / paste / drag-drop / sending)
// ============================================================================

test('evaluateUnifiedComposerState handles empty, text-ready, image-ready, uploading, sending, and read-only states', () => {
  const idle = evaluateUnifiedComposerState({
    text: '   ',
    pendingImageCount: 0,
    maxImages: 3,
    sending: false,
    uploading: false,
    disabled: false,
    readOnly: false,
  });
  assert.equal(idle.canSend, false);
  assert.equal(idle.sendVisualState, 'idle');
  assert.equal(idle.canAttachMore, true);
  assert.equal(idle.showPendingTray, false);

  const readyText = evaluateUnifiedComposerState({
    text: '现场排队约 15 分钟',
    pendingImageCount: 0,
    maxImages: 3,
    sending: false,
    uploading: false,
    disabled: false,
    readOnly: false,
  });
  assert.equal(readyText.canSend, true);
  assert.equal(readyText.sendVisualState, 'ready');
  assert.equal(readyText.showPendingTray, false);

  const readyImagesOnly = evaluateUnifiedComposerState({
    text: '',
    pendingImageCount: 3,
    maxImages: 3,
    sending: false,
    uploading: false,
    disabled: false,
    readOnly: false,
  });
  assert.equal(readyImagesOnly.canSend, true);
  assert.equal(readyImagesOnly.sendVisualState, 'ready');
  assert.equal(readyImagesOnly.canAttachMore, false);
  assert.equal(readyImagesOnly.showPendingTray, true);

  const sending = evaluateUnifiedComposerState({
    text: '已购买',
    pendingImageCount: 1,
    maxImages: 3,
    sending: true,
    uploading: false,
    disabled: false,
    readOnly: false,
  });
  assert.equal(sending.canSend, false);
  assert.equal(sending.sendVisualState, 'sending');
  assert.equal(sending.showPendingTray, true);

  const uploading = evaluateUnifiedComposerState({
    text: '',
    pendingImageCount: 1,
    maxImages: 3,
    sending: false,
    uploading: true,
    disabled: false,
    readOnly: false,
  });
  assert.equal(uploading.canSend, false);
  assert.equal(uploading.sendVisualState, 'sending');

  const readOnly = evaluateUnifiedComposerState({
    text: '不可发送',
    pendingImageCount: 1,
    maxImages: 3,
    sending: false,
    uploading: false,
    disabled: false,
    readOnly: true,
  });
  assert.equal(readOnly.canSend, false);
  assert.equal(readOnly.canAttachMore, false);
  assert.equal(readOnly.sendVisualState, 'idle');

  // Sending while input is frozen (readOnly/disabled during send) must still display the sending spinner state.
  const sendingWhileFrozen = evaluateUnifiedComposerState({
    text: '正在提交',
    pendingImageCount: 1,
    maxImages: 3,
    sending: true,
    uploading: false,
    disabled: true,
    readOnly: true,
  });
  assert.equal(sendingWhileFrozen.canSend, false);
  assert.equal(sendingWhileFrozen.sendVisualState, 'sending');
});

test('clipboard paste and drag-drop helpers extract image files and ignore non-file drags or disabled composers', () => {
  const png = new File(['png'], 'paste.png', { type: 'image/png' });
  const txt = new File(['hi'], 'note.txt', { type: 'text/plain' });

  const clipboardImages = extractClipboardImageFiles({
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => png },
      { kind: 'file', type: 'text/plain', getAsFile: () => txt },
    ],
    files: [],
  });
  assert.deepEqual(clipboardImages, [png]);

  // Fallback to files list when items is empty.
  const fromFiles = extractClipboardImageFiles({ items: [], files: [txt, png] });
  assert.deepEqual(fromFiles, [png]);

  // Plain-text paste returns empty array so normal text paste proceeds untouched.
  assert.deepEqual(extractClipboardImageFiles({
    items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
    files: [],
  }), []);

  assert.equal(canAcceptComposerDrop({ types: ['Files'] }, { disabled: false, readOnly: false, remainingSlots: 2 }), true);
  assert.equal(canAcceptComposerDrop({ types: ['text/plain'] }, { disabled: false, readOnly: false, remainingSlots: 2 }), false);
  assert.equal(canAcceptComposerDrop({ types: ['Files'] }, { disabled: true, readOnly: false, remainingSlots: 2 }), false);
  assert.equal(canAcceptComposerDrop({ types: ['Files'] }, { disabled: false, readOnly: true, remainingSlots: 2 }), false);
  assert.equal(canAcceptComposerDrop({ types: ['Files'] }, { disabled: false, readOnly: false, remainingSlots: 0 }), false);
});

// ============================================================================
// 2. UnifiedChatComposer SSR markup: Telegram-style left image button, right spring send button, on-demand tray
// ============================================================================

test('UnifiedChatComposer renders left-side image trigger before textarea, right-side stateful send button, and on-demand image tray', () => {
  const idleHtml = renderToStaticMarkup(createElement(UnifiedChatComposer, {
    value: '',
    onChange() {},
    onSend() {},
    placeholder: '发送消息…',
    onAttachFiles() {},
    pendingImages: [],
    maxImages: 3,
    ariaLabel: '消息内容',
  }));

  const attachPos = idleHtml.indexOf('data-composer-action="attach"');
  const inputPos = idleHtml.indexOf('<textarea');
  const sendPos = idleHtml.indexOf('data-composer-action="send"');
  assert.ok(attachPos >= 0 && inputPos > attachPos, 'image upload button must sit on the left of the input');
  assert.ok(sendPos > inputPos, 'send button must sit on the right of the input');
  assert.match(idleHtml, /data-send-visual-state="idle"/);
  assert.equal(idleHtml.includes('data-composer-tray="true"'), false, 'pending thumbnail tray must stay hidden when empty');
  assert.equal(idleHtml.includes('收起键盘'), false, 'must not render a redundant keyboard dismiss placeholder button');

  const readyHtml = renderToStaticMarkup(createElement(UnifiedChatComposer, {
    value: '到了东1',
    onChange() {},
    onSend() {},
    placeholder: '发送消息…',
    onAttachFiles() {},
    pendingImages: [{ id: 'img-1', previewUrl: 'blob:test-1', label: '图 1', onRemove() {} }],
    maxImages: 3,
    ariaLabel: '消息内容',
  }));
  assert.match(readyHtml, /data-send-visual-state="ready"/);
  assert.match(readyHtml, /data-composer-tray="true"/);

  const sendingHtml = renderToStaticMarkup(createElement(UnifiedChatComposer, {
    value: '到了东1',
    onChange() {},
    onSend() {},
    placeholder: '发送消息…',
    onAttachFiles() {},
    pendingImages: [],
    maxImages: 3,
    sending: true,
    ariaLabel: '消息内容',
  }));
  assert.match(sendingHtml, /data-send-visual-state="sending"/);
});

// ============================================================================
// 3. visualViewport virtual keyboard offset calculation (non-negative & jitter-safe)
// ============================================================================

test('computeComposerKeyboardOffset computes positive keyboard lift and prevents negative rubber-band jitter', () => {
  // Resting state or not editing -> 0.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 844, offsetTop: 0, scale: 1, editing: true,
  }), 0);
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 520, offsetTop: 0, scale: 1, editing: false,
  }), 0);

  // Small browser address bar shift (< keyboard threshold) -> 0.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 790, offsetTop: 0, scale: 1, editing: true,
  }), 0);

  // Virtual keyboard open -> exact positive lift.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 520, offsetTop: 0, scale: 1, editing: true,
  }), 324);

  // iOS Safari visualViewport pan (offsetTop > 0) reduces bottom lift cleanly, clamped >= 0.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 520, offsetTop: 40, scale: 1, editing: true,
  }), 284);

  // Negative rubber-band overshoot / oversized offsetTop MUST NEVER produce negative offset or overshoot layoutHeight.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 520, offsetTop: 400, scale: 1, editing: true,
  }), 0);
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 860, offsetTop: -24, scale: 1, editing: true,
  }), 0);

  // Pinch-zoomed viewport or non-finite values safely return 0.
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: 844, viewportHeight: 520, offsetTop: 0, scale: 1.5, editing: true,
  }), 0);
  assert.equal(computeComposerKeyboardOffset({
    layoutHeight: Number.NaN, viewportHeight: 520, offsetTop: 0, scale: 1, editing: true,
  }), 0);
});

// ============================================================================
// 4. Cross-day / cross-year chat timestamps & shared composer adoption across all 3 chat surfaces
// ============================================================================

test('formatFieldMessageTime formats same-day HH:mm, cross-day MM/DD HH:mm, and cross-year YYYY/MM/DD HH:mm in JST', () => {
  const now = '2026-08-15T06:30:00Z'; // 2026-08-15 15:30 JST

  // Same JST day -> HH:mm
  assert.equal(formatFieldMessageTime('2026-08-15T05:05:00Z', now), '14:05');
  assert.equal(formatFieldMessageTime('2026-08-14T15:00:00Z', now), '00:00'); // 00:00 JST on 08-15

  // Same JST year, different day -> MM/DD HH:mm
  assert.equal(formatFieldMessageTime('2026-08-14T14:59:00Z', now), '08/14 23:59');
  assert.equal(formatFieldMessageTime('2026-01-01T00:05:00+09:00', now), '01/01 00:05');

  // Different JST year -> YYYY/MM/DD HH:mm
  assert.equal(formatFieldMessageTime('2025-12-31T14:55:00Z', now), '2025/12/31 23:55');
  assert.equal(formatFieldMessageTime('2026-12-31T15:00:00Z', now), '2027/01/01 00:00');
});

test('FieldChat, FieldTaskComments, and CustomerPortalChatPanel all adopt UnifiedChatComposer and full cross-day/year time formatting', () => {
  const fieldChat = readSource('src/components/FieldChat.tsx');
  const taskComments = readSource('src/components/FieldTaskComments.tsx');
  const portalChat = readSource('src/components/CustomerPortalChatPanel.tsx');

  assert.match(fieldChat, /UnifiedChatComposer/);
  assert.match(taskComments, /UnifiedChatComposer/);
  assert.match(portalChat, /UnifiedChatComposer/);

  // CustomerPortalChatPanel must use formatFieldMessageTime so cross-day & cross-year dates render consistently.
  assert.match(portalChat, /formatFieldMessageTime/);
});
