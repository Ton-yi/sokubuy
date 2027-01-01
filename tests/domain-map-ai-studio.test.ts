import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { validateMapTemplateFile } from '../src/domain/map-template-file.ts';
import { detectMapGeometry, type RgbaImageInput } from '../src/lib/map-ai-geometry.ts';
import {
  buildInitialAiBlocks,
  compileAiDraftToMapTemplate,
  countAiDraftBooths,
  cycleAiBlockStartCorner,
  flipAiBlockDirection,
  toggleAiBlockCols,
  toggleAiBlockIncluded,
  toggleAiBlockSplit,
  updateAiBlockPrefix,
} from '../src/lib/map-ai-compiler.ts';
import { createMapAiDraftHandler } from '../supabase/functions/map-ai-draft/handler.ts';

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

/** Synthesizes a crisp 1024x768 hall floor image with islands, walls, pillars, and speckles. */
function makeSyntheticHallImage(): RgbaImageInput {
  const width = 1024;
  const height = 768;
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255); // pure white background

  const setPixel = (x: number, y: number, gray: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
    data[i + 3] = 255;
  };

  const drawRectOutline = (x0: number, y0: number, w: number, h: number, gray = 40) => {
    for (let x = x0; x < x0 + w; x++) {
      setPixel(x, y0, gray);
      setPixel(x, y0 + h - 1, gray);
    }
    for (let y = y0; y < y0 + h; y++) {
      setPixel(x0, y, gray);
      setPixel(x0 + w - 1, y, gray);
    }
  };

  const fillRect = (x0: number, y0: number, w: number, h: number, gray = 30) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) setPixel(x, y, gray);
    }
  };

  const drawIsland = (x0: number, y0: number, w: number, rows: number, rowH: number, cols: 1 | 2) => {
    const h = rows * rowH + 1;
    drawRectOutline(x0, y0, w, h, 35);
    for (let r = 1; r < rows; r++) {
      const y = y0 + r * rowH;
      for (let x = x0; x < x0 + w; x++) setPixel(x, y, 50);
    }
    if (cols === 2) {
      const cx = x0 + Math.floor(w / 2);
      for (let y = y0; y < y0 + h; y++) setPixel(cx, y, 40);
    }
  };

  // Top band: 3 double-column islands (10 rows each, pitch = 10px) + 1 single-column island
  drawIsland(140, 170, 24, 10, 10, 2);
  drawIsland(210, 170, 24, 10, 10, 2);
  drawIsland(280, 170, 24, 10, 10, 2);
  drawIsland(360, 170, 14, 10, 10, 1);

  // Top perimeter wall strip (above islands)
  drawRectOutline(160, 95, 72, 10, 45);
  for (let i = 1; i < 6; i++) {
    const x = 160 + i * 12;
    for (let y = 95; y < 105; y++) setPixel(x, y, 55);
  }

  // Left perimeter wall strip (left of islands)
  drawRectOutline(45, 200, 10, 60, 45);
  for (let i = 1; i < 5; i++) {
    const y = 200 + i * 12;
    for (let x = 45; x < 55; x++) setPixel(x, y, 55);
  }

  // Solid black structural pillar (must be rejected as non-booth)
  fillRect(500, 200, 22, 90, 20);
  // Random tiny noise speckles (must be rejected)
  fillRect(600, 210, 3, 3, 20);
  fillRect(620, 250, 2, 2, 20);

  return { width, height, data };
}

