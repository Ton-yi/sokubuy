import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { generateBoothUnits, hitTestBooth } from '../src/domain/booths.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { defaultMapLabelStyle, layoutMapBoothLabels } from '../src/domain/map-label-style.ts';
import type { BoothCell, EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import {
  loadEventFieldMap,
  loadEventFieldMapBackground,
  type EventMapLocation,
} from '../src/lib/event-maps.ts';
import {
  FieldImageBytes,
  MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS,
  MAP_BACKGROUND_MAX_CACHE_BYTES,
} from '../src/lib/field-image-bytes.ts';
import {
  buildEmptyBoothGridPath,
  partitionFieldMapBooths,
  SPARSE_BOOTH_THRESHOLD,
} from '../src/lib/field-map-sparse.ts';
import {
  computeBufferedLabelViewport,
  selectVisibleBoothLabels,
  type LabelViewportBounds,
} from '../src/lib/map-label-culling.ts';
import {
  draftBoothCount,
  draftCellCount,
  loadCloudMapDraftFile,
  loadCloudMapDraftImage,
  loadCloudMapDraftSummaries,
} from '../src/lib/cloud-map-drafts.ts';
import { searchFieldChatBooths } from '../src/lib/field-chat-booth-catalog.ts';

function buildLargeMapFixture(cellCount = 2665): {
  file: MapTemplateFile;
  map: EventMapSnapshot;
} {
  const numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2 };
  const cols = 65;
  const rows = Math.ceil(cellCount / cols);
  const cellW = 0.85 / cols;
  const cellH = 0.85 / rows;
  const gapX = 0.1 / cols;
  const gapY = 0.1 / rows;
  const cells: BoothCell[] = [];
  for (let i = 0; i < cellCount; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const prefix = `${String.fromCharCode(65 + Math.floor(row / 26))}${String.fromCharCode(65 + (row % 26))}`;
    cells.push({
      id: `cell-${i}`,
      prefix,
      number: col + 1,
      split: 'double',
      splitDirection: i % 5 === 0 ? 'diagonal' : 'vertical',
      geometry: {
        x: 0.02 + col * (cellW + gapX),
        y: 0.02 + row * (cellH + gapY),
        width: cellW,
        height: cellH,
      },
    });
  }
  const units = generateBoothUnits(cells, numbering);
  const file: MapTemplateFile = {
    format: MAP_TEMPLATE_FILE_FORMAT,
    name: 'コミティア東456大型ホール',
    numbering,
    background: { name: 'comitia-east.png', width: 4000, height: 3000, opacity: 1 },
    cells,
  };
  const map: EventMapSnapshot = {
    id: '00000000-0000-4000-8000-000000000010',
    eventId: '00000000-0000-4000-8000-000000000002',
    hallId: '00000000-0000-4000-8000-000000000020',
    name: file.name,
    createdAt: '2026-12-11T00:00:00.000Z',
    templateId: '00000000-0000-4000-8000-000000000030',
    templateVersionId: '00000000-0000-4000-8000-000000000040',
    numbering,
    units,
  };
  return { file, map };
}

function makeMinimalPng(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(24));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

const scope: EventMapLocation = {
  teamId: '00000000-0000-4000-8000-000000000001',
  eventId: '00000000-0000-4000-8000-000000000002',
  mapId: '00000000-0000-4000-8000-000000000010',
};
const userId = '00000000-0000-4000-8000-000000000099';
const operationId = '00000000-0000-4000-8000-000000000004';

function clientWith(fetcher: typeof globalThis.fetch) {
  const client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => new URL(String(input)).pathname === '/functions/v1/media-storage-gateway'
        ? Promise.resolve(Response.json({ mode: 'supabase_fallback' }))
        : fetcher(input, init),
    },
  });
  Object.defineProperty(client, 'auth', {
    value: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'member-token' } },
        error: null,
      }),
    },
  });
  return client;
}

