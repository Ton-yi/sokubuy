import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mockImageCodec } from './image-codec-fixture.ts';
import {
  IMAGE_COMPRESSION_PROFILES,
  prepareUploadImage,
  prepareUploadImageDetailed,
} from '../src/lib/upload-image.ts';
import { precompressDemandImage } from '../src/lib/field-task-location.ts';
import { createTaskEntryWriter } from '../src/lib/task-entry.ts';
import { createBoothManagementWriter } from '../src/lib/booth-management.ts';
import {
  CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET,
  precompressCustomerPortalDemandImage,
  uploadCustomerPortalDemandImage,
} from '../src/lib/customer-portal.ts';
import { useFieldSheetDrag } from '../src/components/useFieldSheetDrag.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import {
  buildPbsVariantUrls,
  fetchTweetImagesSafe,
} from '../supabase/functions/tweet-ai-autofill/scraper.ts';
import {
  buildTweetAiSystemPrompt,
  callTweetAiProvider,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';

const jpegHeader = Uint8Array.of(0xff, 0xd8, 0xff);
const pngHeader = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 68, 65, 84);
const largePayload = new Uint8Array(350_000);

function makeLargeJpeg(name: string) {
  return new File([jpegHeader, largePayload], name, { type: 'image/jpeg' });
}

function makeLargeTransparentPng(name: string) {
  const head = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAA==', 'base64'));
  head[25] = 6; // RGBA (has alpha)
  return new File([head, new Uint8Array(33 - head.length), pngHeader.slice(8), largePayload], name, { type: 'image/png' });
}

// ============================================================================
// 1. iPhone upload image compression & precompression cache hit
// ============================================================================

test('1A: Safari-like canvas without WebP export probes once at 1x1, encodes opaque photos once as JPEG, and converges catalog-hd to 2400px @ 0.80', async t => {
  assert.equal(IMAGE_COMPRESSION_PROFILES['catalog-hd'].maxLongEdge, 2400);
  assert.equal(IMAGE_COMPRESSION_PROFILES['catalog-hd'].defaultQuality, 0.80);

  const { calls } = mockImageCodec(t, {
    width: 4000,
    height: 3000,
    encode: ({ type }) => new Blob(['compressed'], { type: type === 'image/webp' ? 'image/png' : type }),
  });

  // First image: catalog-hd opaque JPEG
  const menu1 = makeLargeJpeg('c109-menu-1.jpg');
  const out1 = await prepareUploadImageDetailed(menu1, { profile: 'catalog-hd', allowHeic: true });
  assert.equal(out1.file.type, 'image/jpeg');
  assert.equal(out1.file.name, 'c109-menu-1.jpg');
  assert.deepEqual([out1.width, out1.height], [2400, 1800]);

  // Exactly 1 tiny 1x1 probe + 1 full-size JPEG encode (zero wasted full-size WebP->PNG encode!)
  const probeCalls1 = calls.filter(c => c.width === 1 && c.height === 1 && c.type === 'image/webp');
  const fullCalls1 = calls.filter(c => c.width > 1 || c.height > 1);
  assert.equal(probeCalls1.length, 1, 'Expected exactly one 1x1 WebP capability probe');
  assert.deepEqual(
    fullCalls1.map(c => ({ width: c.width, height: c.height, type: c.type, quality: c.quality })),
    [{ width: 2400, height: 1800, type: 'image/jpeg', quality: 0.80 }],
  );

  // Second image: opaque JPEG — cached probe must NOT re-run; only 1 JPEG toBlob call!
  const before2 = calls.length;
  const menu2 = makeLargeJpeg('c109-menu-2.jpg');
  const out2 = await prepareUploadImage(menu2, { profile: 'product', allowHeic: true });
  assert.equal(out2.type, 'image/jpeg');
  const calls2 = calls.slice(before2);
  assert.equal(calls2.length, 1, 'Second opaque photo must execute only 1 JPEG toBlob without re-probing WebP');
  assert.equal(calls2[0].type, 'image/jpeg');

  // Third image: transparent PNG — skips WebP and encodes directly as PNG once!
  const before3 = calls.length;
  const logo = makeLargeTransparentPng('circle-logo.png');
  const out3 = await prepareUploadImage(logo, { profile: 'product', allowHeic: true });
  assert.equal(out3.type, 'image/png');
  const calls3 = calls.slice(before3);
  assert.equal(calls3.length, 1, 'Transparent PNG without WebP support must execute only 1 PNG toBlob');
  assert.equal(calls3[0].type, 'image/png');
});

