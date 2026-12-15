import assert from 'node:assert/strict';
import test from 'node:test';
import { mockImageCodec } from './image-codec-fixture.ts';
import { prepareAccountAvatar, checkAccountAvatar } from '../src/lib/account-profile.ts';
import { createDemandImagePreparer, checkDemandImageInput } from '../src/lib/field-task-location.ts';
import { analyzeTextDensityRgba, computeUploadImageDimensions, IMAGE_COMPRESSION_PROFILES,
  prepareUploadImageDetailed, validateUploadImageInput, type ImageCompressionProfile, prepareUploadImage } from '../src/lib/upload-image.ts';

const maxBytes = 8 * 1024 * 1024;
const large = new Uint8Array(330_000);
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 68, 65, 84);
const animation = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 97, 99, 84, 76);

test('upload preparation keeps motion, unchanged HEIF storage paths, and cancelled operations', async () => {
  const apng = new File([animation, large], 'Animation.png', { type: 'image/png' });
  const heif = new File([large], 'Camera.heif', { type: 'image/heif' });
  assert.equal(await prepareUploadImage(apng, { maxBytes }), apng);
  assert.equal(await prepareUploadImage(heif, { maxBytes, allowHeic: true, preserveType: true }), heif);
  await assert.rejects(prepareUploadImage(apng, { maxBytes }, AbortSignal.abort()), { name: 'AbortError' });
});

test('larger still images are bounded, retain alpha, and respect preallocated MIME and filename', async () => {
  const original = new File([png, large], 'Scan.PNG', { type: 'image/png', lastModified: 12345 });
  let encodedBytes = 257;
  let dimensions: number[] = [];
  let alpha: boolean | undefined;
  class SourceImage {
    naturalWidth = 4000;
    naturalHeight = 2400;
    async decode() {}
  }
  const canvas = {
    width: 0, height: 0,
    getContext(_type: string, options: CanvasRenderingContext2DSettings) {
      alpha = options.alpha;
      return { drawImage() { dimensions = [canvas.width, canvas.height]; } };
    },
    toBlob(callback: BlobCallback, type: string) { callback(new Blob([new Uint8Array(encodedBytes)], { type })); },
  };
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: SourceImage });
  try {
    const compressed = await prepareUploadImage(original, { maxBytes });
    assert.deepEqual(dimensions, [1440, 864]);
    assert.equal(alpha, true);
    assert.equal(compressed.type, 'image/webp');
    assert.equal(compressed.name, 'Scan.webp');
    assert.equal(compressed.lastModified, original.lastModified);
    const sameType = await prepareUploadImage(original, { maxBytes, preserveType: true });
    assert.equal(sameType.type, original.type);
    assert.equal(sameType.name, original.name);
    encodedBytes = original.size + 1;
    assert.equal(await prepareUploadImage(original, { maxBytes }), original);
  } finally {
    if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument); else Reflect.deleteProperty(globalThis, 'document');
    if (savedImage) Object.defineProperty(globalThis, 'Image', savedImage); else Reflect.deleteProperty(globalThis, 'Image');
  }
});

const jpeg = new File([Uint8Array.of(255, 216, 255), large], 'camera.jpeg', { type: 'image/jpeg' });
const profiles: ImageCompressionProfile[] = ['avatar', 'ephemeral', 'product', 'catalog-hd', 'map-master'];

for (const failure of ['context', 'null blob', 'empty blob'] as const) {
  test('an oversized canvas retries at 75% after ' + failure, async t => {
    const fitsCanvas = (w: number, h: number) => w * h <= 1080 * 540;
    const { calls } = mockImageCodec(t, { width: 1440, height: 720,
      contextAvailable: (w, h) => failure !== 'context' || fitsCanvas(w, h),
      encode: ({ type, width, height }) => {
        if (fitsCanvas(width, height)) return new Blob(['ok'], { type });
        return failure === 'empty blob' ? new Blob([], { type }) : null;
      },
    });
    const file = await prepareUploadImage(jpeg);
    assert.equal(file.type, 'image/webp');
    assert.equal(await file.text(), 'ok');
    const encodeCalls = calls.filter(call => call.quality !== undefined);
    if (failure !== 'context') assert.deepEqual(encodeCalls.slice(0, -1).map(call => call.type), ['image/webp', 'image/jpeg', 'image/png']);
    assert.deepEqual(encodeCalls.at(-1), { width: 1080, height: 540, type: 'image/webp', quality: 0.82 });
  });
}