test('Entry 1: 5,330-booth field map opens in < 500ms via single RPC without blocking on slow/failing background', async () => {
  const { file, map } = buildLargeMapFixture(2665);
  assert.equal(map.units.length, 5330);
  const bgPath = `${scope.teamId}/${scope.eventId}/${operationId}`;
  const requests: string[] = [];

  const client = clientWith(async input => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname === '/rest/v1/rpc/get_event_field_map') {
      return Response.json({
        id: map.id,
        hall_id: map.hallId,
        name: map.name,
        event_day: '2026-12-12',
        created_at: map.createdAt,
        template_id: map.templateId,
        template_version_id: map.templateVersionId,
        event_name: 'コミティア154',
        venue_name: '東京ビッグサイト',
        hall_name: '東456',
        schema_version: 1,
        rules: map.numbering,
        background: { ...file.background, path: bgPath },
        units: map.units,
      });
    }
    if (url.pathname.startsWith('/storage/v1/')) {
      return Response.json({ message: 'Simulated slow timeout' }, { status: 504 });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  });

  const t0 = performance.now();
  const result = await loadEventFieldMap(client, scope, new AbortController().signal, false, userId);
  const elapsed = performance.now() - t0;

  assert.equal(result.map.units.length, 5330);
  assert.ok(elapsed < 500, `Expected < 500ms fast map load, got ${elapsed.toFixed(1)}ms`);
  assert.deepEqual(requests, ['/rest/v1/rpc/get_event_field_map']);
  assert.equal(result.image, undefined);
  assert.deepEqual(result.backgroundRef, { bucket: 'stallrun-event-maps', path: bgPath });

  // Background loads independently; if it fails, it rejects cleanly without breaking map metadata.
  await assert.rejects(
    loadEventFieldMapBackground(client, scope, result.backgroundRef!, result.map.templateVersionId, new AbortController().signal, userId),
  );
});

test('Entry 1: 14 MiB map background is accepted into durable cache with 60s timeout policy', async () => {
  assert.equal(MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, 60_000);
  assert.equal(MAP_BACKGROUND_MAX_CACHE_BYTES, 20 * 1024 * 1024);

  const written: Array<{ key: string; size: number; maxSingleBytes?: number }> = [];
  const fakeDisk = new Map<string, { blob: Blob; expires: number }>();
  const bytesCache = new FieldImageBytes({
    read: async (_scope, key) => fakeDisk.get(key),
    write: async (_scope, key, blob, lifetime, _signal, _preload, maxSingleBytes) => {
      written.push({ key, size: blob.size, maxSingleBytes });
      fakeDisk.set(key, { blob, expires: Date.now() + lifetime });
    },
    remove: async (_scope, key) => { if (key) fakeDisk.delete(key); else fakeDisk.clear(); },
  });

  const fourteenMiB = new Blob([new Uint8Array(14 * 1024 * 1024)], { type: 'image/png' });
  let downloadCalls = 0;
  const imgScope = { userId, teamId: scope.teamId, eventId: scope.eventId };
  const first = await bytesCache.read(
    imgScope,
    JSON.stringify(['stallrun-event-maps', 'large-bg']),
    60_000,
    async () => { downloadCalls++; return { blob: fourteenMiB }; },
    undefined,
    undefined,
    { timeoutMs: MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, maxBytes: MAP_BACKGROUND_MAX_CACHE_BYTES },
  );
  await bytesCache.finishWrites(imgScope);

  assert.equal(first.size, 14 * 1024 * 1024);
  assert.equal(downloadCalls, 1);
  assert.equal(written.length, 1, 'Expected 14 MiB map background to be written to durable cache');
  assert.equal(written[0].maxSingleBytes, MAP_BACKGROUND_MAX_CACHE_BYTES);

  // Second read hits cache with zero network download.
  const second = await bytesCache.read(
    imgScope,
    JSON.stringify(['stallrun-event-maps', 'large-bg']),
    60_000,
    async () => { downloadCalls++; return { blob: fourteenMiB }; },
    undefined,
    undefined,
    { timeoutMs: MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, maxBytes: MAP_BACKGROUND_MAX_CACHE_BYTES },
  );
  assert.equal(second.size, 14 * 1024 * 1024);
  assert.equal(downloadCalls, 1, 'Second read of 14 MiB background must hit cache');
});