test('Wave E4 Stage 1: pure TS geometry detector extracts 2-col/1-col islands & wall strips while rejecting pillars/noise', () => {
  const img = makeSyntheticHallImage();
  const result = detectMapGeometry(img);

  assert.equal(result.imageSize.width, 1024);
  assert.equal(result.imageSize.height, 768);
  assert.equal(result.islands.length, 4, `Expected 4 islands, got ${result.islands.length}`);

  const twoCol = result.islands.filter(i => i.cols === 2);
  const oneCol = result.islands.filter(i => i.cols === 1);
  assert.equal(twoCol.length, 3, 'Expected three 2-column islands');
  assert.equal(oneCol.length, 1, 'Expected one 1-column island');

  for (const isl of result.islands) {
    assert.ok(isl.estRowsByPitch >= 8 && isl.estRowsByPitch <= 12, `Unexpected row estimate ${isl.estRowsByPitch}`);
    assert.ok(isl.norm.x >= 0 && isl.norm.width > 0 && isl.norm.x + isl.norm.width <= 1);
    assert.ok(isl.norm.y >= 0 && isl.norm.height > 0 && isl.norm.y + isl.norm.height <= 1);
  }

  const topWalls = result.wallCandidates.filter(w => w.side === 'top');
  const leftWalls = result.wallCandidates.filter(w => w.side === 'left');
  assert.ok(topWalls.length >= 1, 'Expected top perimeter wall candidate');
  assert.ok(leftWalls.length >= 1, 'Expected left perimeter wall candidate');
});

test('Wave E4 Stage 3: deterministic compiler builds valid stallrun.map-template.v1 with AI labels, offline fallbacks, and review edits', () => {
  const img = makeSyntheticHallImage();
  const detection = detectMapGeometry(img);

  // Partial AI labels (omit 2 islands to test editable placeholder fallback)
  const blocks = buildInitialAiBlocks(detection, [
    { id: detection.islands[0].id, prefix: 'ア', startNumber: 1, startCorner: 'bottom-left', flow: 'snake', split: 'double', confidence: 'high' },
    { id: detection.islands[1].id, prefix: 'A', startNumber: 1, startCorner: 'top-left', flow: 'parallel-down', split: 'single', confidence: 'high' },
    { id: detection.wallCandidates[0].id, prefix: '東7壁', startNumber: 1, startCorner: 'top-right', flow: 'right-to-left', split: 'double', confidence: 'medium' },
  ]);

  assert.ok(blocks.length >= 5);
  assert.equal(blocks[0].prefix, 'ア');
  assert.equal(blocks[1].prefix, 'A');
  // Unlabeled islands receive non-empty editable fallback prefixes
  assert.ok(blocks[2].prefix.length >= 1 && blocks[2].confidence === 'fallback');
  assert.ok(blocks[3].prefix.length >= 1 && blocks[3].confidence === 'fallback');

  // Exercise inline review mutations
  let edited = updateAiBlockPrefix(blocks, blocks[2].id, 'あ');
  edited = flipAiBlockDirection(edited, blocks[0].id);
  edited = cycleAiBlockStartCorner(edited, blocks[1].id);
  edited = toggleAiBlockCols(edited, blocks[3].id);
  edited = toggleAiBlockSplit(edited, blocks[1].id);
  const beforeDiscard = countAiDraftBooths(edited);
  const withDiscarded = toggleAiBlockIncluded(edited, blocks[3].id);
  const afterDiscard = countAiDraftBooths(withDiscarded);
  assert.ok(afterDiscard.totalBooths < beforeDiscard.totalBooths);

  // Even if user assigns duplicate prefixes across two islands, compiler guarantees valid unique booth codes
  const dupPrefixEdited = updateAiBlockPrefix(withDiscarded, blocks[2].id, 'ア');
  const compiled = compileAiDraftToMapTemplate({
    name: 'AI Draft East 4-6',
    background: { name: 'east46.png', width: 1024, height: 768, opacity: 0.7 },
    hyphenated: true,
    blocks: dupPrefixEdited,
  });

  // Must pass strict repository validator with zero exceptions
  validateMapTemplateFile(compiled);
  assert.equal(compiled.format, 'stallrun.map-template.v1');
  assert.equal(compiled.numbering.format, 'hyphenated');
  assert.ok(compiled.cells.length > 0);
  assert.ok(compiled.groups && compiled.groups.length > 0);

  // Same-prefix lower island 1-10 + upper island 31-40 must preserve both exact ranges without shifting
  const splitPrefixBlocks = buildInitialAiBlocks(detection, [
    { id: detection.islands[0].id, prefix: 'ア', startNumber: 31, startCorner: 'bottom-left', flow: 'snake', split: 'double', confidence: 'high' },
    { id: detection.islands[1].id, prefix: 'ア', startNumber: 1, startCorner: 'bottom-left', flow: 'snake', split: 'double', confidence: 'high' },
  ]).slice(0, 2);
  const splitPrefixTemplate = compileAiDraftToMapTemplate({
    name: 'Split Prefix Ranges',
    background: { name: 'east46.png', width: 1024, height: 768, opacity: 0.7 },
    hyphenated: false,
    blocks: splitPrefixBlocks,
  });
  validateMapTemplateFile(splitPrefixTemplate);
  const nums = new Set(splitPrefixTemplate.cells.map(c => c.number));
  assert.ok(nums.has(1) && nums.has(31), 'Non-overlapping requested ranges for same prefix must be preserved');

  // Also test compact format + offline-only (no AI labels at all)
  const offlineBlocks = buildInitialAiBlocks(detection);
  const offlineTemplate = compileAiDraftToMapTemplate({
    name: 'Offline Geometry Draft',
    background: { name: 'east46.png', width: 1024, height: 768, opacity: 0.7 },
    hyphenated: false,
    blocks: offlineBlocks,
  });
  validateMapTemplateFile(offlineTemplate);
  assert.equal(offlineTemplate.numbering.format, 'compact');
});

