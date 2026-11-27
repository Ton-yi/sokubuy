import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import type { CloudMapScope, HallMapBackground } from '../src/lib/cloud-map-drafts.ts';
import {
  buildHallMapBackgroundDraft,
  downloadHallMapBackground,
  resolveHallMapBackgroundFilename,
  triggerBlobDownload,
  type BlobDownloadAnchor,
  type BlobDownloadRuntime,
} from '../src/lib/hall-map-background-download.ts';

const creatorId = '10000000-0000-4000-8000-000000000001';
const viewerId = '10000000-0000-4000-8000-000000000002';
const teamId = '10000000-0000-4000-8000-000000000003';
const otherTeamId = '10000000-0000-4000-8000-000000000004';
const eventId = '10000000-0000-4000-8000-000000000005';

// Minimal valid 1x1 PNG (67 bytes) for real loadCloudMapDraftImage SHA-256 + raster header verification.
const TINY_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));
const TINY_PNG_HASH = createHash('sha256').update(TINY_PNG).digest('hex');

function makeRow(overrides: Partial<HallMapBackground> = {}): HallMapBackground {
  const imageHash = overrides.imageHash ?? TINY_PNG_HASH;
  return {
    background: { name: '东123展厅底图', width: 1, height: 1, opacity: 0.7 },
    imageHash,
    imagePath: `${creatorId}/${teamId}/template/${imageHash}`,
    ...overrides,
  };
}

function fakeDownloadRuntime(options: { throwOnClick?: boolean } = {}) {
  const events: string[] = [];
  const createdUrls: { url: string; blob: Blob }[] = [];
  const revokedUrls: string[] = [];
  const scheduled: { delayMs: number; callback: () => void }[] = [];
  const anchors: BlobDownloadAnchor[] = [];

  const runtime: BlobDownloadRuntime = {
    createObjectURL(blob) {
      const url = `blob:test/${createdUrls.length + 1}`;
      createdUrls.push({ url, blob });
      events.push(`create:${url}`);
      return url;
    },
    revokeObjectURL(url) {
      revokedUrls.push(url);
      events.push(`revoke:${url}`);
    },
    createAnchor() {
      const anchor: BlobDownloadAnchor = {
        href: '',
        download: '',
        click() {
          events.push(`click:${anchor.download}`);
          if (options.throwOnClick) throw new Error('click blocked');
        },
        remove() {
          events.push('remove');
        },
      };
      anchors.push(anchor);
      return anchor;
    },
    appendAnchor() {
      events.push('append');
    },
    schedule(callback, delayMs) {
      scheduled.push({ delayMs, callback });
      events.push(`schedule:${delayMs}`);
      return scheduled.length;
    },
  };

  return { runtime, events, createdUrls, revokedUrls, scheduled, anchors };
}

function fakeStorageClient(options: {
  sessionUserId?: string;
  onSessionCall?: (call: number) => string;
  downloadResult?: () => Promise<{ data: Blob | null; error: { message: string } | null }>;
} = {}) {
  let sessionCalls = 0;
  const downloads: { bucket: string; path: string; headers: Record<string, string>; signal?: AbortSignal }[] = [];
  const client = {
    auth: {
      async getSession() {
        const userId = options.onSessionCall ? options.onSessionCall(++sessionCalls) : (options.sessionUserId ?? viewerId);
        return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: `token-${userId}` } }, error: null };
      },
    },
    storage: {
      from(bucket: string) {
        const headers: Record<string, string> = {};
        const storage = {
          setHeader(name: string, value: string) {
            headers[name.toLowerCase()] = value;
            return storage;
          },
          async download(path: string, _transform: unknown, fetchOptions?: { signal?: AbortSignal }) {
            fetchOptions?.signal?.throwIfAborted();
            downloads.push({ bucket, path, headers: { ...headers }, signal: fetchOptions?.signal });
            if (options.downloadResult) return options.downloadResult();
            return { data: new Blob([TINY_PNG], { type: 'image/png' }), error: null };
          },
        };
        return storage;
      },
    },
  } as unknown as SupabaseClient;
  return { client, downloads };
}