test('an encoder that never yields bytes stops at 1 × 1', async t => {
  const { calls } = mockImageCodec(t, { width: 2, height: 8, encode: () => null });
  await assert.rejects(prepareUploadImage(jpeg, { maxBytes: 128 }), /无法转换/);
  // 1x1 WebP probe returns null, so opaque JPEG retries directly in image/jpeg down to 1x1.
  assert.deepEqual(calls.filter(call => call.quality !== undefined).map(call => [call.width, call.height]),
    [[2, 8], [1, 6], [1, 4], [1, 3], [1, 2], [1, 1]]);
});

// Minimal container headers for the mocked decoder: 640 × 320, with animation control flags.
const animatedAvatars = [
  new File([Buffer.from('89504e470d0a1a0a0000000d494844520000028000000140080600000000000000000000086163544c000000020000000000000000', 'hex')], 'moving.png', { type: 'image/png' }),
  new File([Buffer.from('524946461600000057454250565038580a000000020000007f02003f0100', 'hex')], 'moving.webp', { type: 'image/webp' }),
  new File([Buffer.from('47494638396180024001', 'hex')], 'moving.gif', { type: 'image/gif' }),
];

test('animated account avatars encode a bounded still even when the encoded file is larger', async t => {
  const { calls } = mockImageCodec(t, { width: 640, height: 320, encode: ({ type }) => new Blob([new Uint8Array(256)], { type }) });
  for (const source of animatedAvatars) {
    const file = await prepareAccountAvatar(source);
    assert.equal(file.type, 'image/webp');
    assert.notEqual(file, source);
    assert.ok(file.size > source.size);
  }
  assert.deepEqual(calls.filter(call => call.quality !== undefined).map(call => [call.width, call.height, call.type]), animatedAvatars.map(() => [320, 160, 'image/webp']));
});

test('without a decoder, animated and known oversized still avatars cannot fall back to their original bytes', async () => {
  const oversizedJpeg = new File([Buffer.from('ffd8ffc0000b080140028001011100', 'hex')], 'wide.jpg', { type: 'image/jpeg' });
  for (const source of [...animatedAvatars, oversizedJpeg]) await assert.rejects(prepareAccountAvatar(source), /320.*静态头像/);
  assert.equal(await prepareAccountAvatar(jpeg), jpeg); // Legacy still with no readable size header.
});

test('an animated avatar already under the cap still needs a static output', async t => {
  const smallGif = new File([Buffer.from('47494638396120001000', 'hex')], 'tiny.gif', { type: 'image/gif' });
  await assert.rejects(prepareAccountAvatar(smallGif), /静态头像/);
  const { calls } = mockImageCodec(t, { width: 32, height: 16, encode: ({ type }) => new Blob([new Uint8Array(128)], { type }) });
  assert.equal((await prepareAccountAvatar(smallGif)).type, 'image/webp');
  assert.deepEqual(calls.filter(call => call.quality !== undefined).map(call => [call.width, call.height]), [[32, 16]]);
});

test('all baseline profiles cap regular images and never enlarge a source', () => {
  for (const [index, profile] of profiles.entries()) {
    const d = computeUploadImageDimensions(24000, 12000, profile);
    assert.equal(d.width, [320, 1280, 1440, 2400, 12288][index]);
    assert.equal(d.width / d.height, 2);
    assert.equal(d.scaled, true);
    assert.equal(d.longStripProtected, false);
    assert.deepEqual(computeUploadImageDimensions(7, 3, profile), { width: 7, height: 3, scaled: false, longStripProtected: false });
  }
  assert.equal(IMAGE_COMPRESSION_PROFILES['map-master'].defaultMaxBytes, 20 * 1024 * 1024);
});

