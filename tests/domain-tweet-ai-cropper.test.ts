import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CROP_PADDING_RATIO,
  MIN_CROP_BOX_SPAN,
  appendPurchaseLimitToNote,
  applyCropBoxDrag,
  computePixelCropRect,
  cropBoxFromPointerRect,
  cropImageFileByBox,
  detectTweetUrlInText,
  fileToManualTweetImageInput,
  resolveCatalogUploadCheckboxState,
  type CropDragHandle,
} from '../src/lib/tweet-ai-cropper.ts';
import type { TweetAiCropBox } from '../src/lib/tweet-ai-autofill.ts';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

test('constants match locked contract', () => {
  assert.equal(DEFAULT_CROP_PADDING_RATIO, 0.04);
  assert.equal(MIN_CROP_BOX_SPAN, 10);
});

test('computePixelCropRect expands default padding accurately and clamps to image bounds', () => {
  const box: TweetAiCropBox = { imageIndex: 0, ymin: 100, xmin: 200, ymax: 500, xmax: 600 };

  const padded = computePixelCropRect(box, 1000, 1000);
  // span=400, 4% padding = 16 -> [184, 616] and [84, 516]
  assert.deepEqual(padded, { sx: 184, sy: 84, sw: 432, sh: 432 });

  const exact = computePixelCropRect(box, 1000, 1000, 0);
  assert.deepEqual(exact, { sx: 200, sy: 100, sw: 400, sh: 400 });

  const edgeBox: TweetAiCropBox = { imageIndex: 1, ymin: 0, xmin: 0, ymax: 1000, xmax: 1000 };
  const clamped = computePixelCropRect(edgeBox, 1920, 1080, 0.2);
  assert.deepEqual(clamped, { sx: 0, sy: 0, sw: 1920, sh: 1080 });

  const tinyCorner: TweetAiCropBox = { imageIndex: 0, ymin: 990, xmin: 990, ymax: 1000, xmax: 1000 };
  const tinyRect = computePixelCropRect(tinyCorner, 4, 4, 0);
  assert.equal(tinyRect.sx >= 0 && tinyRect.sx < 4, true);
  assert.equal(tinyRect.sy >= 0 && tinyRect.sy < 4, true);
  assert.equal(tinyRect.sw >= 1 && tinyRect.sx + tinyRect.sw <= 4, true);
  assert.equal(tinyRect.sh >= 1 && tinyRect.sy + tinyRect.sh <= 4, true);

  assert.throws(() => computePixelCropRect(box, 0, 1000), RangeError);
  assert.throws(() => computePixelCropRect(box, 1000, -1), RangeError);
  assert.throws(() => computePixelCropRect({ imageIndex: 0, ymin: 200, xmin: 200, ymax: 205, xmax: 205 }, 1000, 1000), RangeError);
});

test('applyCropBoxDrag moves box while preserving dimensions and clamping to [0, 1000]', () => {
  const start: TweetAiCropBox = { imageIndex: 2, xmin: 200, ymin: 150, xmax: 500, ymax: 450 };

  const moved = applyCropBoxDrag(start, 'move', 120, -50);
  assert.deepEqual(moved, { imageIndex: 2, xmin: 320, ymin: 100, xmax: 620, ymax: 400 });

  const clampedTopLeft = applyCropBoxDrag(start, 'move', -999, -999);
  assert.deepEqual(clampedTopLeft, { imageIndex: 2, xmin: 0, ymin: 0, xmax: 300, ymax: 300 });

  const clampedBottomRight = applyCropBoxDrag(start, 'move', 999, 999);
  assert.deepEqual(clampedBottomRight, { imageIndex: 2, xmin: 700, ymin: 700, xmax: 1000, ymax: 1000 });
});