async function withStubbedImageBitmap<T>(dimensions: { width: number; height: number }, run: () => Promise<T>): Promise<T> {
  const original = globalThis.createImageBitmap;
  (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = async () => ({
    width: dimensions.width,
    height: dimensions.height,
    close() {},
  });
  try {
    return await run();
  } finally {
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = original;
  }
}

test('resolveHallMapBackgroundFilename completes missing extensions from MIME type and falls back to .png', () => {
  assert.equal(resolveHallMapBackgroundFilename('东123展厅底图', 'image/png'), '东123展厅底图.png');
  assert.equal(resolveHallMapBackgroundFilename('东123展厅底图', 'image/jpeg'), '东123展厅底图.jpg');
  assert.equal(resolveHallMapBackgroundFilename('东123展厅底图', 'image/webp'), '东123展厅底图.webp');
  assert.equal(resolveHallMapBackgroundFilename('Hall A', 'IMAGE/JPEG; charset=binary'), 'Hall A.jpg');
  assert.equal(resolveHallMapBackgroundFilename('Hall A', ''), 'Hall A.png');
  assert.equal(resolveHallMapBackgroundFilename('Hall A', 'application/octet-stream'), 'Hall A.png');
  assert.equal(resolveHallMapBackgroundFilename('Hall A', undefined), 'Hall A.png');
  assert.equal(resolveHallMapBackgroundFilename('hall.v2', 'image/webp'), 'hall.v2.webp');
});

test('resolveHallMapBackgroundFilename preserves matching image extensions and handles MIME mismatches safely', () => {
  assert.equal(resolveHallMapBackgroundFilename('east-hall.png', 'image/png'), 'east-hall.png');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.PNG', 'image/png'), 'east-hall.PNG');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.jpg', 'image/jpeg'), 'east-hall.jpg');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.jpeg', 'image/jpeg'), 'east-hall.jpeg');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.JPEG', 'image/jpeg'), 'east-hall.JPEG');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.webp', 'image/webp'), 'east-hall.webp');
  assert.equal(resolveHallMapBackgroundFilename('east-hall.webp', ''), 'east-hall.webp');
  // If stored bytes are JPEG while original name ended in .png, append .jpg so image viewers open it cleanly.
  assert.equal(resolveHallMapBackgroundFilename('misnamed.png', 'image/jpeg'), 'misnamed.png.jpg');
});

test('resolveHallMapBackgroundFilename sanitizes unsafe/control characters, handles empty & reserved names, and clamps safely', () => {
  assert.equal(resolveHallMapBackgroundFilename('2026/11/27:东馆*A?"1<2>3|4.png', 'image/png'), '2026-11-27-东馆-A-1-2-3-4.png');
  assert.equal(resolveHallMapBackgroundFilename('  \u0000东馆\u001f底图\u007f.png  ', 'image/png'), '东馆底图.png');
  assert.equal(resolveHallMapBackgroundFilename('hall.png?', 'image/png'), 'hall.png');
  assert.equal(resolveHallMapBackgroundFilename('   ', 'image/png'), 'map-background.png');
  assert.equal(resolveHallMapBackgroundFilename('///:::*?"<>|', 'image/webp'), 'map-background.webp');
  assert.equal(resolveHallMapBackgroundFilename('\u0000\u0007\u001f', 'image/jpeg'), 'map-background.jpg');
  assert.equal(resolveHallMapBackgroundFilename('...', 'image/png'), 'map-background.png');
  assert.equal(resolveHallMapBackgroundFilename('.png', 'image/png'), 'map-background.png');
  assert.equal(resolveHallMapBackgroundFilename('CON.png', 'image/png'), 'map-background-CON.png');
  assert.equal(resolveHallMapBackgroundFilename('nul', 'image/jpeg'), 'map-background-nul.jpg');

  const longAscii = resolveHallMapBackgroundFilename(`${'a'.repeat(180)}.webp`, 'image/webp');
  assert.equal([...longAscii].length, 120);
  assert.ok(longAscii.endsWith('.webp'));

  // Code-point clamping must never split UTF-16 surrogate pairs.
  const longEmoji = resolveHallMapBackgroundFilename(`${'🗺️'.replace('\ufe0f', '').repeat(150)}.png`, 'image/png');
  assert.ok([...longEmoji].length <= 120);
  assert.ok(longEmoji.endsWith('.png'));
  assert.equal(/[\uD800-\uDFFF]/u.test(longEmoji), false);
});