test('1A-transient: transient null toBlob does not permanently poison WebP capability cache', async t => {
  let returnNull = true;
  const transient = mockImageCodec(t, {
    width: 2000,
    height: 1500,
    encode: ({ type }) => (returnNull ? null : new Blob(['ok'], { type })),
  });
  await assert.rejects(prepareUploadImage(makeLargeJpeg('transient-null.jpg'), { maxBytes: 128 }), /无法转换/);
  returnNull = false;
  const recovered = await prepareUploadImage(makeLargeJpeg('recovered.jpg'), { profile: 'product' });
  assert.equal(recovered.type, 'image/webp', 'Transient null toBlob must not permanently poison WebP capability cache');
  assert.ok(transient.calls.some(c => c.width === 1 && c.height === 1 && c.type === 'image/webp'));
});

test('1B: TaskEntry & BoothManagement precompressDemandImage keys hit 100% cache on save with zero duplicate encode', async t => {
  const { calls } = mockImageCodec(t, {
    width: 3000,
    height: 2000,
    encode: ({ type }) => new Blob(['compressed-catalog'], { type: type === 'image/webp' ? 'image/png' : type }),
  });

  const userId = '00000000-0000-4000-8000-000000000001';
  const scope = { teamId: randomUUID(), eventId: randomUUID(), userId };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } } }) },
    storage: {
      url: 'https://example.test/storage/v1',
      fetch: async () => new Response(null, { status: 200 }),
    },
    rpc(name: string) {
      return {
        setHeader: () => ({
          abortSignal: async () => ({
            data: name === 'task_entry_add'
              ? { taskIds: [randomUUID()] }
              : { revision: '12', taskIds: ['t1'] },
            error: null,
          }),
        }),
      };
    },
  } as unknown as SupabaseClient;

  // Case 1: HD catalog precompressed with { profile: 'catalog', hd: true } (or { profile: 'catalog' })
  // and saved via createTaskEntryWriter with catalogImagesHd: true -> 100% cache hit!
  const catalogHdFile = makeLargeJpeg('catalog-hd.jpg');
  const warmedHd = await precompressDemandImage(catalogHdFile, { profile: 'catalog', hd: true });
  assert.ok(warmedHd);
  const fullCallsAfterWarmHd = calls.filter(c => c.width > 1 || c.height > 1).length;
  assert.equal(fullCallsAfterWarmHd, 1);

  const productFile = makeLargeJpeg('product-crop.jpg');
  const warmedProduct = await precompressDemandImage(productFile, { profile: 'default', hd: false });
  assert.ok(warmedProduct);
  assert.equal(calls.filter(c => c.width > 1 || c.height > 1).length, 2);

  const saveEntry = createTaskEntryWriter({ ...scope, client });
  await saveEntry({
    boothId: randomUUID(),
    customerName: '测试客户',
    priority: 'normal',
    boothNote: { text: '企业摊', version: null },
    catalogImages: [catalogHdFile],
    catalogImagesHd: true,
    items: [{
      name: '限定亚克力',
      referenceUnitPriceMinor: 1500,
      quantity: 1,
      maxUnitPriceMinor: null,
      productImages: [productFile],
      productImagesHd: false,
    }],
  }, new AbortController().signal);

  assert.equal(
    calls.filter(c => c.width > 1 || c.height > 1).length,
    2,
    'createTaskEntryWriter save must 100% hit precompression cache without re-encoding catalog or product images',
  );

  // Case 2: Precompressing catalog with { profile: 'catalog' } (omitting hd) vs saving with catalogImagesHd: true
  // via createBoothManagementWriter must ALSO hit the exact same cache Promise!
  const catalogLegacyFile = makeLargeJpeg('catalog-legacy.jpg');
  const warmedLegacy = await precompressDemandImage(catalogLegacyFile, { profile: 'catalog' });
  assert.ok(warmedLegacy);
  assert.equal(calls.filter(c => c.width > 1 || c.height > 1).length, 3);

  const saveBooth = createBoothManagementWriter({ ...scope, client });
  const boothId = randomUUID();
  await saveBooth({
    boothId,
    expectedEventRevision: '11',
    catalogImages: [catalogLegacyFile],
    catalogImagesHd: true,
  }, boothId, new AbortController().signal);

  assert.equal(
    calls.filter(c => c.width > 1 || c.height > 1).length,
    3,
    'catalog precompress without hd and save with catalogImagesHd: true must share the same cache key',
  );
});