test('applyCropBoxDrag handles all 8 resize handles with MIN_CROP_BOX_SPAN enforcement', () => {
  const start: TweetAiCropBox = { imageIndex: 0, xmin: 200, ymin: 200, xmax: 600, ymax: 600 };

  const handles: Array<{ handle: CropDragHandle; dx: number; dy: number; expected: TweetAiCropBox }> = [
    { handle: 'w', dx: 500, dy: 80, expected: { imageIndex: 0, xmin: 590, ymin: 200, xmax: 600, ymax: 600 } },
    { handle: 'e', dx: -500, dy: 80, expected: { imageIndex: 0, xmin: 200, ymin: 200, xmax: 210, ymax: 600 } },
    { handle: 'n', dx: 80, dy: 500, expected: { imageIndex: 0, xmin: 200, ymin: 590, xmax: 600, ymax: 600 } },
    { handle: 's', dx: 80, dy: -500, expected: { imageIndex: 0, xmin: 200, ymin: 200, xmax: 600, ymax: 210 } },
    { handle: 'nw', dx: -300, dy: -300, expected: { imageIndex: 0, xmin: 0, ymin: 0, xmax: 600, ymax: 600 } },
    { handle: 'ne', dx: 500, dy: 450, expected: { imageIndex: 0, xmin: 200, ymin: 590, xmax: 1000, ymax: 600 } },
    { handle: 'sw', dx: 450, dy: 500, expected: { imageIndex: 0, xmin: 590, ymin: 200, xmax: 600, ymax: 1000 } },
    { handle: 'se', dx: 500, dy: 500, expected: { imageIndex: 0, xmin: 200, ymin: 200, xmax: 1000, ymax: 1000 } },
  ];

  for (const { handle, dx, dy, expected } of handles) {
    assert.deepEqual(applyCropBoxDrag(start, handle, dx, dy), expected, `handle ${handle}`);
  }

  // Non-finite deltas are safely ignored
  assert.deepEqual(applyCropBoxDrag(start, 'se', Number.NaN, Number.POSITIVE_INFINITY), start);
});

test('cropBoxFromPointerRect normalizes reverse drags, clamps bounds, and rejects micro boxes', () => {
  assert.deepEqual(
    cropBoxFromPointerRect(1, 700, 800, 250, 300),
    { imageIndex: 1, xmin: 250, ymin: 300, xmax: 700, ymax: 800 },
  );

  assert.deepEqual(
    cropBoxFromPointerRect(0, -50, 1050, 120, 800),
    { imageIndex: 0, xmin: 0, ymin: 800, xmax: 120, ymax: 1000 },
  );

  // Smaller than MIN_CROP_BOX_SPAN returns null
  assert.equal(cropBoxFromPointerRect(0, 100, 100, 109, 200), null);
  assert.equal(cropBoxFromPointerRect(0, 100, 100, 200, 105), null);
  assert.equal(cropBoxFromPointerRect(-1, 100, 100, 300, 300), null);
  assert.equal(cropBoxFromPointerRect(0, Number.NaN, 100, 300, 300), null);
});