test('buildHallMapBackgroundDraft constructs the exact template payload expected by loadCloudMapDraftImage', () => {
  const row = makeRow();
  assert.deepEqual(buildHallMapBackgroundDraft(row), {
    file: {
      format: MAP_TEMPLATE_FILE_FORMAT,
      name: '底图',
      numbering: { format: 'hyphenated', numberWidth: 2 },
      cells: [],
      background: row.background,
    },
    imageHash: row.imageHash,
    imagePath: row.imagePath,
  });
});

test('triggerBlobDownload clicks a temporary anchor, removes it, and schedules object URL revocation (or revokes immediately on failure)', () => {
  const ok = fakeDownloadRuntime();
  const blob = new Blob(['ok'], { type: 'image/png' });
  triggerBlobDownload(blob, 'east.png', ok.runtime);
  assert.deepEqual(ok.events, ['create:blob:test/1', 'append', 'click:east.png', 'remove', 'schedule:1000']);
  assert.equal(ok.anchors[0].href, 'blob:test/1');
  assert.equal(ok.anchors[0].download, 'east.png');
  assert.equal(ok.revokedUrls.length, 0);
  ok.scheduled[0].callback();
  assert.deepEqual(ok.revokedUrls, ['blob:test/1']);

  const failed = fakeDownloadRuntime({ throwOnClick: true });
  assert.throws(() => triggerBlobDownload(blob, 'east.png', failed.runtime), /click blocked/);
  assert.deepEqual(failed.events, ['create:blob:test/1', 'append', 'click:east.png', 'remove', 'revoke:blob:test/1']);
  assert.equal(failed.scheduled.length, 0);
});

test('any team viewer can download another creator’s verified original image through loadCloudMapDraftImage', async () => {
  const viewerScope: CloudMapScope = { userId: viewerId, teamId, localScope: 'test:viewer' };
  const row = makeRow({ background: { name: 'C106 东1-3馆', width: 1, height: 1, opacity: 0.7 } });
  const { client, downloads } = fakeStorageClient({ sessionUserId: viewerId });
  const downloadUi = fakeDownloadRuntime();

  const result = await withStubbedImageBitmap({ width: 1, height: 1 }, () =>
    downloadHallMapBackground(client, viewerScope, row, { runtime: downloadUi.runtime }));

  assert.equal(result.filename, 'C106 东1-3馆.png');
  assert.equal(result.image.blob.type, 'image/png');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].bucket, 'stallrun-map-drafts');
  assert.equal(downloads[0].path, `${creatorId}/${teamId}/template/${TINY_PNG_HASH}`);
  assert.equal(downloads[0].headers.authorization, `Bearer token-${viewerId}`);
  assert.equal(downloadUi.anchors[0].download, 'C106 东1-3馆.png');
  assert.equal(downloadUi.scheduled[0].delayMs, 1000);
});