test('1C: CustomerPortal precompressCustomerPortalDemandImage hits 100% cache in uploadCustomerPortalDemandImage', async t => {
  const { calls } = mockImageCodec(t, {
    width: 3000,
    height: 2000,
    encode: ({ type }) => new Blob(['portal-compressed'], { type: type === 'image/webp' ? 'image/png' : type }),
  });
  const token = 'a'.repeat(64);
  const boothId = randomUUID();
  const teamId = randomUUID();
  const eventId = randomUUID();
  const linkId = randomUUID();
  const path = `portal/${teamId}/${eventId}/${linkId}/${randomUUID()}.jpg`;
  const origin = 'https://portal.example.test';
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    path,
    url: `${origin}/storage/v1/object/sign/${CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET}/${path}?token=sig`,
    mimeType: 'image/jpeg',
    size: 17,
    expiresAt: '2027-01-01T00:00:00.000Z',
  }));
  const client = {
    supabaseUrl: origin,
    functionsUrl: `${origin}/functions/v1`,
    supabaseKey: 'pub-key',
  } as unknown as SupabaseClient;

  const catalogFile = makeLargeJpeg('portal-menu.jpg');
  const warmed = await precompressCustomerPortalDemandImage(catalogFile, 'catalog');
  assert.ok(warmed);
  assert.equal(calls.filter(c => c.width > 1 || c.height > 1).length, 1);

  await uploadCustomerPortalDemandImage(client, token, catalogFile, { mode: 'catalog', boothId }, new AbortController().signal);
  assert.equal(
    calls.filter(c => c.width > 1 || c.height > 1).length,
    1,
    'CustomerPortal uploadCustomerPortalDemandImage must reuse precompressed catalog cache without re-encoding',
  );
});

// ============================================================================
// 2. tweet-ai-autofill corporate long menu & cropBox hotfix
// ============================================================================

test('2A: scraper prefers PBS name=medium for AI vision, preserves HD sourceUrl, and falls back to large and orig', async () => {
  const variants = buildPbsVariantUrls('https://pbs.twimg.com/media/C109CorpMenu.png?format=png&name=orig');
  assert.equal(variants.length, 3);
  assert.ok(variants[0].includes('name=medium'), `Expected variants[0] to request name=medium, got ${variants[0]}`);
  assert.ok(variants[1].includes('name=large'), `Expected variants[1] fallback to name=large, got ${variants[1]}`);
  assert.ok(variants[2].includes('name=orig'), `Expected variants[2] fallback to name=orig, got ${variants[2]}`);

  const requested: string[] = [];
  const fetched = await fetchTweetImagesSafe(['https://pbs.twimg.com/media/C109CorpMenu.png'], {
    fetchImpl: async url => {
      const target = String(url);
      requested.push(target);
      if (target.includes('name=medium')) return new Response(pngHeader, { status: 200 });
      throw new Error(`Should not have fallen back when name=medium succeeded: ${target}`);
    },
  });
  assert.equal(fetched.length, 1);
  assert.equal(requested.length, 1);
  assert.ok(requested[0].includes('name=medium'));
  assert.ok(fetched[0].sourceUrl.includes('name=large'), `Expected HD sourceUrl to preserve name=large, got ${fetched[0].sourceUrl}`);
});