test('cropImageFileByBox crops via canvas, falls back to PNG, and cleans up URL + canvas', async () => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const drawCalls: number[][] = [];
  let webpSupported = true;
  const createdCanvases: Array<{ width: number; height: number }> = [];

  try {
    URL.createObjectURL = (() => {
      const next = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(next);
      return next;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => {
      revokedUrls.push(url);
    }) as typeof URL.revokeObjectURL;

    class MockImage {
      naturalWidth = 2000;
      naturalHeight = 1000;
      decoding = 'async';
      src = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      async decode() {
        return;
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    globalThis.document = {
      createElement(tag: string) {
        assert.equal(tag, 'canvas');
        const canvas = {
          width: 0,
          height: 0,
          getContext() {
            return {
              imageSmoothingEnabled: false,
              imageSmoothingQuality: 'low',
              drawImage(_img: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) {
                drawCalls.push([sx, sy, sw, sh, dx, dy, dw, dh]);
              },
            };
          },
          toBlob(cb: (blob: Blob | null) => void, mimeType?: string) {
            if (mimeType === 'image/webp' && webpSupported) {
              cb(new Blob([WEBP_BYTES], { type: 'image/webp' }));
              return;
            }
            if (mimeType === 'image/png') {
              cb(new Blob([PNG_BYTES], { type: 'image/png' }));
              return;
            }
            cb(null);
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    } as unknown as Document;

    const source = new File([PNG_BYTES], 'catalog.png', { type: 'image/png' });
    const box: TweetAiCropBox = { imageIndex: 0, xmin: 100, ymin: 200, xmax: 600, ymax: 700 };

    const webpOut = await cropImageFileByBox(source, box, {
      paddingRatio: 0,
      outputName: '新刊セット/限定',
      maxEdge: 500,
    });
    assert.equal(webpOut.type, 'image/webp');
    assert.equal(webpOut.name, '新刊セット-限定.webp');
    // sx=200, sy=200, sw=1000, sh=500 scaled by maxEdge=500 -> dw=500, dh=250
    assert.deepEqual(drawCalls[0], [200, 200, 1000, 500, 0, 0, 500, 250]);
    assert.equal(createdCanvases.length, 1);
    assert.deepEqual(
      { width: createdCanvases[0].width, height: createdCanvases[0].height },
      { width: 0, height: 0 },
    );
    assert.deepEqual(revokedUrls, ['blob:mock-1']);

    // Fallback to PNG when WebP encoding is unavailable
    webpSupported = false;
    const pngOut = await cropImageFileByBox(source, box, { paddingRatio: 0 });
    assert.equal(pngOut.type, 'image/png');
    assert.equal(pngOut.name, 'catalog.png');
    assert.deepEqual(revokedUrls, ['blob:mock-1', 'blob:mock-2']);

    // Aborted signal rejects immediately without allocating URL
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(() => cropImageFileByBox(source, box, { signal: aborted.signal }));
    assert.equal(createdUrls.length, 2);
  } finally {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('fileToManualTweetImageInput validates magic bytes, encodes base64, and rejects invalid inputs', async () => {
  const pngFile = new File([PNG_BYTES], 'oshinagaki.png', { type: 'image/png' });
  const pngInput = await fileToManualTweetImageInput(pngFile);
  assert.equal(pngInput.mimeType, 'image/png');
  assert.equal(pngInput.name, 'oshinagaki.png');
  assert.deepEqual(new Uint8Array(Buffer.from(pngInput.dataBase64, 'base64')), PNG_BYTES);

  // Correctly sniffs actual JPEG bytes even when browser reports empty MIME
  const jpegFile = new File([JPEG_BYTES], 'scan.jpg', { type: '' });
  const jpegInput = await fileToManualTweetImageInput(jpegFile);
  assert.equal(jpegInput.mimeType, 'image/jpeg');
  assert.deepEqual(new Uint8Array(Buffer.from(jpegInput.dataBase64, 'base64')), JPEG_BYTES);

  const webpFile = new File([WEBP_BYTES], 'menu.webp', { type: 'image/webp' });
  const webpInput = await fileToManualTweetImageInput(webpFile);
  assert.equal(webpInput.mimeType, 'image/webp');

  // Rejects empty and spoofed files
  const emptyFile = new File([], 'empty.png', { type: 'image/png' });
  await assert.rejects(() => fileToManualTweetImageInput(emptyFile));

  const spoofedFile = new File([new TextEncoder().encode('not-an-image')], 'fake.png', { type: 'image/png' });
  await assert.rejects(() => fileToManualTweetImageInput(spoofedFile));

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => fileToManualTweetImageInput(pngFile, aborted.signal));
});

test('manual AI uploads resize to 1600, re-encode small PNGs and fall back to JPEG without WebP', async () => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  const revokedUrls: string[] = [];
  const encodedSizes: Array<{ width: number; height: number }> = [];
  const encodings: Array<[string, number]> = [];
  let webpAvailable = false;
  let width = 4096;
  const createdCanvases: Array<{ width: number; height: number }> = [];

  try {
    URL.createObjectURL = (() => 'blob:manual-large-1') as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => {
      revokedUrls.push(url);
    }) as typeof URL.revokeObjectURL;

    class MockLargeImage {
      naturalWidth = width;
      naturalHeight = width / 2;
      decoding = 'async';
      src = '';
      async decode() {
        return;
      }
    }
    globalThis.Image = MockLargeImage as unknown as typeof Image;

    globalThis.document = {
      createElement() {
        const canvas = {
          width: 0,
          height: 0,
          getContext() {
            return {
              fillStyle: '',
              imageSmoothingEnabled: false,
              imageSmoothingQuality: 'low',
              fillRect() {},
              drawImage(_img: unknown, _x: number, _y: number, w: number, h: number) {
                encodedSizes.push({ width: w, height: h });
              },
            };
          },
          toBlob(cb: (blob: Blob | null) => void, mimeType: string, quality: number) {
            encodings.push([mimeType, quality]);
            if (webpAvailable && mimeType === 'image/webp') {
              cb(new Blob([WEBP_BYTES], { type: mimeType }));
              return;
            }
            if (mimeType === 'image/jpeg') {
              cb(new Blob([JPEG_BYTES], { type: 'image/jpeg' }));
              return;
            }
            cb(null);
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    } as unknown as Document;

    const largePng = new File([PNG_BYTES], 'huge-catalog.png', { type: 'image/png' });
    const out = await fileToManualTweetImageInput(largePng);
    assert.equal(out.mimeType, 'image/jpeg');
    assert.equal(out.name, 'huge-catalog.png');
    assert.deepEqual(new Uint8Array(Buffer.from(out.dataBase64, 'base64')), JPEG_BYTES);
    assert.deepEqual(encodedSizes[0], { width: 1600, height: 800 });
    assert.deepEqual(encodings, [['image/webp', 0.84], ['image/jpeg', 0.84]]);
    assert.equal(createdCanvases.length, 1);
    assert.deepEqual(
      { width: createdCanvases[0].width, height: createdCanvases[0].height },
      { width: 0, height: 0 },
    );
    assert.deepEqual(revokedUrls, ['blob:manual-large-1']);
    width = 1200;
    webpAvailable = true;
    const small = await fileToManualTweetImageInput(new File([PNG_BYTES], 'small.png'));
    assert.equal(small.mimeType, 'image/webp');
    assert.deepEqual(encodedSizes[1], { width: 1200, height: 600 });
    assert.deepEqual(encodings[2], ['image/webp', 0.84]);
    assert.ok(Buffer.from(small.dataBase64, 'base64').length <= 400 * 1024);
  } finally {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('appendPurchaseLimitToNote merges limit and booth notice cleanly without duplicating', () => {
  assert.equal(
    appendPurchaseLimitToNote('', '1会計2点まで'),
    '限购：1会計2点まで',
  );

  // Already has 限购 prefix -> do not double prefix
  assert.equal(
    appendPurchaseLimitToNote('', '限购2个'),
    '限购2个',
  );

  // Merges existing note + limit + boothNotice
  const merged = appendPurchaseLimitToNote('优先买新刊', '1会計2点まで', '先着特典あり');
  assert.equal(merged, '优先买新刊；限购：1会計2点まで；先着特典あり');

  // Idempotent on repeated calls
  assert.equal(
    appendPurchaseLimitToNote(merged, '1会計2点まで', '先着特典あり'),
    merged,
  );

  // Identical boothNotice and purchaseLimitText does not duplicate
  assert.equal(
    appendPurchaseLimitToNote('', '1会計2点まで', '1会計2点まで'),
    '限购：1会計2点まで',
  );

  // Preserves multiline separator when existing note has line breaks
  assert.equal(
    appendPurchaseLimitToNote('第一行备注\n第二行备注', '每人限购1份'),
    '第一行备注\n第二行备注\n限购：每人限购1份',
  );

  // Null/empty limit and notice leave existing note intact
  assert.equal(appendPurchaseLimitToNote('已有备注', null, undefined), '已有备注');
});

test('detectTweetUrlInText identifies valid x.com and twitter.com status URLs from raw or mixed paste', () => {
  assert.deepEqual(
    detectTweetUrlInText('https://twitter.com/circle_demo/status/1876543210987654321?s=20'),
    {
      statusId: '1876543210987654321',
      canonicalUrl: 'https://x.com/circle_demo/status/1876543210987654321',
      username: 'circle_demo',
    },
  );

  assert.deepEqual(
    detectTweetUrlInText('C109 お品書き（https://mobile.x.com/i/web/status/1876543210987654321）よろしく！'),
    {
      statusId: '1876543210987654321',
      canonicalUrl: 'https://x.com/i/web/status/1876543210987654321',
      username: null,
    },
  );

  // Handles mixed text where a non-tweet link appears before the tweet link
  assert.deepEqual(
    detectTweetUrlInText('通販 https://booth.pm/items/12345 品书 https://x.com/artist_01/status/9988776655'),
    {
      statusId: '9988776655',
      canonicalUrl: 'https://x.com/artist_01/status/9988776655',
      username: 'artist_01',
    },
  );

  // Non-tweet URLs, profile URLs, and invalid strings return null
  assert.equal(detectTweetUrlInText('https://x.com/circle_demo'), null);
  assert.equal(detectTweetUrlInText('https://booth.pm/items/12345'), null);
  assert.equal(detectTweetUrlInText('https://x.com/home/status/12345'), null);
  assert.equal(detectTweetUrlInText(''), null);
  assert.equal(detectTweetUrlInText(null), null);
});

test('resolveCatalogUploadCheckboxState enforces targetHasCatalogImages, permission, and user preference', () => {
  // Existing catalog images ALWAYS force unchecked + disabled + exact reason
  assert.deepEqual(
    resolveCatalogUploadCheckboxState({
      sourceImageCount: 2,
      allowCatalogImageUpload: true,
      targetHasCatalogImages: true,
      userPreference: true,
    }),
    {
      checked: false,
      disabled: true,
      reason: '此摊位已有品书图，不重复追加',
    },
  );

  // Policy or role disallowing catalog image upload forces unchecked + disabled
  const disallowed = resolveCatalogUploadCheckboxState({
    sourceImageCount: 2,
    allowCatalogImageUpload: false,
    targetHasCatalogImages: false,
    userPreference: true,
  });
  assert.equal(disallowed.checked, false);
  assert.equal(disallowed.disabled, true);
  assert.equal(typeof disallowed.reason, 'string');

  // No source images forces unchecked + disabled
  const empty = resolveCatalogUploadCheckboxState({
    sourceImageCount: 0,
    allowCatalogImageUpload: true,
    targetHasCatalogImages: false,
    userPreference: null,
  });
  assert.equal(empty.checked, false);
  assert.equal(empty.disabled, true);

  // Allowed + empty target + images present: defaults to checked when userPreference is null
  assert.deepEqual(
    resolveCatalogUploadCheckboxState({
      sourceImageCount: 3,
      allowCatalogImageUpload: true,
      targetHasCatalogImages: false,
      userPreference: null,
    }),
    {
      checked: true,
      disabled: false,
      reason: null,
    },
  );

  // Respects explicit user unchecked preference
  assert.deepEqual(
    resolveCatalogUploadCheckboxState({
      sourceImageCount: 3,
      allowCatalogImageUpload: true,
      targetHasCatalogImages: false,
      userPreference: false,
    }),
    {
      checked: false,
      disabled: false,
      reason: null,
    },
  );
});
