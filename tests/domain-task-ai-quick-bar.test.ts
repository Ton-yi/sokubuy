import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  applyQuickBarTextPaste,
  buildQuickBarParseRequest,
  hasQuickBarContent,
  isQuickBarScrapeFallbackError,
  pickSingleQuickBarImageFile,
  resolveQuickBarActionMode,
  resolveQuickConfirmCommitPlan,
  type TweetAiConfirmSeed,
} from '../src/lib/task-ai-quick-bar.ts';
import {
  cleanEditors,
  editorDirty,
  mobileSheetTitle,
  planEditorTransition,
} from '../src/lib/task-management-adaptive.ts';
import { resolveListFocus } from '../src/lib/task-management-ux.ts';
import {
  TWEET_AI_MODEL_LABELS,
  TweetAiAutofillError,
  type TweetAiCapabilities,
} from '../src/lib/tweet-ai-autofill.ts';

function sampleCapabilities(overrides: Partial<TweetAiCapabilities> = {}): TweetAiCapabilities {
  return {
    enabled: true,
    denyReason: null,
    allowVision: true,
    allowCatalogImageUpload: true,
    models: [
      { id: 'agnes', label: TWEET_AI_MODEL_LABELS.agnes, supportsVision: true },
      { id: 'gemini', label: TWEET_AI_MODEL_LABELS.gemini, supportsVision: true },
    ],
    quota: {
      monthlyLimit: 500,
      usedCalls: 10,
      remainingCalls: 490,
      usageYm: '2026-12',
      hourlyLimit: 60,
      hourlyUsed: 1,
      totalLimit: null,
      totalUsed: null,
    },
    ...overrides,
  };
}

function sampleConfirmSeed(id = 1): TweetAiConfirmSeed {
  return {
    id,
    result: {
      status: 'ok',
      cacheHit: false,
      scrapeSourceTier: 'fxtwitter',
      modelId: 'agnes',
      includeVision: true,
      tweet: {
        statusId: '1850001234567890',
        url: 'https://x.com/aozora_circle/status/1850001234567890',
        authorName: '青空工房',
        authorHandle: 'aozora_circle',
        text: 'C107 1日目 東1 A-01a 新刊セット 1500円',
      },
      draft: {
        eventDay: '2026-12-29',
        hallId: null,
        hallName: '东1',
        boothCode: 'A-01a',
        circleName: '青空工房',
        boothNotice: '每人限购 2 份',
        products: [
          {
            name: '新刊套装',
            referenceUnitPriceMinor: 1500,
            purchaseLimitText: '每人限 2 份',
            selected: true,
            quantity: 1,
            cropBox: null,
          },
        ],
      },
      boothMatch: null,
      fetchedImages: [],
      quota: sampleCapabilities().quota,
    },
    manualFiles: [],
    fallbackBoothInfoUrl: 'https://x.com/aozora_circle/status/1850001234567890',
    hasPersonalPurchaseNote: false,
  };
}