test('Wave E4 Stage 2: map-ai-draft Edge Function verifies JWT, team map capability, platform Gemini settings, and structured output', async () => {
  const TEAM_ID = '00000000-0000-4000-8000-000000000101';
  const USER_ID = '00000000-0000-4000-8000-000000000201';
  const mockPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const makeCaller = (canEditTemplates: boolean) => (_jwt: string) => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID, is_anonymous: false } }, error: null }),
    },
    rpc: async (fn: string) => {
      if (fn === 'get_map_asset_capabilities') {
        return { data: { canReadTemplates: true, canEditTemplates, canManageCatalogue: canEditTemplates }, error: null };
      }
      return { data: null, error: null };
    },
  }) as never;

  // Mock PostgREST builder: PromiseLike (then ONLY, NO .catch) to guard against P0 TypeError regressions
  const promiseLike = <T,>(value: T): PromiseLike<T> => ({
    then: (onFulfilled, onRejected) => Promise.resolve(value).then(onFulfilled, onRejected),
  });

  const makeService = (geminiEnabled: boolean, opts: { failSettings?: boolean } = {}) => ({
    rpc: (fn: string, params?: Record<string, unknown>) => {
      if (fn === 'tweet_ai_get_platform_settings') {
        if (opts.failSettings) return promiseLike({ data: null, error: { code: '50000', message: 'db down' } });
        return promiseLike({
          data: {
            inheritsEnvironmentChannelOrder: true,
            modelOrder: ['gemini', 'agnes', 'openai', 'kimi'],
            enabledModels: geminiEnabled ? ['gemini'] : ['agnes'],
            defaultChannelOrder: ['direct'],
            channelOrderByModel: {},
            modelOverrides: {},
            version: 1,
          },
          error: null,
        });
      }
      if (fn === 'tweet_ai_resolve_context') {
        return promiseLike({ data: { canUseAi: true, allowVision: true }, error: null });
      }
      if (fn === 'tweet_ai_reserve_quota') {
        // Strictly validate exact database signature (p_model_id, p_include_vision — no unsupported keys)
        const keys = Object.keys(params ?? {}).sort();
        const expected = ['p_actor_kind', 'p_actor_user_id', 'p_event_id', 'p_include_vision', 'p_model_id', 'p_portal_token', 'p_team_id'];
        if (JSON.stringify(keys) !== JSON.stringify(expected) || params?.p_model_id !== 'gemini' || params?.p_include_vision !== true) {
          return promiseLike({ data: null, error: { code: 'PGRST202', message: 'Function signature mismatch' } });
        }
        return promiseLike({ data: { reservationId: 'resv-1' }, error: null });
      }
      if (fn === 'tweet_ai_finalize_quota') return promiseLike({ data: { reservationId: 'resv-1', status: 'committed' }, error: null });
      return promiseLike({ data: { ok: true }, error: null });
    },
  }) as never;

  const envMap = new Map<string, string>([
    ['GEMINI_API_KEY', 'test-gemini-key'],
    ['GEMINI_MODEL', 'gemini-3.5-flash'],
  ]);
  const env = { get: (name: string) => envMap.get(name) };

  const sampleBody = {
    teamId: TEAM_ID,
    imageSize: { width: 1024, height: 768 },
    overviewImage: { mimeType: 'image/png', dataBase64: mockPngBase64 },
    crops: [{ label: 'region_1', mimeType: 'image/png', dataBase64: mockPngBase64 }],
    candidates: [
      { id: 'I001', kind: 'island', cols: 2, rows: 10, norm: { x: 0.1, y: 0.2, width: 0.05, height: 0.2 } },
      { id: 'W001', kind: 'wall', side: 'top', rows: 6, norm: { x: 0.1, y: 0.08, width: 0.12, height: 0.02 } },
    ],
  };

  // 1. Missing JWT -> 401
  const handler = createMapAiDraftHandler({
    service: makeService(true),
    caller: makeCaller(true),
    env,
    fetchImpl: async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              blocks: [
                { id: 'I001', prefix: 'ア', startNumber: 1, startCorner: 'bottom-left', flow: 'snake', split: 'double', confidence: 'high' },
                { id: 'W001', prefix: '東7壁', startNumber: 1, startCorner: 'top-right', flow: 'right-to-left', split: 'double', confidence: 'medium' },
                { id: 'UNKNOWN_999', prefix: 'Z', startNumber: 1, startCorner: 'top-left', flow: 'snake', split: 'single', confidence: 'high' },
              ],
            }),
          }],
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });

  const unauthRes = await handler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sampleBody),
  }));
  assert.equal(unauthRes.status, 401);

  // 2. Non-editor -> 403
  const forbiddenHandler = createMapAiDraftHandler({
    service: makeService(true),
    caller: makeCaller(false),
    env,
    fetchImpl: async () => { throw new Error('Should not reach Gemini'); },
  });
  const forbRes = await forbiddenHandler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify(sampleBody),
  }));
  assert.equal(forbRes.status, 403);

  // 3. Disabled Gemini channel in platform_ai_settings -> 403
  const EVENT_ID = '00000000-0000-4000-8000-000000000999';
  const disabledHandler = createMapAiDraftHandler({
    service: makeService(false),
    caller: makeCaller(true),
    env,
    fetchImpl: async () => { throw new Error('Should not reach Gemini'); },
  });
  const disRes = await disabledHandler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify({ ...sampleBody, eventId: EVENT_ID }),
  }));
  assert.equal(disRes.status, 403);

  // 3b. Fail-closed checks: missing event & no active event -> 403; malformed eventId -> 400; missing service -> 503; settings RPC error -> 503
  const noEventRes = await handler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify(sampleBody),
  }));
  assert.equal(noEventRes.status, 403);

  const badEvRes = await handler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify({ ...sampleBody, eventId: 'not-a-uuid' }),
  }));
  assert.equal(badEvRes.status, 400);

  const noSvcHandler = createMapAiDraftHandler({ service: null, caller: makeCaller(true), env });
  const noSvcRes = await noSvcHandler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify(sampleBody),
  }));
  assert.equal(noSvcRes.status, 503);

  const errSettingsHandler = createMapAiDraftHandler({
    service: makeService(true, { failSettings: true }),
    caller: makeCaller(true),
    env,
  });
  const errSettingsRes = await errSettingsHandler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify(sampleBody),
  }));
  assert.equal(errSettingsRes.status, 503);

  // 4. Authorized request with eventId exercises PromiseLike quota reserve + finalize without .catch() TypeError
  const okRes = await handler(new Request('https://example.test/map-ai-draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-jwt' },
    body: JSON.stringify({ ...sampleBody, eventId: EVENT_ID }),
  }));
  assert.equal(okRes.status, 200);
  const payload = await okRes.json() as { labels: Array<{ id: string; prefix: string }>; modelUsed: string };
  assert.equal(payload.labels.length, 2, 'Unknown candidate IDs must be stripped');
  assert.equal(payload.labels[0].id, 'I001');
  assert.equal(payload.labels[0].prefix, 'ア');
  assert.equal(payload.labels[1].id, 'W001');
  assert.equal(payload.labels[1].prefix, '東7壁');
  assert.equal(payload.modelUsed, 'gemini-3.5-flash');
});

