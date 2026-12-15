import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { buildQuickBarParseRequest } from '../src/lib/task-ai-quick-bar.ts';
import { mergeBoothNoticeIntoNote } from '../src/lib/tweet-ai-entry-adapters.ts';
import { callTweetAiProvider } from '../supabase/functions/tweet-ai-autofill/providers.ts';

const note = '只要買立牌 2 個和色紙 1 張';
const source = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const caps: import('../src/lib/tweet-ai-autofill.ts').TweetAiCapabilities = {
  enabled: true, allowVision: true, allowCatalogImageUpload: true, denyReason: null,
  quota: { monthlyLimit: 20, usedCalls: 0, remainingCalls: 20, usageYm: '2026-12',
    hourlyLimit: 20, hourlyUsed: 0, totalLimit: null, totalUsed: null }, models: [
  { id: 'gemini', label: 'Gemini', supportsVision: false }, { id: 'agnes', label: 'Agnes', supportsVision: true },
] };

test('quick-bar uses the remembered eligible model and preserves a purchase request with or without a source', () => {
  for (const link of [null, 'https://booth.pm/ja/items/42']) {
    const result = buildQuickBarParseRequest({ link, prompt: note, capabilities: caps,
      preferredModelId: 'agnes', hasRawImage: false });
    assert.ok(result.ok);
    assert.equal(result.input.modelId, 'agnes');
    assert.equal(result.input.includeVision, true);
    assert.equal(result.input.userPurchaseNote, note);
    assert.equal(result.hasPersonalPurchaseNote, true);
    if (!link) assert.equal(result.input.manualText, note);
  }
  const fallback = buildQuickBarParseRequest({ link: null, prompt: note, capabilities: caps,
    preferredModelId: 'removed-model', hasRawImage: false });
  assert.ok(fallback.ok);
  assert.equal(fallback.input.modelId, 'gemini');
});

test('Agnes receives the note plus selection and quantity matching instructions in the user request', async () => {
  let body: { model: string; messages: { role: string; content: unknown }[] } = { model: '', messages: [] };
  await callTweetAiProvider({
    env: { get: k => k === 'AGNES_API_KEY' ? 'local-fixture' : undefined },
    modelId: 'agnes', images: [], tweetText: 'アクスタ、色紙、缶バッジ', userPurchaseNote: note,
    fetchImpl: async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        boothCode: null, products: [{ name: 'アクスタ', selected: true, quantity: 2 }],
      }) } }] });
    },
  });
  assert.equal(body.model, 'agnes-2.5-flash');
  const prompt = JSON.stringify(body.messages.find(m => m.role === 'user')?.content);
  assert.ok(prompt.includes(note));
  assert.match(prompt, /unrequested|unmatched/i);
  assert.match(prompt, /quantit/i);
  assert.match(prompt, /alias|synonym|translation|cross.language/i);
});

test('inline confirmation hides singleton location fields, exposes opt-in and view-original buttons', async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  try {
    const { TweetAiInlineConfirmation } = await vite.ssrLoadModule('/src/components/tweet-ai/TweetAiInlineConfirmation.tsx');
    const { resolveInitialAiLocation, resolveConfirmedBoothNotice } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts');
    const img = { index: 3, label: '商品目錄', previewUrl: 'blob:original' };
    const hall = { id: 'east', name: '東', day: '2026-12-31' };
    const view = (days: string[], halls: (typeof hall)[], includeBoothNotice: boolean) => renderToStaticMarkup(createElement(TweetAiInlineConfirmation, {
      options: { mode: 'booth_metadata_only', boothContext: { days, halls }, aiBoothNoteEnabled: includeBoothNotice },
      parseMeta: { modelId: 'agnes', scrapeSourceTier: 'generic_web' },
      session: { resources: {}, draft: { sourceImages: [img], draftProducts: [], draftBoothCode: '',
        draftBoothNotice: '只收現金', draftEventDay: days[0], draftHallId: halls[0].id, includeBoothNotice,
      } },
      confirmation: { availableDays: days, availableHalls: halls, resolvedBoothState: {},
        activeCatalogImages: [img], catalogCheckboxState: { checked: true }, selectedProductRows: [], croppingCount: 0 },
    }));
    const single = view([hall.day], [hall], false);
    assert.doesNotMatch(single, /<select\b/);
    assert.match(single, /<button[^>]*aria-label="查看品书原图[^"]*"[^>]*>\s*<img[^>]*src="blob:original"/);
    assert.match(single, /摊位备注/);
    const checkbox = /<input[^>]+aria-label="带入摊位备注"[^>]*>/;
    assert.ok(checkbox.test(single));
    assert.doesNotMatch(single.match(checkbox)![0], /checked/);
    const multiple = view([hall.day, '2027-01-01'], [hall, { ...hall, id: 'west' }], true);
    assert.equal(multiple.match(/<select\b/g)?.length, 2);
    assert.match(multiple.match(checkbox)![0], /checked/);
    assert.deepEqual(resolveInitialAiLocation({ days: [hall.day], halls: [hall] }, 'wrong-day', 'wrong-hall', null, null),
      { eventDay: hall.day, hallId: hall.id, hallName: hall.name });
    assert.equal(resolveConfirmedBoothNotice('只收現金', false), null);
    assert.equal(resolveConfirmedBoothNotice('只收現金', true), '只收現金');
    assert.equal(mergeBoothNoticeIntoNote('原備註', '只收現金'), '原備註\n只收現金');
  } finally { await vite.close(); }
});

test('modal and inline use the same original-image viewer and respect the event default at every entry', () => {
  for (const file of ['TweetAiConfirmModal.tsx', 'tweet-ai/TweetAiInlineConfirmation.tsx']) {
    const code = source('components/' + file);
    assert.match(code, /<TweetAiCatalogImages\b/);
    assert.doesNotMatch(code, /全摊限购\s*\/\s*注意事项/);
  }
  const images = source('components/tweet-ai/TweetAiCatalogImages.tsx');
  assert.match(images, /onClick=\{[^}]*set[A-Za-z]+\(/);
  assert.match(images, /<FieldImageViewer\b[\s\S]*?initialImageId=/);
  for (const file of ['TweetAiConfirmModal.tsx', 'tweet-ai/useTweetAiConfirmation.ts']) {
    assert.match(source('components/' + file), /boothNotice:\s*resolveConfirmedBoothNotice\(/);
  }
  for (const file of ['TaskManagementPage.tsx', 'TaskEntryPanel.tsx', 'BoothManagementEditor.tsx',
    'FieldTemporaryOrder.tsx', 'customer-portal/AddDemandForm.tsx', 'TweetAiAutofillPanel.tsx']) {
    assert.match(source('components/' + file), /aiBoothNoteEnabled=\{/);
  }
});