test('applyQuickBarTextPaste extracts pure links silently and preserves mixed text at cursor', () => {
  const pureTweet = applyQuickBarTextPaste({
    currentPrompt: '',
    selectionStart: 0,
    selectionEnd: 0,
    pastedText: 'https://x.com/aozora/status/1850001234567890',
  });
  assert.deepEqual(pureTweet, {
    nextPrompt: '',
    extractedUrl: 'https://x.com/aozora/status/1850001234567890',
    didExtractUrl: true,
  });

  const pureWithExistingPrompt = applyQuickBarTextPaste({
    currentPrompt: '只要新刊 2 本',
    selectionStart: 7,
    selectionEnd: 7,
    pastedText: 'https://x.com/aozora/status/1850001234567890',
  });
  assert.deepEqual(pureWithExistingPrompt, {
    nextPrompt: '只要新刊 2 本',
    extractedUrl: 'https://x.com/aozora/status/1850001234567890',
    didExtractUrl: true,
  });

  const mixed = applyQuickBarTextPaste({
    currentPrompt: '',
    selectionStart: 0,
    selectionEnd: 0,
    pastedText: '想买 800 日元挂件 2 个 https://x.com/aozora/status/999',
  });
  assert.deepEqual(mixed, {
    nextPrompt: '想买 800 日元挂件 2 个',
    extractedUrl: 'https://x.com/aozora/status/999',
    didExtractUrl: true,
  });

  const mixedInserted = applyQuickBarTextPaste({
    currentPrompt: '前文后文',
    selectionStart: 2,
    selectionEnd: 2,
    pastedText: '（https://booth.pm/ja/items/42）新刊1本',
  });
  assert.deepEqual(mixedInserted, {
    nextPrompt: '前文新刊1本后文',
    extractedUrl: 'https://booth.pm/ja/items/42',
    didExtractUrl: true,
  });

  const plainText = applyQuickBarTextPaste({
    currentPrompt: '旧词',
    selectionStart: 2,
    selectionEnd: 2,
    pastedText: ' 只要钥匙扣',
  });
  assert.deepEqual(plainText, {
    nextPrompt: '旧词 只要钥匙扣',
    extractedUrl: null,
    didExtractUrl: false,
  });

  const unsafeScheme = applyQuickBarTextPaste({
    currentPrompt: '',
    selectionStart: 0,
    selectionEnd: 0,
    pastedText: 'javascript:alert(1)',
  });
  assert.equal(unsafeScheme.didExtractUrl, false);
  assert.equal(unsafeScheme.extractedUrl, null);
});

test('pickSingleQuickBarImageFile picks only the first valid image and skips non-images or empty files', () => {
  const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' });
  const emptyPng = new File([], 'empty.png', { type: 'image/png' });
  const img1 = new File([new Uint8Array([1, 2, 3])], 'menu-1.png', { type: 'image/png' });
  const img2 = new File([new Uint8Array([4, 5, 6])], 'menu-2.webp', { type: 'image/webp' });

  assert.equal(pickSingleQuickBarImageFile([txt, emptyPng, img1, img2]), img1);
  assert.equal(pickSingleQuickBarImageFile([txt, emptyPng]), null);
  assert.equal(pickSingleQuickBarImageFile([]), null);
  assert.equal(pickSingleQuickBarImageFile(null), null);
});

test('hasQuickBarContent and resolveQuickBarActionMode handle dual-mode and cancel states', () => {
  assert.equal(hasQuickBarContent({ link: null, prompt: '   ', hasImage: false }), false);
  assert.equal(hasQuickBarContent({ link: 'https://x.com/a/status/1', prompt: '', hasImage: false }), true);
  assert.equal(hasQuickBarContent({ link: null, prompt: '新刊 1 本', hasImage: false }), true);
  assert.equal(hasQuickBarContent({ link: null, prompt: '', hasImage: true }), true);

  assert.equal(resolveQuickBarActionMode({ link: null, prompt: '', hasImage: false, parsing: false }), 'toggle_panel');
  assert.equal(resolveQuickBarActionMode({ link: 'https://x.com/a/status/1', prompt: '', hasImage: false, parsing: false }), 'parse');
  assert.equal(resolveQuickBarActionMode({ link: null, prompt: '新刊', hasImage: false, parsing: false }), 'parse');
  assert.equal(resolveQuickBarActionMode({ link: null, prompt: '', hasImage: true, parsing: false }), 'parse');
  assert.equal(resolveQuickBarActionMode({ link: null, prompt: '', hasImage: false, parsing: true }), 'cancel');
  assert.equal(resolveQuickBarActionMode({ link: 'https://x.com/a/status/1', prompt: '新刊', hasImage: true, parsing: true }), 'cancel');
});