test('Sparse DOM & hitTestBooth: 5,330 booths render only active nodes while empty clicks hit with O(1) accuracy', () => {
  const { map } = buildLargeMapFixture(2665);
  assert.ok(map.units.length > SPARSE_BOOTH_THRESHOLD);

  const activeSet = new Set([
    map.units[0].code,
    map.units[100].code,
    map.units[2500].code,
    map.units[5329].code,
  ]);
  const partition = partitionFieldMapBooths({
    units: map.units,
    published: true,
    isActive: code => activeSet.has(code),
  });
  assert.equal(partition.sparse, true);
  assert.equal(partition.activeUnits.length, 4, 'Only active booths should become interactive <g> nodes');

  const gridPath = buildEmptyBoothGridPath(map.units, 4000, 3000);
  assert.ok(gridPath.startsWith('M'), 'Empty booths should collapse into a single SVG path');
  assert.ok(gridPath.length > 5000);

  // Verify hitTestBooth accuracy on empty (non-DOM) booths across the entire 5,330-booth grid and diagonal splits.
  const samples = [0, 1, 5, 6, 1234, 1235, 3450, 5328, 5329];
  for (const idx of samples) {
    const unit = map.units[idx];
    const area = unit.hitArea;
    const probe = area.diagonal
      ? area.diagonal.part === 0
        ? { x: area.x + area.width * 0.2, y: area.y + area.height * 0.8 }
        : { x: area.x + area.width * 0.8, y: area.y + area.height * 0.2 }
      : { x: area.x + area.width * 0.5, y: area.y + area.height * 0.5 };
    const hit = hitTestBooth(map, probe);
    assert.equal(hit?.code, unit.code, `Expected empty booth ${unit.code} to be hit accurately`);
  }

  // Performance check: 1,000 hit tests on 5,330 booths must complete well under 50ms.
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    const unit = map.units[(i * 7) % map.units.length];
    const area = unit.hitArea;
    hitTestBooth(map, { x: area.x + area.width * 0.5, y: area.y + area.height * 0.5 });
  }
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 50, `Expected 1,000 hitTestBooth calls on 5,330 booths < 50ms, got ${elapsed.toFixed(1)}ms`);
});

test('Viewport Culling: MapBoothLabels hides unreadable empty labels when zoomed out and culls to visible viewport when zoomed in', () => {
  const { map } = buildLargeMapFixture(2665);
  const canvas = { width: 4000, height: 3000 };
  const layout = layoutMapBoothLabels(map.units, map.numbering, canvas, defaultMapLabelStyle);
  const allLabels = layout.fixed.concat(layout.auto.flatMap(pair => [pair.merged]));
  const priorityCodes = new Set([map.units[0].code, map.units[500].code, map.units[5000].code]);

  // 1. Zoomed out full-hall view (pixelsPerUnit = 0.12 => tiny sub-pixel text)
  const fullViewBounds: LabelViewportBounds = { minX: 0, minY: 0, maxX: 4000, maxY: 3000 };
  const zoomedOut = selectVisibleBoothLabels(allLabels, {
    viewportBounds: fullViewBounds,
    pixelsPerUnit: 0.12,
    priorityCodes,
    largeMapThreshold: 200,
  });
  assert.ok(zoomedOut.length <= 20, `Zoomed-out 5,330-booth map should only render priority labels, got ${zoomedOut.length}`);
  assert.ok(zoomedOut.some(label => priorityCodes.has(label.code)));

  // 2. Zoomed in on top-left corner (800x600 canvas region at pixelsPerUnit = 1.5)
  const topLeftBounds: LabelViewportBounds = { minX: 0, minY: 0, maxX: 600, maxY: 450 };
  const topLeft = selectVisibleBoothLabels(allLabels, {
    viewportBounds: topLeftBounds,
    pixelsPerUnit: 1.5,
    priorityCodes,
    largeMapThreshold: 200,
  });
  assert.ok(topLeft.length > 10 && topLeft.length < 400, `Zoomed-in top-left viewport should render bounded visible labels, got ${topLeft.length}`);
  assert.ok(topLeft.every(label => label.x >= topLeftBounds.minX && label.x <= topLeftBounds.maxX && label.y >= topLeftBounds.minY && label.y <= topLeftBounds.maxY));

  // 3. Panning to bottom-right dynamically swaps visible labels
  const bottomRightBounds: LabelViewportBounds = { minX: 3200, minY: 2400, maxX: 4000, maxY: 3000 };
  const bottomRight = selectVisibleBoothLabels(allLabels, {
    viewportBounds: bottomRightBounds,
    pixelsPerUnit: 1.5,
    priorityCodes,
    largeMapThreshold: 200,
  });
  assert.ok(bottomRight.length > 10 && bottomRight.length < 400);
  assert.ok(bottomRight.every(label => !topLeft.some(prev => prev.key === label.key)));

  // 4. Buffered viewport hysteresis keeps stable reference on micro-pan
  const initial = computeBufferedLabelViewport(
    undefined,
    { x: -1000, y: -1000, scale: 1.5 },
    { width: 400, height: 700 },
    canvas,
  );
  const nudged = computeBufferedLabelViewport(
    initial,
    { x: -1010, y: -1005, scale: 1.5 },
    { width: 400, height: 700 },
    canvas,
  );
  assert.equal(nudged, initial, 'Micro-pan within safety margin should reuse previous viewport bounds object');
});