test('downloadHallMapBackground enforces scope/storage authorization, integrity checks, and surfaces errors without downloading', async () => {
  const viewerScope: CloudMapScope = { userId: viewerId, teamId, localScope: 'test:viewer' };
  const downloadUi = fakeDownloadRuntime();

  // Cross-team path must be rejected before hitting Storage.
  const crossTeam = fakeStorageClient({ sessionUserId: viewerId });
  await assert.rejects(
    downloadHallMapBackground(crossTeam.client, viewerScope, makeRow({
      imagePath: `${creatorId}/${otherTeamId}/template/${TINY_PNG_HASH}`,
    }), { runtime: downloadUi.runtime }),
    /范围/,
  );
  assert.equal(crossTeam.downloads.length, 0);

  // Storage authorization / network denial surfaces an error without triggering browser download.
  const denied = fakeStorageClient({
    sessionUserId: viewerId,
    downloadResult: async () => ({ data: null, error: { message: 'new row violates row-level security policy' } }),
  });
  await assert.rejects(
    downloadHallMapBackground(denied.client, viewerScope, makeRow(), { runtime: downloadUi.runtime }),
    /云端底图暂时无法读取/,
  );
  assert.equal(denied.downloads.length, 1);

  // Corrupted / tampered storage bytes fail SHA-256 verification before triggering browser download.
  const tampered = fakeStorageClient({
    sessionUserId: viewerId,
    downloadResult: async () => ({ data: new Blob(['not-the-original-bytes'], { type: 'image/png' }), error: null }),
  });
  await assert.rejects(
    downloadHallMapBackground(tampered.client, viewerScope, makeRow(), { runtime: downloadUi.runtime }),
    /校验失败/,
  );

  // Account switch mid-download aborts cleanly without triggering download.
  const switched = fakeStorageClient({
    onSessionCall: call => (call === 1 ? viewerId : creatorId),
  });
  await assert.rejects(
    withStubbedImageBitmap({ width: 1, height: 1 }, () =>
      downloadHallMapBackground(switched.client, viewerScope, makeRow(), { runtime: downloadUi.runtime })),
    /账号/,
  );

  // Activity-scoped callers can still read team template backgrounds when same-team.
  const activityScope: CloudMapScope = { userId: viewerId, teamId, eventId, localScope: 'test:activity' };
  const activityClient = fakeStorageClient({ sessionUserId: viewerId });
  const activityResult = await withStubbedImageBitmap({ width: 1, height: 1 }, () =>
    downloadHallMapBackground(activityClient.client, activityScope, makeRow({
      background: { name: 'hall.png', width: 1, height: 1, opacity: 0.7 },
    }), { runtime: downloadUi.runtime }));
  assert.equal(activityResult.filename, 'hall.png');
  assert.equal(downloadUi.anchors.length, 1);
});

test('downloadHallMapBackground respects pre-aborted and in-flight aborted signals and missing image results', async () => {
  const scope: CloudMapScope = { userId: viewerId, teamId, localScope: 'test:viewer' };
  const row = makeRow();
  const { client } = fakeStorageClient({ sessionUserId: viewerId });
  const downloadUi = fakeDownloadRuntime();

  // Pre-aborted signal never invokes loader or browser download.
  const preAborted = new AbortController();
  preAborted.abort();
  let loaderCalls = 0;
  await assert.rejects(
    downloadHallMapBackground(client, scope, row, {
      signal: preAborted.signal,
      loadImage: async () => {
        loaderCalls++;
        return { blob: new Blob([TINY_PNG], { type: 'image/png' }), width: 1, height: 1, name: 'x.png' };
      },
      runtime: downloadUi.runtime,
    }),
    { name: 'AbortError' },
  );
  assert.equal(loaderCalls, 0);

  // Aborted while loader is resolving must NOT trigger browser download.
  const inFlight = new AbortController();
  await assert.rejects(
    downloadHallMapBackground(client, scope, row, {
      signal: inFlight.signal,
      loadImage: async () => {
        inFlight.abort();
        return { blob: new Blob([TINY_PNG], { type: 'image/png' }), width: 1, height: 1, name: 'x.png' };
      },
      runtime: downloadUi.runtime,
    }),
    { name: 'AbortError' },
  );
  assert.equal(downloadUi.anchors.length, 0);

  // Missing image returned by loader rejects cleanly without triggering browser download.
  await assert.rejects(
    downloadHallMapBackground(client, scope, row, {
      loadImage: async () => undefined,
      runtime: downloadUi.runtime,
    }),
    /无法读取/,
  );
  assert.equal(downloadUi.anchors.length, 0);
});