test('long strips keep their short edge in both orientations and obey every hard cap after rounding', () => {
  for (const [profile, expectedShort, expectedLong] of [
    ['ephemeral', 1080, 3240], ['product', 1200, 3600], ['catalog-hd', 1600, 4800],
  ] as const) {
    for (const portrait of [false, true]) {
      const { width, height, longStripProtected } = computeUploadImageDimensions(portrait ? 3000 : 9000, portrait ? 9000 : 3000, profile);
      assert.deepEqual([width, height], portrait ? [expectedShort, expectedLong] : [expectedLong, expectedShort]);
      assert.ok(longStripProtected);
    }
    assert.ok(computeUploadImageDimensions(4800, 2000, profile).longStripProtected);
    assert.equal(computeUploadImageDimensions(4799, 2000, profile).longStripProtected, false);
  }
  for (const profile of profiles) {
    const spec = IMAGE_COMPRESSION_PROFILES[profile];
    for (const [w, h] of [[1000000, 30], [1, 200000], [12288, 12288], [12501, 12468], [16383, 8193], [6701, 2400]]) {
      const d = computeUploadImageDimensions(w, h, profile);
      assert.ok(d.width >= 1 && d.width <= w && d.height >= 1 && d.height <= h);
      assert.ok(d.width * d.height <= spec.maxPixels);
      assert.ok(Math.max(d.width, d.height) <= spec.longStripMaxLongEdge);
      if (profile === 'map-master' || profile === 'avatar') assert.equal(d.longStripProtected, false);
    }
  }
});

type Pattern = 'light' | 'dark' | 'gradient' | 'noise' | 'watermark';
function pixels(pattern: Pattern, width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 1234;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ink = y % 14 < 7 && (x % 9 === 1 || x % 9 === 5 || (y % 14 === 3 && x % 9 < 6));
      let value = ink ? 16 : 240;
      if (pattern === 'dark') value = 255 - value;
      if (pattern === 'gradient') value = 255 * x / width;
      if (pattern === 'watermark' && (x > width / 6 || y > height / 5)) value = 240;
      if (pattern === 'noise') {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        value = seed >>> 24;
      }
      const i = 4 * (y * width + x);
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  return data;
}

test('the text detector ignores thumbnails', () => {
  assert.equal(analyzeTextDensityRgba(pixels('light', 128, 15), 128, 15).denseText, false);
});
for (const pattern of ['light', 'dark', 'gradient', 'noise', 'watermark'] as const) {
  test('adaptive upload on ' + pattern + ' content', async t => {
    const dense = pattern === 'light' || pattern === 'dark';
    const rgba = (w: number, h: number) => pixels(pattern, w, h);
    const ratios = analyzeTextDensityRgba(rgba(127, 93), 127, 93);
    assert.equal(ratios.denseText, dense);
    if (pattern === 'noise') assert.ok(ratios.edgeRatio > 0.045 && ratios.flatRatio < 0.42);
    const { analysis } = mockImageCodec(t, { width: 4800, height: 3200, pixels: rgba });
    for (const profile of ['ephemeral', 'product'] as const) {
      const result = await prepareUploadImageDetailed(jpeg, { profile });
      assert.equal(result.requestedProfile, profile);
      assert.equal(result.effectiveProfile, dense ? 'catalog-hd' : profile);
      assert.equal(result.upgradedByTextDensity, dense);
      assert.equal(result.width, dense ? 2400 : IMAGE_COMPRESSION_PROFILES[profile].maxLongEdge);
      assert.deepEqual([result.originalWidth, result.originalHeight, result.originalBytes], [4800, 3200, jpeg.size]);
      assert.equal(result.file.type, 'image/webp');
    }
    assert.deepEqual(analysis, [[384, 256], [384, 256]]);
  });
}

test('manual HD skips content analysis and demand preparation caches by File, profile and HD choice', async t => {
  const { analysis, calls } = mockImageCodec(t, { width: 5000, height: 1000 });
  for (const profile of ['ephemeral', 'product'] as const) {
    const result = await prepareUploadImageDetailed(jpeg, { profile, hd: true });
    assert.equal(result.effectiveProfile, 'catalog-hd');
    assert.equal(result.upgradedByTextDensity, false);
    assert.equal(result.longStripProtected, true);
    assert.equal(result.width, 5000);
  }
  assert.equal(analysis.length, 0);
  const prepare = createDemandImagePreparer();
  const signal = new AbortController().signal;
  const normal = await prepare(jpeg, signal);
  const hd = await prepare(jpeg, signal, 'default', { hd: true });
  assert.notEqual(normal, hd);
  assert.equal(await prepare(jpeg, signal, 'default', { hd: false }), normal);
  assert.equal(await prepare(jpeg, signal, 'default', { hd: true }), hd);
  assert.notEqual(await prepare(jpeg, signal, 'catalog'), hd);
  assert.equal(calls.filter(call => call.quality !== undefined).length, 5);
});