test('Entry 2: lightweight template summaries omit cells while preserving counts, lazy-load single file, and skip createImageBitmap on cloud raster', async () => {
  const { file } = buildLargeMapFixture(2665);
  const draftId = '00000000-0000-4000-8000-000000000111';
  const hallId = '00000000-0000-4000-8000-000000000112';
  const venueId = '00000000-0000-4000-8000-000000000113';
  const pngBytes = makeMinimalPng(4000, 3000);
  const hashBuffer = await crypto.subtle.digest('SHA-256', pngBytes);
  const imageHash = Array.from(new Uint8Array(hashBuffer), b => b.toString(16).padStart(2, '0')).join('');
  const imagePath = `${scope.teamId}/${scope.teamId}/template/${imageHash}`;
  const location = { venueId, venueName: '東京ビッグサイト', hallId, hallName: '東456' };
  const now = '2026-12-11T01:00:00.000Z';

  const summaryRow = {
    id: draftId,
    team_id: scope.teamId,
    event_id: null,
    revision: 3,
    file: {
      format: file.format,
      name: file.name,
      numbering: file.numbering,
      background: file.background,
      cells: [],
    },
    cell_count: 2665,
    booth_count: 5330,
    location,
    image_hash: imageHash,
    image_path: imagePath,
    created_by: userId,
    created_at: now,
    saved_by: userId,
    saved_at: now,
    source_template_id: null,
    source_template_revision: null,
    source_applied_at: null,
    venue_id: venueId,
    hall_id: hallId,
  };

  const client = clientWith(async input => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/list_map_draft_summaries') {
      return Response.json([summaryRow], { headers: { 'content-range': '0-0/1' } });
    }
    if (url.pathname === '/rest/v1/rpc/get_map_draft_file') {
      return Response.json({ ...summaryRow, file });
    }
    if (url.pathname === `/storage/v1/object/stallrun-map-drafts/${imagePath}`) {
      return new Response(pngBytes, { headers: { 'Content-Type': 'image/png' } });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  });

  const cloudScope = { userId, teamId: scope.teamId, eventId: null, localScope: 'test:template' };
  const summaries = await loadCloudMapDraftSummaries(client, cloudScope, new AbortController().signal);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].fileSummaryOnly, true);
  assert.equal(summaries[0].file.cells.length, 0);
  assert.equal(draftCellCount(summaries[0]), 2665);
  assert.equal(draftBoothCount(summaries[0]), 5330);

  const full = await loadCloudMapDraftFile(client, cloudScope, draftId, 3, new AbortController().signal);
  assert.equal(full.fileSummaryOnly, undefined);
  assert.equal(full.file.cells.length, 2665);
  assert.equal(draftBoothCount(full), 5330);

  // Verify loadCloudMapDraftImage does NOT call createImageBitmap after header + SHA-256 verification.
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  let bitmapCalled = false;
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    writable: true,
    value: async () => {
      bitmapCalled = true;
      throw new Error('createImageBitmap must not be called for verified cloud map rasters');
    },
  });
  try {
    const img = await loadCloudMapDraftImage(client, cloudScope, summaries[0], new AbortController().signal);
    assert.ok(img);
    assert.equal(img.width, 4000);
    assert.equal(img.height, 3000);
    assert.equal(bitmapCalled, false, 'Cloud raster inspection must not allocate full RGBA ImageBitmap');
  } finally {
    Object.defineProperty(globalThis, 'createImageBitmap', {
      configurable: true,
      writable: true,
      value: originalCreateImageBitmap,
    });
  }
});

