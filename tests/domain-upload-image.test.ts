import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareUploadImage } from '../src/lib/upload-image.ts';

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
    assert.deepEqual(dimensions, [2048, 1229]);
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