test('static camera formats convert to WebP, and an oversized avatar gets its extension after preparation', async t => {
  const { calls } = mockImageCodec(t, { width: 8000, height: 6000 });
  for (const file of [jpeg, new File([png, large], 'p.png', { type: 'image/png' }), new File([large], 'p.heif', { type: 'image/heif' })]) {
    assert.equal((await prepareUploadImage(file)).type, 'image/webp');
  }
  const raw = new File([new Uint8Array(6 * 1024 * 1024)], 'phone.heic', { type: 'image/heic' });
  assert.throws(() => checkAccountAvatar(raw));
  checkDemandImageInput(new File([new Uint8Array(11 * 1024 * 1024)], 'raw', { type: 'application/octet-stream' }));
  assert.throws(() => validateUploadImageInput(new File(['hi'], 'doc', { type: 'text/plain' })));
  const avatar = await prepareAccountAvatar(raw);
  assert.equal(checkAccountAvatar(avatar), 'webp');
  assert.equal(avatar.name, 'phone.webp');
  assert.deepEqual([calls.at(-1)?.width, calls.at(-1)?.height], [320, 240]);
});

test('WebP fallback uses JPEG for photos and keeps PNG transparency', async t => {
  const { calls } = mockImageCodec(t, { width: 2000, height: 1200, encode: ({ type }) =>
    new Blob(['encoded'], { type: type === 'image/webp' ? 'image/png' : type }) });
  assert.equal((await prepareUploadImage(jpeg)).type, 'image/jpeg');
  const head = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAA==', 'base64'));
  head[25] = 6;
  const transparent = new File([head, new Uint8Array(33 - head.length), png.slice(8), large], 'logo.png', { type: 'image/png' });
  assert.equal((await prepareUploadImage(transparent)).type, 'image/png');
  // One 1x1 WebP capability probe runs once; opaque JPEG encodes directly as JPEG and transparent PNG directly as PNG.
  assert.deepEqual(calls.map(call => call.type), ['image/webp', 'image/jpeg', 'image/png']);
});

test('encoder reaches minimum quality at fixed dimensions before shrinking to budget', async t => {
  const { calls } = mockImageCodec(t, { width: 2800, height: 1400, encode: ({ type, width }) =>
    new Blob([new Uint8Array(width)], { type }) });
  const result = await prepareUploadImageDetailed(jpeg, { profile: 'product', maxBytes: 1200 });
  assert.equal(result.file.size, result.width);
  assert.ok(result.file.size <= 1200);
  const encodeCalls = calls.filter(call => call.quality !== undefined);
  const firstShrink = encodeCalls.findIndex(call => call.width < 1440);
  assert.ok(firstShrink > 1);
  assert.equal(encodeCalls[0].quality, 0.82);
  for (let i = 1; i < firstShrink; i++) assert.ok(encodeCalls[i].quality < encodeCalls[i - 1].quality);
  assert.equal(encodeCalls[firstShrink - 1].quality, 0.60);
  assert.ok(encodeCalls.slice(firstShrink).every(call => call.quality === 0.60));
});

test('GIF, APNG and animated WebP retain their frames without DOM, and an aborted encode never returns a fallback', async t => {
  const bytes = Uint8Array.from(Buffer.from('524946460000000057454250565038580a00000002', 'hex'));
  for (const file of [new File([large], 'anim.gif', { type: 'image/gif' }), new File([animation, large], 'anim.png', { type: 'image/png' }),
    new File([bytes, large], 'anim.webp', { type: 'image/webp' })]) {
    assert.equal(await prepareUploadImage(file, { hd: true }), file);
  }
  assert.equal(await prepareAccountAvatar(jpeg), jpeg);
  const controller = new AbortController();
  mockImageCodec(t, { width: 2000, height: 1000, encode: ({ type }) => { controller.abort(); return new Blob(['out'], { type }); } });
  await assert.rejects(prepareUploadImage(jpeg, {}, controller.signal), { name: 'AbortError' });
});