test('Wave E4 UI: line caps, OKLCH-only CSS, React.lazy loading, and trilingual SSR smoke', async () => {
  const modalSrc = readFileSync('src/components/map-workbench/MapAiStudioModal.tsx', 'utf8');
  const canvasSrc = readFileSync('src/components/map-workbench/MapAiStudioCanvas.tsx', 'utf8');
  const cssSrc = readFileSync('src/components/map-workbench/map-ai-studio.css', 'utf8');
  const geomSrc = readFileSync('src/lib/map-ai-geometry.ts', 'utf8');
  const compSrc = readFileSync('src/lib/map-ai-compiler.ts', 'utf8');
  const mapMgmtSrc = readFileSync('src/components/MapManagement.tsx', 'utf8');
  const workbenchSrc = readFileSync('src/components/MapDraftWorkbench.tsx', 'utf8');

  assert.ok(modalSrc.split('\n').length <= 400, `MapAiStudioModal.tsx exceeds 400 lines (${modalSrc.split('\n').length})`);
  assert.ok(canvasSrc.split('\n').length <= 400, `MapAiStudioCanvas.tsx exceeds 400 lines (${canvasSrc.split('\n').length})`);
  assert.ok(cssSrc.split('\n').length <= 360, `map-ai-studio.css exceeds 360 lines (${cssSrc.split('\n').length})`);
  assert.ok(geomSrc.split('\n').length <= 400, `map-ai-geometry.ts exceeds 400 lines (${geomSrc.split('\n').length})`);
  assert.ok(compSrc.split('\n').length <= 400, `map-ai-compiler.ts exceeds 400 lines (${compSrc.split('\n').length})`);
  assert.ok(mapMgmtSrc.split('\n').length < 2000, `MapManagement.tsx must remain < 2000 lines (${mapMgmtSrc.split('\n').length})`);
  assert.ok(workbenchSrc.split('\n').length < 1200, `MapDraftWorkbench.tsx must remain < 1200 lines (${workbenchSrc.split('\n').length})`);

  const strippedCss = cssSrc.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(strippedCss, /#[0-9a-fA-F]{3,8}\b/, 'map-ai-studio.css must not contain hex colors');
  assert.doesNotMatch(strippedCss, /\brgba?\s*\(/i, 'map-ai-studio.css must not contain rgb()/rgba()');
  assert.doesNotMatch(strippedCss, /\bhsla?\s*\(/i, 'map-ai-studio.css must not contain hsl()/hsla()');

  assert.match(workbenchSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/map-workbench\/MapAiStudioModal\.tsx['"]\)\)/);

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: MapAiStudioModal } = await server.ssrLoadModule('/src/components/map-workbench/MapAiStudioModal.tsx');
  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(
        createElement(MapAiStudioModal, {
          client: {} as never,
          userId: '00000000-0000-4000-8000-000000000201',
          teamId: '00000000-0000-4000-8000-000000000101',
          venues: [],
          halls: [],
          scope: 'team:a',
          defaultHyphenated: true,
          onConfirmDraft: () => {},
          onClose: () => {},
        }),
      );
      assert.ok(html.includes('map-ai-studio-dialog'), `MapAiStudioModal missing root class in ${locale}`);
      assert.equal(html.includes('undefined'), false, `Unexpected undefined in MapAiStudioModal (${locale})`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