test('buildQuickBarParseRequest routes tweet URL, single image, prompt-only, non-tweet link, and vision guards cleanly', () => {
  const caps = sampleCapabilities();
  const encodedImage = { mimeType: 'image/png' as const, dataBase64: 'AAAA', name: 'menu.png' };

  // 1. Tweet URL + prompt + image
  const tweetWithNoteAndImage = buildQuickBarParseRequest({
    link: 'https://twitter.com/aozora/status/123456789?s=20',
    prompt: '只要新刊 2 本',
    encodedImage,
    hasRawImage: true,
    capabilities: caps,
  });
  assert.equal(tweetWithNoteAndImage.ok, true);
  if (tweetWithNoteAndImage.ok) {
    assert.deepEqual(tweetWithNoteAndImage.input, {
      modelId: 'gemini',
      includeVision: true,
      tweetUrl: 'https://x.com/aozora/status/123456789',
      userPurchaseNote: '只要新刊 2 本',
      manualImages: [encodedImage],
    });
    assert.equal(tweetWithNoteAndImage.fallbackBoothInfoUrl, 'https://x.com/aozora/status/123456789');
    assert.equal(tweetWithNoteAndImage.hasPersonalPurchaseNote, true);
    assert.equal(tweetWithNoteAndImage.sentImage, true);
  }

  // 2. Single image + prompt + generic public URL (Booth) -> sent as tweetUrl (not demoted to manualText)
  const imageWithNonTweetLink = buildQuickBarParseRequest({
    link: 'https://booth.pm/ja/items/42',
    prompt: '右下角立牌 1 个',
    encodedImage,
    hasRawImage: true,
    capabilities: caps,
  });
  assert.equal(imageWithNonTweetLink.ok, true);
  if (imageWithNonTweetLink.ok) {
    assert.deepEqual(imageWithNonTweetLink.input, {
      modelId: 'gemini',
      includeVision: true,
      tweetUrl: 'https://booth.pm/ja/items/42',
      userPurchaseNote: '右下角立牌 1 个',
      manualImages: [encodedImage],
    });
    assert.equal(imageWithNonTweetLink.fallbackBoothInfoUrl, 'https://booth.pm/ja/items/42');
    assert.equal(imageWithNonTweetLink.hasPersonalPurchaseNote, true);
    assert.equal(imageWithNonTweetLink.sentImage, true);
  }

  // 2b. Generic public URL alone (no image) -> sent as tweetUrl
  const genericUrlOnly = buildQuickBarParseRequest({
    link: 'https://www.melonbooks.co.jp/detail/detail.php?product_id=98765',
    prompt: '',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(genericUrlOnly.ok, true);
  if (genericUrlOnly.ok) {
    assert.deepEqual(genericUrlOnly.input, {
      modelId: 'gemini',
      includeVision: true,
      tweetUrl: 'https://www.melonbooks.co.jp/detail/detail.php?product_id=98765',
    });
    assert.equal(genericUrlOnly.fallbackBoothInfoUrl, 'https://www.melonbooks.co.jp/detail/detail.php?product_id=98765');
    assert.equal(genericUrlOnly.hasPersonalPurchaseNote, false);
    assert.equal(genericUrlOnly.sentImage, false);
  }

  // 2c. Private/SSRF link bound explicitly -> rejected locally
  const blockedPrivateLink = buildQuickBarParseRequest({
    link: 'http://169.254.169.254/latest/meta-data/',
    prompt: '',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(blockedPrivateLink.ok, false);

  // 3. Prompt only -> sent as manualText
  const promptOnly = buildQuickBarParseRequest({
    link: null,
    prompt: '东1 A-01a 青空工房 新刊 1000円',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(promptOnly.ok, true);
  if (promptOnly.ok) {
    assert.deepEqual(promptOnly.input, {
      modelId: 'gemini',
      includeVision: true,
      manualText: '东1 A-01a 青空工房 新刊 1000円',
    });
    assert.equal(promptOnly.hasPersonalPurchaseNote, false);
    assert.equal(promptOnly.sentImage, false);
  }

  // 4. Image only with vision disallowed -> clear error
  const noVision = buildQuickBarParseRequest({
    link: null,
    prompt: '',
    encodedImage: null,
    hasRawImage: true,
    capabilities: sampleCapabilities({ allowVision: false }),
  });
  assert.equal(noVision.ok, false);
  if (!noVision.ok) assert.match(noVision.error, /文字识别/);

  // 5. Disabled capabilities -> clear deny reason
  const disabledCaps = buildQuickBarParseRequest({
    link: 'https://x.com/aozora/status/1',
    prompt: '',
    encodedImage: null,
    hasRawImage: false,
    capabilities: sampleCapabilities({ enabled: false, denyReason: 'ai_disabled' }),
  });
  assert.equal(disabledCaps.ok, false);
  if (!disabledCaps.ok) assert.match(disabledCaps.error, /未开放/);
});

test('isQuickBarScrapeFallbackError and resolveQuickConfirmCommitPlan enforce lock-tweet handoff and dirty guard', () => {
  assert.equal(isQuickBarScrapeFallbackError(new TweetAiAutofillError('scrape_unavailable', 422, 'locked')), true);
  assert.equal(isQuickBarScrapeFallbackError(new TweetAiAutofillError('tweet_protected', 403, 'protected')), true);
  assert.equal(isQuickBarScrapeFallbackError(new TweetAiAutofillError('quota_exceeded', 429, 'quota')), false);
  assert.equal(isQuickBarScrapeFallbackError(new Error('network error')), false);

  assert.deepEqual(resolveQuickConfirmCommitPlan({ activeEditorDirty: true }), {
    shouldGuard: true,
    clearQuickBarImmediately: false,
  });
  assert.deepEqual(resolveQuickConfirmCommitPlan({ activeEditorDirty: false }), {
    shouldGuard: false,
    clearQuickBarImmediately: true,
  });
});

test('dedicated ai editor mode integrates with list focus, dirty guard, and sheet title', () => {
  assert.deepEqual(resolveListFocus('ai', 'task-1', 'booth-1'), {
    activeTaskId: undefined,
    activeBoothId: undefined,
  });
  assert.equal(mobileSheetTitle('ai'), 'AI 追加功能');

  const dirtyAi = { ...cleanEditors, ai: true };
  assert.equal(editorDirty('ai', dirtyAi), true);
  assert.equal(editorDirty('task', dirtyAi), false);
  assert.equal(editorDirty('add', dirtyAi), false);
  assert.equal(editorDirty('booth', dirtyAi), false);
  assert.equal(editorDirty('batch', dirtyAi), false);
  assert.equal(editorDirty('ai', cleanEditors), false);

  assert.equal(planEditorTransition(editorDirty('ai', dirtyAi), 'switch').requiresConfirmation, true);
  assert.equal(planEditorTransition(editorDirty('ai', cleanEditors), 'switch').requiresConfirmation, false);
});

test('OKLCH token hygiene and desktop/mobile boundary contracts stay strictly intact', () => {
  const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  const quickBarCss = readFileSync(new URL('../src/components/task-ai-quick-bar.css', import.meta.url), 'utf8');
  const quickBarTsx = readFileSync(new URL('../src/components/TaskAiQuickBar.tsx', import.meta.url), 'utf8');
  const confirmModalTsx = readFileSync(new URL('../src/components/TweetAiConfirmModal.tsx', import.meta.url), 'utf8');
  const autofillCss = readFileSync(new URL('../src/components/tweet-ai-autofill.css', import.meta.url), 'utf8');
  const autofillTsx = readFileSync(new URL('../src/components/TweetAiAutofillPanel.tsx', import.meta.url), 'utf8');
  const entryTsx = readFileSync(new URL('../src/components/TaskEntryPanel.tsx', import.meta.url), 'utf8');
  const boothTsx = readFileSync(new URL('../src/components/BoothManagementEditor.tsx', import.meta.url), 'utf8');
  const pageTsx = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
  const pageCss = readFileSync(new URL('../src/components/task-management.css', import.meta.url), 'utf8');

  assert.doesNotMatch(quickBarCss, colorLiteralPattern, 'task-ai-quick-bar.css must use only OKLCH --ui-* tokens');
  assert.doesNotMatch(quickBarTsx, colorLiteralPattern, 'TaskAiQuickBar.tsx must contain zero color literals');
  assert.doesNotMatch(confirmModalTsx, colorLiteralPattern, 'TweetAiConfirmModal.tsx must contain zero color literals');
  assert.doesNotMatch(autofillCss, colorLiteralPattern, 'tweet-ai-autofill.css must contain zero color literals');
  assert.doesNotMatch(pageCss, colorLiteralPattern, 'task-management.css must contain zero color literals');

  // Preserve default inline confirm mode for #portal, #field, and mobile sheets
  assert.match(autofillTsx, /confirmInModal\s*=\s*false/);
  assert.match(entryTsx, /confirmInModal=\{!mobileSheet\.inSheet\}/);
  assert.match(entryTsx, /<TweetAiHeaderTrigger\b/);
  assert.match(boothTsx, /confirmInModal=\{!mobileSheet\.inSheet\}/);
  assert.match(pageTsx, /!isMobile\s*&&\s*canAdd\s*&&\s*<TaskAiQuickBar/);
  assert.match(confirmModalTsx, /<TweetAiCropModal[\s\S]*?\/>\s*<\/DialogContent>/);
});

test('SSR rendering covers BoothInfoUrlPopover, TaskAiQuickBar, TweetAiAutofillPanel, and TweetAiConfirmModal', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const popoverMod = (await server.ssrLoadModule('/src/components/BoothInfoUrlPopover.tsx')) as typeof import('../src/components/BoothInfoUrlPopover.tsx');
    const quickBarMod = (await server.ssrLoadModule('/src/components/TaskAiQuickBar.tsx')) as typeof import('../src/components/TaskAiQuickBar.tsx');
    const panelMod = (await server.ssrLoadModule('/src/components/TweetAiAutofillPanel.tsx')) as typeof import('../src/components/TweetAiAutofillPanel.tsx');
    const modalMod = (await server.ssrLoadModule('/src/components/TweetAiConfirmModal.tsx')) as typeof import('../src/components/TweetAiConfirmModal.tsx');

    // 1. BoothInfoUrlPopover default vs custom copy
    const defaultPopoverHtml = renderToStaticMarkup(
      createElement(popoverMod.default, { value: null }),
    );
    assert.match(defaultPopoverHtml, /绑定摊位资讯链接/);

    const customPopoverHtml = renderToStaticMarkup(
      createElement(popoverMod.default, {
        value: 'https://x.com/aozora/status/1',
        ariaLabel: '绑定推文或资讯链接',
        boundAriaLabelPrefix: '已绑定链接',
        announcement: 'ok',
        toastText: '已收纳链接',
      }),
    );
    assert.match(customPopoverHtml, /已绑定链接：x\.com/);
    assert.match(customPopoverHtml, /已收纳链接/);

    // 2. TaskAiQuickBar idle, active AI panel, and preserved draft reopen button
    const baseQuickProps = {
      client: null,
      scope: { kind: 'member' as const, teamId: '00000000-0000-0000-0000-000000000001', eventId: '10000000-0000-0000-0000-000000000001' },
      aiPanelOpen: false,
      hasPreservedDraft: false,
      clearSignal: 0,
      onToggleAiPanel() {},
      onParseSuccess() {},
      onScrapeFallback() {},
      onReopenDraft() {},
    };
    const idleQuickHtml = renderToStaticMarkup(createElement(quickBarMod.TaskAiQuickBar, baseQuickProps));
    assert.match(idleQuickHtml, /task-ai-quick-bar-capsule/);
    assert.match(idleQuickHtml, /绑定推文或资讯链接/);
    assert.match(idleQuickHtml, /上传品书图片/);
    assert.match(idleQuickHtml, /AI 添加/);
    assert.match(idleQuickHtml, /aria-pressed="false"/);
    assert.doesNotMatch(idleQuickHtml, /查看识别草稿/);

    const activeQuickHtml = renderToStaticMarkup(
      createElement(quickBarMod.TaskAiQuickBar, {
        ...baseQuickProps,
        aiPanelOpen: true,
        hasPreservedDraft: true,
      }),
    );
    assert.match(activeQuickHtml, /aria-pressed="true"/);
    assert.match(activeQuickHtml, /data-active="true"/);
    assert.match(activeQuickHtml, /查看识别草稿/);

    // 3. TweetAiAutofillPanel dedicated frameless modal mode vs default mode
    const framelessPanelHtml = renderToStaticMarkup(
      createElement(panelMod.TweetAiAutofillPanel, {
        client: null,
        scope: null,
        capabilitiesOverride: sampleCapabilities(),
        confirmInModal: true,
        hideHeader: true,
        defaultExpanded: true,
        onApply() {},
      }),
    );
    assert.match(framelessPanelHtml, /tweet-ai-panel--frameless/);
    assert.doesNotMatch(framelessPanelHtml, /tweet-ai-panel-header/);
    assert.match(framelessPanelHtml, /开始识别/);

    const defaultPanelHtml = renderToStaticMarkup(
      createElement(panelMod.TweetAiAutofillPanel, {
        client: null,
        scope: null,
        capabilitiesOverride: sampleCapabilities(),
        onApply() {},
      }),
    );
    assert.match(defaultPanelHtml, /tweet-ai-panel-header/);
    assert.match(defaultPanelHtml, /AI 推文与品书填单/);

    // 4. TweetAiConfirmModal SSR safety (closed and open with seed)
    assert.doesNotThrow(() => {
      renderToStaticMarkup(
        createElement(modalMod.TweetAiConfirmModal, {
          open: false,
          onOpenChange() {},
          seed: null,
          onConfirm() {},
          onDiscard() {},
        }),
      );
      renderToStaticMarkup(
        createElement(modalMod.TweetAiConfirmModal, {
          open: true,
          onOpenChange() {},
          seed: sampleConfirmSeed(1),
          confirmLabel: '确认并填入表单',
          scene: 'crisp',
          onConfirm() {},
          onDiscard() {},
        }),
      );
    });
  } finally {
    await server.close();
  }
});

test('buildQuickBarParseRequest promotes typed or autofilled tweet URL in prompt when no link is bound', () => {
  const caps = sampleCapabilities();

  const pureTyped = buildQuickBarParseRequest({
    link: null,
    prompt: 'https://x.com/hoshikuzu/status/1234567890123456789',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(pureTyped.ok, true);
  if (pureTyped.ok) {
    assert.equal(pureTyped.input.tweetUrl, 'https://x.com/hoshikuzu/status/1234567890123456789');
    assert.equal(pureTyped.input.manualText, undefined);
    assert.equal(pureTyped.input.userPurchaseNote, undefined);
    assert.equal(pureTyped.hasPersonalPurchaseNote, false);
  }

  const mixedTyped = buildQuickBarParseRequest({
    link: '',
    prompt: 'https://x.com/hoshikuzu/status/1234567890123456789 新刊1份 钥匙扣2个',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(mixedTyped.ok, true);
  if (mixedTyped.ok) {
    assert.equal(mixedTyped.input.tweetUrl, 'https://x.com/hoshikuzu/status/1234567890123456789');
    assert.equal(mixedTyped.input.userPurchaseNote, '新刊1份 钥匙扣2个');
    assert.equal(mixedTyped.input.manualText, undefined);
    assert.equal(mixedTyped.hasPersonalPurchaseNote, true);
  }
});