test('Entry 1: on-demand cross-hall @@ search calls search_field_chat_booths instead of 6-round full catalog scan', async () => {
  const called: string[] = [];
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    called.push(url.pathname);
    assert.equal(url.pathname, '/rest/v1/rpc/search_field_chat_booths');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      p_team_id: scope.teamId,
      p_event_id: scope.eventId,
      p_query: 'BA-01',
      p_limit: 40,
    });
    return Response.json({
      booths: [{
        code: 'BA-01a',
        mapId: scope.mapId,
        boothId: '00000000-0000-4000-8000-000000000555',
        eventDay: '2026-12-12',
        hallName: '東456',
      }],
    });
  });

  const hits = await searchFieldChatBooths(client, { teamId: scope.teamId, eventId: scope.eventId, userId }, 'BA-01', new AbortController().signal);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].code, 'BA-01a');
  assert.deepEqual(called, ['/rest/v1/rpc/search_field_chat_booths']);
});

test('Review regressions: split-cell second half keeps priority label, unbounded editor keeps all labels, EXIF JPEG swaps dimensions, and bad download never poisons cache', async () => {
  const { map } = buildLargeMapFixture(2665);
  const canvas = { width: 4000, height: 3000 };
  const layout = layoutMapBoothLabels(map.units, map.numbering, canvas, defaultMapLabelStyle);
  const allMerged = layout.fixed.concat(layout.auto.flatMap(pair => [pair.merged]));

  // 1. Task on second half (e.g. AA-01b) keeps its merged label visible at low zoom.
  const secondHalfCode = map.units[1].code;
  assert.ok(secondHalfCode.endsWith('b'));
  const zoomedOut = selectVisibleBoothLabels(allMerged, {
    viewportBounds: { minX: 0, minY: 0, maxX: 4000, maxY: 3000 },
    pixelsPerUnit: 0.12,
    priorityCodes: new Set([secondHalfCode]),
    largeMapThreshold: 200,
  });
  assert.ok(zoomedOut.some(label => label.codes?.includes(secondHalfCode)), 'Merged label must stay visible when only second half is active');

  // 2. Unbounded editor view (no viewportBounds) never drops labels past 500.
  const unbounded = selectVisibleBoothLabels(allMerged, {
    viewportBounds: undefined,
    pixelsPerUnit: 2.0,
    largeMapThreshold: 200,
  });
  assert.equal(unbounded.length, allMerged.length, 'Unbounded editor view must retain all labels');

  // 3. EXIF Orientation 6 (90 deg CW) JPEG returns swapped display dimensions (300x500 for raw 500x300).
  const jpegWithExif6 = new Uint8Array([
    0xff, 0xd8,
    // APP1 EXIF segment: length = 2 + 6 ("Exif\0\0") + 8 (TIFF header) + 2 (count=1) + 12 (IFD entry) + 4 (next IFD) = 34 (0x0022)
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // little-endian TIFF, IFD0 at 8
    0x01, 0x00, // 1 entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // tag 0x0112, SHORT, count 1, value 6
    0x00, 0x00, 0x00, 0x00,
    // SOF0 segment: length 11, precision 8, height 300 (0x012c), width 500 (0x01f4)
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x2c, 0x01, 0xf4, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  const { inspectCloudRaster } = await import('../src/lib/map-template-package.ts');
  const rotated = await inspectCloudRaster(new Blob([jpegWithExif6], { type: 'image/jpeg' }), 'rotated.jpg');
  assert.equal(rotated.width, 300);
  assert.equal(rotated.height, 500);

  // 4. Corrupt first download fails SHA-256 and does not poison subsequent retry.
  const goodPng = makeMinimalPng(800, 600);
  const goodDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', goodPng)), b => b.toString(16).padStart(2, '0')).join('');
  const badPng = makeMinimalPng(800, 601);
  const path = `${scope.teamId}/${scope.teamId}/template/${goodDigest}`;
  let attempt = 0;
  const retryClient = clientWith(async input => {
    const url = new URL(String(input));
    if (url.pathname === `/storage/v1/object/stallrun-map-drafts/${path}`) {
      attempt++;
      return new Response(attempt === 1 ? badPng : goodPng, { headers: { 'Content-Type': 'image/png' } });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  const cloudScope = { userId, teamId: scope.teamId, eventId: null, localScope: 'test:retry' };
  const draftStub = {
    file: { format: MAP_TEMPLATE_FILE_FORMAT, name: 'Retry Test', numbering: { format: 'hyphenated' as const, numberWidth: 2 }, background: { name: 'a.png', width: 800, height: 600, opacity: 1 }, cells: [] } as MapTemplateFile,
    imageHash: goodDigest,
    imagePath: path,
  };
  await assert.rejects(loadCloudMapDraftImage(retryClient, cloudScope, draftStub, new AbortController().signal), /校验失败/);
  const recovered = await loadCloudMapDraftImage(retryClient, cloudScope, draftStub, new AbortController().signal);
  assert.ok(recovered);
  assert.equal(recovered.width, 800);
  assert.equal(recovered.height, 600);
  assert.equal(attempt, 2);
});

test('Entry 1: unresolved cross-hall @@[code](mapId) references in chat messages are extracted for on-demand hydration', async () => {
  const { createFieldChatBoothIndex, extractUnresolvedFieldChatBoothRefs, splitFieldChatBoothText } = await import('../src/lib/field-chat-booths.ts');
  const mapA = '00000000-0000-4000-8000-0000000000a1';
  const mapB = '00000000-0000-4000-8000-0000000000b2';
  const localIndex = createFieldChatBoothIndex([
    { code: 'A-01a', mapId: mapA, boothId: '00000000-0000-4000-8000-000000000101', eventDay: '2026-12-12', hallName: '東1', status: 'empty' },
  ]);
  const messageBody = `先去 @@[A-01a](${mapA}) 再去 @@[A-01a](${mapB}) 和 @@B-12a，不要触发普通数字 2026`;
  const unresolved = extractUnresolvedFieldChatBoothRefs(messageBody, localIndex, { eventDay: '2026-12-12' });
  assert.deepEqual(unresolved, [
    { code: 'A-01a', mapId: mapB },
    { code: 'B-12a' },
  ]);

  // After on-demand hydration merges mapB booths into the index, both links resolve and no unresolved refs remain.
  const hydratedIndex = createFieldChatBoothIndex([
    { code: 'A-01a', mapId: mapA, boothId: '00000000-0000-4000-8000-000000000101', eventDay: '2026-12-12', hallName: '東1', status: 'empty' },
    { code: 'A-01a', mapId: mapB, boothId: '00000000-0000-4000-8000-000000000201', eventDay: '2026-12-12', hallName: '西1', status: 'empty' },
    { code: 'B-12a', mapId: mapB, boothId: '00000000-0000-4000-8000-000000000202', eventDay: '2026-12-12', hallName: '西1', status: 'empty' },
  ]);
  assert.deepEqual(extractUnresolvedFieldChatBoothRefs(messageBody, hydratedIndex, { eventDay: '2026-12-12' }), []);
  const tokens = splitFieldChatBoothText(messageBody, hydratedIndex, { eventDay: '2026-12-12' });
  const boothTokens = tokens.filter(token => token.kind === 'booth');
  assert.equal(boothTokens.length, 3);
  assert.equal(boothTokens[0].booth.mapId, mapA);
  assert.equal(boothTokens[1].booth.mapId, mapB);
  assert.equal(boothTokens[2].booth.code, 'B-12a');
});
