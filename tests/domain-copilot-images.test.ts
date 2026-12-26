import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { uploadCopilotAttachment, uploadCopilotImages } from '../src/lib/copilot-images.ts';
import { fileToManualTweetImageInput } from '../src/lib/tweet-ai-cropper.ts';

const user = '11111111-1111-4111-8111-111111111111';
const thread = '22222222-2222-4222-8222-222222222222';
const cap = 1.25 * 1024 * 1024;
function jpeg(index: number, bytes = 4) {
  const raw = new Uint8Array(bytes);
  raw.set([0xff, 0xd8, 0xff, index]);
  return new File([raw], `page-${index}.jpg`, { type: 'image/jpeg' });
}

function storage(write: (path: string, body: Blob) => Promise<void>) {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: user }, access_token: 'local-fixture' } } }; } },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'stallrun-copilot-images');
        return {
          setHeader() { return this; },
          async upload(path: string, body: Blob) { await write(path, body); return { error: null }; },
        };
      },
    },
  } as unknown as SupabaseClient;
}

test('eight Copilot images keep their index and only page five retries with its original path', async () => {
  const files = Array.from({ length: 8 }, (_, index) => jpeg(index));
  const attempts = files.map(() => [] as string[]);
  let active = 0, peak = 0;
  const client = storage(async (path, body) => {
    const index = new Uint8Array(await body.arrayBuffer())[3];
    attempts[index].push(path);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, index === 0 ? 12 : 1));
    active--;
    if (index === 4 && attempts[index].length <= 2) throw Object.assign(new Error('temporary'), { status: 503 });
  });
  const saved = await uploadCopilotImages(client, user, thread, files);
  assert.ok(peak <= 2);
  assert.deepEqual(attempts.map(paths => paths.length), [1, 1, 1, 1, 3, 1, 1, 1]);
  assert.equal(new Set(attempts[4]).size, 1);
  assert.deepEqual(saved.map(({ attachment }) => attachment.path), attempts.map(paths => paths[0]));
  assert.deepEqual(saved.map(({ inlineImage }) => atob(inlineImage.dataBase64).charCodeAt(3)), [0, 1, 2, 3, 4, 5, 6, 7]);
  await assert.rejects(uploadCopilotImages(client, user, thread, [...files, jpeg(8)]));
  assert.equal(attempts.flat().length, 10);
});

test('Copilot refuses oversized undecodable inputs and never retries a denied or cancelled transfer', async () => {
  let calls = 0;
  const client = storage(async () => { calls++; throw Object.assign(new Error('denied'), { status: 403 }); });
  const large = jpeg(1, cap + 1);
  assert.equal((await fileToManualTweetImageInput(large)).mimeType, 'image/jpeg');
  await assert.rejects(uploadCopilotAttachment(client, user, thread, large));
  assert.equal(calls, 0);
  await assert.rejects(uploadCopilotAttachment(client, user, thread, jpeg(1)), /denied/);
  assert.equal(calls, 1);
  const controller = new AbortController();
  const interrupted = storage(async () => {
    calls++;
    setTimeout(() => controller.abort(), 10);
    throw new Error('network');
  });
  await assert.rejects(uploadCopilotAttachment(interrupted, user, thread, jpeg(1), controller.signal), { name: 'AbortError' });
  assert.equal(calls, 2);
});

test('Copilot resizes the long edge and keeps compressing until each image fits one eighth of the upload budget', async () => {
  const originalImage = globalThis.Image, originalDocument = globalThis.document;
  const widths: number[] = [];
  const sizes: number[] = [];
  try {
    globalThis.Image = class {
      naturalWidth = 4096;
      naturalHeight = 2048;
      async decode() {}
    } as unknown as typeof Image;
    globalThis.document = {
      createElement: () => ({
        width: 0, height: 0,
        getContext: () => ({ drawImage() {}, fillRect() {} }),
        toBlob(callback: (blob: Blob) => void) {
          widths.push(this.width);
          callback(jpeg(1, widths.length === 1 ? cap + 1 : cap));
        },
      }),
    } as unknown as Document;
    const result = await uploadCopilotAttachment(storage(async (_, blob) => { sizes.push(blob.size); }), user, thread, jpeg(1));
    assert.equal(widths[0], 2048);
    assert.deepEqual(sizes, [cap]);
    assert.equal(atob(result.inlineImage.dataBase64).length, cap);
  } finally {
    globalThis.Image = originalImage;
    globalThis.document = originalDocument;
  }
});