test('2B: openai_compat sends max_tokens=2048 & image detail=high, and parses 23-item Japanese corporate menu without truncation', async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const products23 = Array.from({ length: 23 }, (_, i) => ({
    name: `C109企業限定グッズ 第${i + 1}弾 アクリルスタンド（キャラ${String.fromCharCode(65 + (i % 8))}）`,
    referenceUnitPriceMinor: 1500 + i * 100,
    purchaseLimitText: i % 3 === 0 ? '1会計2点まで' : null,
    selected: true,
    quantity: 1,
    cropBox: {
      imageIndex: 0,
      ymin: 100 + Math.floor(i / 4) * 140,
      xmin: 50 + (i % 4) * 220,
      ymax: 220 + Math.floor(i / 4) * 140,
      xmax: 250 + (i % 4) * 220,
    },
  }));

  const draft = await callTweetAiProvider({
    modelId: 'agnes',
    env: { get: name => (name === 'AGNES_API_KEY' ? 'agnes-test-key' : undefined) },
    days: ['2026-12-30', '2026-12-31'],
    halls: [{ id: 'hall-south-1', name: '南展示棟1・2ホール', day: '2026-12-30' }],
    tweetText: 'C109企業ブース No.1234 お品書き公開！全23種',
    images: [{ mimeType: 'image/jpeg', dataBase64: Buffer.from(jpegHeader).toString('base64') }],
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              eventDay: '2026-12-30',
              hallId: 'hall-south-1',
              hallName: '南展示棟1・2ホール',
              boothCode: '1234',
              circleName: 'テスト企業ブース',
              boothNotice: '現金・クレカ対応',
              products: products23,
            }),
          },
        }],
      });
    },
  });

  assert.ok(capturedBody);
  assert.equal(capturedBody.max_tokens, 2048, 'openai_compat payload must set max_tokens: 2048');
  const messages = capturedBody.messages as Array<{ role: string; content: unknown }>;
  const userContent = messages[1].content as Array<{ type: string; image_url?: { url: string; detail?: string } }>;
  const imagePart = userContent.find(part => part.type === 'image_url');
  assert.equal(imagePart?.image_url?.detail, 'high', 'openai_compat image_url must include detail: "high"');
  assert.equal(draft.products.length, 23);
  assert.equal(draft.products[22].name, products23[22].name);
  assert.deepEqual(draft.products[22].cropBox, products23[22].cropBox);
});

test('2C: tweet-ai-autofill defaults to gemini-2.5-flash with 0/128 thinkingBudget, 14s primary timeout, Gemini 3 thinkingLevel, and GPT-5 max_completion_tokens + low reasoning_effort', async t => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const requestedTimeouts: number[] = [];
  const origTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    requestedTimeouts.push(ms);
    return origTimeout(ms);
  });

  const dualEnv = {
    get: (name: string) => ({
      GEMINI_API_KEY: 'direct-key',
      TOKENROUTER_API_KEY: 'tr-key',
    })[name],
  };

  const okGeminiResponse = () => Response.json({
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify({
            eventDay: '2026-12-30',
            hallId: 'hall-1',
            hallName: '南1',
            boothCode: '1234',
            circleName: '企業ブース',
            boothNotice: null,
            products: [{ name: 'アクスタ', referenceUnitPriceMinor: 1650, purchaseLimitText: null, selected: true, quantity: 1, cropBox: { imageIndex: 0, ymin: 100, xmin: 100, ymax: 400, xmax: 400 } }],
          }),
        }],
      },
    }],
  });

  await callTweetAiProvider({
    modelId: 'gemini',
    env: dualEnv,
    days: ['2026-12-30'],
    halls: [{ id: 'hall-1', name: '南1' }],
    manualText: 'お品書き 企業ブース',
    timeoutMs: 36_000,
    fetchImpl: async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return okGeminiResponse();
    },
  });

  assert.equal(capturedBodies.length, 1);
  const genCfg25 = capturedBodies[0].generationConfig as Record<string, unknown>;
  assert.deepEqual(genCfg25.thinkingConfig, { thinkingBudget: 0 }, 'default gemini-2.5-flash without userPurchaseNote must set thinkingBudget=0');
  assert.equal(genCfg25.maxOutputTokens, 2048);
  assert.equal(
    requestedTimeouts[0],
    14_000,
    `Primary route timeout on 36s budget must be capped at 14s for fast backup failover, got ${requestedTimeouts[0]}ms`,
  );

  // Explicit Gemini 3.5 override with userPurchaseNote uses thinkingLevel="LOW"
  await callTweetAiProvider({
    modelId: 'gemini',
    env: { get: (name: string) => ({ GEMINI_API_KEY: 'direct-key', GEMINI_TWEET_AUTOFILL_MODEL: 'gemini-3.5-flash' })[name] },
    days: ['2026-12-30'],
    halls: [{ id: 'hall-1', name: '南1' }],
    manualText: 'お品書き 3.5',
    userPurchaseNote: 'アクスタ 1個',
    fetchImpl: async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return okGeminiResponse();
    },
  });
  const genCfg35 = capturedBodies[1].generationConfig as Record<string, unknown>;
  assert.deepEqual(genCfg35.thinkingConfig, { thinkingLevel: 'LOW' }, 'gemini-3.5-flash with userPurchaseNote must use Gemini 3 thinkingLevel="LOW"');

  // TokenRouter GPT-5 (openai/gpt-5.4-mini) uses max_completion_tokens=2048 and reasoning_effort="low"
  let gpt5Body: Record<string, unknown> | undefined;
  await callTweetAiProvider({
    modelId: 'openai',
    env: { get: (name: string) => ({ TOKENROUTER_API_KEY: 'tr-key' })[name] },
    days: ['2026-12-30'],
    halls: [{ id: 'hall-1', name: '南1' }],
    manualText: 'お品書き GPT-5',
    fetchImpl: async (_url, init) => {
      gpt5Body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              eventDay: '2026-12-30',
              hallId: 'hall-1',
              hallName: '南1',
              boothCode: '1234',
              circleName: 'GPT5',
              boothNotice: null,
              products: [{ name: '新刊', referenceUnitPriceMinor: 1000, purchaseLimitText: null, selected: true, quantity: 1, cropBox: null }],
            }),
          },
        }],
      });
    },
  });
  assert.ok(gpt5Body);
  assert.equal(gpt5Body.max_completion_tokens, 2048);
  assert.equal(gpt5Body.reasoning_effort, 'low');
  assert.equal('max_tokens' in gpt5Body, false, 'openai/gpt-5.4-mini on TokenRouter must not send legacy max_tokens');
});

test('2D: system prompt Rule 4 explicitly allows shared group-photo cropBox while forbidding full-poster cropBox', () => {
  const prompt = buildTweetAiSystemPrompt();
  assert.match(prompt, /group photo|group-photo/i, 'System prompt must explicitly permit group-photo block cropBox');
  assert.match(prompt, /poster|entire catalog/i, 'System prompt must still forbid returning the entire poster/page as a single cropBox');
});

// ============================================================================
// 3. useFieldSheetDrag free stepless drawer mode on .booth-product-value
// ============================================================================

type FakeNodeOptions = {
  tagName?: string;
  classes?: string[];
  attrs?: Record<string, string>;
  scrollHeight?: number;
  clientHeight?: number;
  scrollWidth?: number;
  clientWidth?: number;
  offsetHeight?: number;
  touchAction?: string;
  overflowX?: string;
};

function installSheetDom(t: TestContext, opts: {
  heights?: { low: number; middle: number; high: number };
  scrollHeight?: number;
  clientHeight?: number;
  initialScrollTop?: number;
} = {}) {
  const heights = { low: 150, middle: 280, high: 680, ...opts.heights };
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    activeElement: null as unknown,
  });

  class FakeStyle {
    values = new Map<string, string>();
    cssText = '';
    transform = '';
    opacity = '';
    willChange = '';
    pointerEvents = '';
    setProperty(k: string, v: string) { this.values.set(k, v); }
    getPropertyValue(k: string) { return this.values.get(k) ?? ''; }
    removeProperty(k: string) {
      this.values.delete(k);
      if (k === 'transform') this.transform = '';
      if (k === 'opacity') this.opacity = '';
      if (k === 'will-change') this.willChange = '';
      if (k === 'pointer-events') this.pointerEvents = '';
    }
  }

  class FakeNode extends EventTarget {
    parentElement: FakeElement | null = null;
    ownerDocument = doc;
    nodeType = 1;
  }

  class FakeElement extends FakeNode {
    tagName: string;
    classList: { contains: (c: string) => boolean };
    dataset: Record<string, string | undefined> = {};
    style = new FakeStyle();
    children: FakeElement[] = [];
    scrollTop = 0;
    scrollHeight: number;
    clientHeight: number;
    scrollWidth: number;
    clientWidth: number;
    offsetHeight: number;
    inert = false;
    private classes: Set<string>;
    private attrs: Map<string, string>;
    private touchActionVal: string;
    private overflowXVal: string;

    constructor(init: FakeNodeOptions = {}) {
      super();
      this.tagName = (init.tagName ?? 'DIV').toUpperCase();
      this.classes = new Set(init.classes ?? []);
      this.classList = { contains: (c: string) => this.classes.has(c) };
      this.attrs = new Map(Object.entries(init.attrs ?? {}));
      this.scrollHeight = init.scrollHeight ?? 280;
      this.clientHeight = init.clientHeight ?? 280;
      this.scrollWidth = init.scrollWidth ?? 390;
      this.clientWidth = init.clientWidth ?? 390;
      this.offsetHeight = init.offsetHeight ?? this.clientHeight;
      this.touchActionVal = init.touchAction ?? 'auto';
      this.overflowXVal = init.overflowX ?? 'visible';
    }

    append(...nodes: FakeElement[]) {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    }

    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setPointerCapture() {}

    contains(node: FakeNode | null): boolean {
      let cur: FakeNode | null = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    matches(selector: string): boolean {
      return selector.split(',').some(raw => {
        const part = raw.trim();
        if (!part) return false;
        if (part.startsWith('.')) return this.classes.has(part.slice(1));
        if (part.startsWith('[') && part.endsWith(']')) {
          const inner = part.slice(1, -1);
          const [k, v] = inner.split('=');
          const actual = this.attrs.get(k);
          if (v === undefined) return actual !== undefined || Object.hasOwn(this.dataset, k.replace(/^data-/, ''));
          return actual === v.replace(/^["']|["']$/g, '');
        }
        return this.tagName === part.toUpperCase();
      });
    }

    closest(selector: string): FakeElement | null {
      let cur: FakeElement | null = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelector(selector: string): FakeElement | null {
      for (const child of this.children) {
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      for (const child of this.children) {
        if (child.matches(selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
      return out;
    }

    getBoundingClientRect() {
      const probeMatch = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText);
      if (probeMatch) return { height: heights[probeMatch[1] as MapSheetLevel] };
      const freeHeight = parseFloat(this.style.getPropertyValue('--map-sheet-free-height'));
      if (this.dataset.mapDragMode === 'free' && this.dataset.mapLevel !== 'high' && Number.isFinite(freeHeight)) {
        return { height: freeHeight };
      }
      const level = (this.dataset.mapLevel as MapSheetLevel | undefined) ?? 'middle';
      return { height: heights[level] };
    }

    _computedStyle() {
      return { touchAction: this.touchActionVal, overflowX: this.overflowXVal };
    }
  }

  class FakeHTMLElement extends FakeElement {}
  class FakeHTMLInputElement extends FakeHTMLElement { type = 'text'; }
  class FakeHTMLTextAreaElement extends FakeHTMLElement {}
  class FakePointerEvent extends Event {
    pointerId = 1;
    pointerType = 'mouse';
    button = 0;
    isPrimary = true;
    clientX = 0;
    clientY = 0;
  }

  let rafCallback: FrameRequestCallback | undefined;
  const win = Object.assign(new EventTarget(), {
    document: doc,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: (el: FakeElement) => el._computedStyle(),
    HTMLIFrameElement: class {},
  });

  Object.assign(doc, {
    createElement: (tag: string) => new FakeHTMLElement({ tagName: tag }),
  });

  const globals: Record<string, unknown> = {
    window: win,
    document: doc,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    PointerEvent: FakePointerEvent,
    matchMedia: win.matchMedia,
    requestAnimationFrame: (cb: FrameRequestCallback) => { rafCallback = cb; return 1; },
    cancelAnimationFrame: () => { rafCallback = undefined; },
    ResizeObserver: class { observe() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const prev = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  const page = new FakeHTMLElement({ classes: ['live-field-page'] });
  const backdrop = new FakeHTMLElement({ classes: ['field-backdrop'] });
  const sheet = new FakeHTMLElement({
    classes: ['field-sheet'],
    scrollHeight: opts.scrollHeight ?? 800,
    clientHeight: opts.clientHeight ?? heights.middle,
    offsetHeight: opts.clientHeight ?? heights.middle,
    touchAction: 'pan-x pinch-zoom',
  });
  sheet.dataset.dragBody = '';
  sheet.dataset.mapLevel = 'middle';
  sheet.scrollTop = opts.initialScrollTop ?? 0;

  const content = new FakeHTMLElement({ classes: ['field-sheet-content'] });
  const productsSection = new FakeHTMLElement({ classes: ['booth-detail-products'], touchAction: 'pan-x pinch-zoom' });
  const priceBtn = new FakeHTMLElement({ tagName: 'button', classes: ['booth-product-value'], touchAction: 'pan-x pinch-zoom' });
  const carousel = new FakeHTMLElement({ classes: ['booth-detail-carousel'], attrs: { 'data-field-sheet-pull': '' } });
  const carouselImg = new FakeHTMLElement({ tagName: 'button', classes: ['booth-carousel-slide'] });

  page.append(backdrop);
  backdrop.append(sheet);
  sheet.append(content);
  content.append(productsSection, carousel);
  productsSection.append(priceBtn);
  carousel.append(carouselImg);

  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  let level: MapSheetLevel = 'middle';
  const parked = { current: undefined as number | undefined };
  let closed = false;

  function Harness() {
    const panelRef = useRef<HTMLElement | null>(null);
    panelRef.current = sheet as unknown as HTMLElement;
    useFieldSheetDrag(panelRef, () => { closed = true; return true; }, true, false, {
      mapSheet: {
        level,
        free: true,
        parked,
        onLevel: next => { level = next; sheet.dataset.mapLevel = next; },
      },
    });
    return null;
  }

  const cleanup = async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  t.after(cleanup);

  function flushOpening() {
    const first = rafCallback;
    rafCallback = undefined;
    if (!first) return;
    first(1000);
    const second = rafCallback as FrameRequestCallback | undefined;
    rafCallback = undefined;
    if (second) second(1500);
  }

  function dispatchTouch(
    target: FakeElement,
    type: 'touchstart' | 'touchmove' | 'touchend',
    x: number,
    y: number,
    timeStamp: number,
    id = 1,
  ) {
    const touch = { identifier: id, clientX: x, clientY: y };
    const event = Object.assign(new Event(type, { cancelable: true, bubbles: true }), {
      touches: type === 'touchend' ? [] : [touch],
      changedTouches: [touch],
    });
    Object.defineProperty(event, 'target', { value: target, configurable: true });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp, configurable: true });
    if (type === 'touchend') {
      win.dispatchEvent(event);
    } else {
      sheet.dispatchEvent(event);
    }
    return event;
  }

  function parseSheetTranslateY(): number | null {
    const m = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px,\s*0\)/.exec(sheet.style.transform);
    return m ? parseFloat(m[1]) : null;
  }

  return {
    root,
    Harness,
    sheet,
    priceBtn,
    carouselImg,
    heights,
    parked,
    getLevel: () => level,
    isClosed: () => closed,
    flushOpening,
    dispatchTouch,
    parseSheetTranslateY,
  };
}

test('3A: free stepless drawer from .booth-product-value with right-thumb arc (dx=11, dy=13) starts map handoff on frame 1 with zero swallowed travel', async t => {
  const dom = installSheetDom(t, { scrollHeight: 800, clientHeight: 280, initialScrollTop: 0 });
  await act(async () => dom.root.render(createElement(dom.Harness)));
  dom.flushOpening();
  assert.equal(dom.sheet.dataset.mapDragMode, 'free');
  assert.equal(dom.sheet.dataset.sheetMotion, 'rest');

  // Press on price button, arc horizontally first (dx=11, dy=8), then reach (dx=11, dy=13)
  dom.dispatchTouch(dom.priceBtn, 'touchstart', 300, 500, 100);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 508, 116);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 513, 132);

  assert.equal(dom.sheet.dataset.sheetMotion, 'dragging', 'Right-thumb arc dx=11, dy=13 on .booth-product-value must lock vertical drag instead of aborting');
  // At heights.middle=280, heights.high=680, dy=+13 -> visible height = 280 - 13 = 267 -> translateY = 680 - 267 = 413
  const translateYFrame1 = dom.parseSheetTranslateY();
  assert.equal(
    translateYFrame1,
    680 - (280 - 13),
    `First locked downward frame must move drawer immediately by 13px (translateY=413) with zero swallowed displacement, got ${translateYFrame1}`,
  );

  // Continue pulling down to y=550 (dy=+50 -> visible height = 230) and release -> parks cleanly at 230px
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 312, 550, 160);
  assert.equal(dom.parseSheetTranslateY(), 680 - 230);
  dom.dispatchTouch(dom.priceBtn, 'touchend', 312, 550, 170);
  assert.equal(dom.parked.current, 230);
  assert.equal(dom.sheet.dataset.sheetMotion, 'rest');

  // Post-drag synthetic click on price button must be suppressed
  const postDragClick = Object.assign(new Event('click', { cancelable: true }), { detail: 1 });
  Object.defineProperty(postDragClick, 'target', { value: dom.priceBtn, configurable: true });
  Object.defineProperty(postDragClick, 'timeStamp', { value: 190, configurable: true });
  dom.sheet.dispatchEvent(postDragClick);
  assert.equal(postDragClick.defaultPrevented, true, 'Synthetic click after drag must be suppressed');
});

test('3B: free stepless drawer from .booth-product-value reverses smoothly from downward handoff to upward scroll and handles upward micro-arc', async t => {
  const dom = installSheetDom(t, { scrollHeight: 800, clientHeight: 280, initialScrollTop: 0 });
  await act(async () => dom.root.render(createElement(dom.Harness)));
  dom.flushOpening();

  // Pull down first (map handoff), then reverse up past start.y without lifting finger -> hands back to scrollTop!
  dom.dispatchTouch(dom.priceBtn, 'touchstart', 300, 500, 100);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 513, 116);
  assert.equal(dom.parseSheetTranslateY(), 680 - 267);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 480, 140);
  assert.equal(dom.sheet.scrollTop, 20, 'Reversing upward past start.y must seamlessly hand travel back to content scroll');
  dom.dispatchTouch(dom.priceBtn, 'touchend', 311, 480, 150);

  // Reset scrollTop to 0 and drag UP with micro-arc (dx=11, dy=-13) directly from .booth-product-value
  dom.sheet.scrollTop = 0;
  dom.dispatchTouch(dom.priceBtn, 'touchstart', 300, 500, 300);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 487, 316);
  assert.equal(dom.sheet.dataset.sheetMotion, 'dragging', 'Upward micro-arc dx=11, dy=-13 on .booth-product-value must engage vertical scroll');
  assert.ok(dom.sheet.scrollTop > 0, `First locked upward frame must scroll immediately (got scrollTop=${dom.sheet.scrollTop})`);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 311, 450, 340);
  assert.ok(dom.sheet.scrollTop >= 40, `Continued upward drag must keep scrolling smoothly (got scrollTop=${dom.sheet.scrollTop})`);
  dom.dispatchTouch(dom.priceBtn, 'touchend', 311, 450, 350);
});

test('3C: short tap on .booth-product-value triggers price edit click cleanly, while horizontal swipe on carousel still yields', async t => {
  const dom = installSheetDom(t, { scrollHeight: 800, clientHeight: 280, initialScrollTop: 0 });
  await act(async () => dom.root.render(createElement(dom.Harness)));
  dom.flushOpening();

  // Short tap with realistic micro-tremor (dx=3, dy=5) -> NOT a drag, click passes through!
  dom.dispatchTouch(dom.priceBtn, 'touchstart', 300, 500, 100);
  dom.dispatchTouch(dom.priceBtn, 'touchmove', 303, 505, 116);
  dom.dispatchTouch(dom.priceBtn, 'touchend', 303, 505, 130);
  assert.equal(dom.sheet.dataset.sheetMotion, 'rest');

  const tapClick = Object.assign(new Event('click', { cancelable: true }), { detail: 1 });
  Object.defineProperty(tapClick, 'target', { value: dom.priceBtn, configurable: true });
  Object.defineProperty(tapClick, 'timeStamp', { value: 145, configurable: true });
  dom.sheet.dispatchEvent(tapClick);
  assert.equal(tapClick.defaultPrevented, false, 'Short tap on .booth-product-value must NEVER be suppressed');

  // Horizontal swipe on image carousel still yields immediately
  dom.dispatchTouch(dom.carouselImg, 'touchstart', 200, 400, 300);
  dom.dispatchTouch(dom.carouselImg, 'touchmove', 213, 404, 316);
  dom.dispatchTouch(dom.carouselImg, 'touchmove', 213, 430, 332);
  assert.equal(dom.sheet.dataset.sheetMotion, 'rest', 'Horizontal swipe inside .booth-detail-carousel must yield to carousel');
});
