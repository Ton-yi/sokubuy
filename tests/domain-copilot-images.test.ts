import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  COPILOT_IMAGE_MAX_EDGE, COPILOT_IMAGE_TARGET_BYTES, COPILOT_UPLOAD_CONCURRENCY, uploadCopilotAttachment, uploadCopilotImages,
} from '../src/lib/copilot-images.ts';
import { fileToManualTweetImageInput } from '../src/lib/tweet-ai-cropper.ts';

const user = '11111111-1111-4111-8111-111111111111';
const thread = '22222222-2222-4222-8222-222222222222';
const cap = 1.25 * 1024 * 1024;
function jpeg(index: number, bytes = 4) {
  const raw = new Uint8Array(bytes);
  raw.set([0xff, 0xd8, 0xff, index]);
  return new File([raw], `page-${index}.jpg`, { type: 'image/jpeg' });
}

function storage(write: (path: string, body: Blob, bearer: string) => Promise<void>, session = () => 'local-fixture') {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: user }, access_token: session() } } }; } },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'stallrun-copilot-images');
        return {
          bearer: '',
          setHeader(key: string, value: string) { if (key === 'Authorization') this.bearer = value; return this; },
          async upload(path: string, body: Blob) { await write(path, body, this.bearer); return { error: null }; },
        };
      },
    },
  } as unknown as SupabaseClient;
}

test('eight Copilot images keep their index and only page five retries with its original path', async () => {
  const files = Array.from({ length: 8 }, (_, index) => jpeg(index));
  const attempts = files.map(() => [] as string[]);
  let active = 0, peak = 0, sessions = 0;
  const progress: number[][] = [];
  const client = storage(async (path, body, bearer) => {
    assert.equal(bearer, 'Bearer fixture-1');
    const index = new Uint8Array(await body.arrayBuffer())[3];
    attempts[index].push(path);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, index === 0 ? 12 : 1));
    active--;
    if (index === 4 && attempts[index].length <= 2) throw Object.assign(new Error('temporary'), { status: 503 });
  }, () => `fixture-${++sessions}`);
  assert.deepEqual(await uploadCopilotImages(client, user, thread, []), []);
  await assert.rejects(uploadCopilotImages(client, user, thread, files, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(sessions, 0);
  const saved = await uploadCopilotImages(client, user, thread, files, {
    onProgress: (completed, total) => progress.push([completed, total]),
  });
  assert.equal(COPILOT_UPLOAD_CONCURRENCY, 4);
  assert.equal(peak, 4);
  assert.equal(sessions, 1);
  assert.deepEqual(progress, files.map((_, i) => [i + 1, 8]));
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

test('Copilot refreshes a supplied bearer exactly once on 401 and keeps the same upload path', async () => {
  const calls: string[][] = [];
  let sessions = 0;
  const client = storage(async (path, _, bearer) => {
    calls.push([path, bearer]);
    if (calls.length !== 2) throw Object.assign(new Error('expired'), { statusCode: '401' });
  }, () => `fresh-${++sessions}`);
  await uploadCopilotAttachment(client, user, thread, jpeg(1), { bearer: 'Bearer stale' });
  assert.equal(calls[0][0], calls[1][0]);
  assert.deepEqual(calls.map(a => a[1]), ['Bearer stale', 'Bearer fresh-1']);
  await assert.rejects(uploadCopilotAttachment(client, user, thread, jpeg(2), { bearer: 'Bearer stale' }), /expired/);
  assert.equal(calls.length, 4);
  assert.equal(sessions, 2);
});

test('Copilot resizes to 1536, targets 450 KiB, prefers WebP and falls back to JPEG', async () => {
  const originalImage = globalThis.Image, originalDocument = globalThis.document;
  const widths: number[] = [];
  const sizes: number[] = [];
  const formats: string[] = [];
  let edge = 4096;
  let webp = false;
  const target = 450 * 1024;
  assert.equal(COPILOT_IMAGE_MAX_EDGE, 1536);
  assert.equal(COPILOT_IMAGE_TARGET_BYTES, target);
  try {
    globalThis.Image = class {
      naturalWidth = edge;
      naturalHeight = edge / 2;
      async decode() {}
    } as unknown as typeof Image;
    globalThis.document = {
      createElement: () => ({
        width: 0, height: 0,
        getContext: () => ({ drawImage() {}, fillRect() {} }),
        toBlob(callback: (blob: Blob | null) => void, type: string) {
          widths.push(this.width);
          formats.push(type);
          if (type === 'image/webp') {
            callback(webp ? new Blob(['RIFF0000WEBP'], { type }) : null);
          } else callback(jpeg(1, widths.length === 2 ? target + 1 : target));
        },
      }),
    } as unknown as Document;
    const result = await uploadCopilotAttachment(storage(async (_, blob) => { sizes.push(blob.size); }), user, thread, jpeg(1));
    assert.equal(widths[0], 1536);
    assert.deepEqual(formats, ['image/webp', 'image/jpeg', 'image/webp', 'image/jpeg']);
    assert.deepEqual(sizes, [target]);
    assert.equal(atob(result.inlineImage.dataBase64).length, target);
    edge = 1200;
    webp = true;
    const encoded = await uploadCopilotAttachment(storage(async () => {}), user, thread, jpeg(2, target + 1));
    assert.equal(encoded.inlineImage.mimeType, 'image/webp');
    assert.match(encoded.attachment.path, /\.webp$/);
    assert.equal(formats.length, 5);
    await uploadCopilotAttachment(storage(async () => {}), user, thread, jpeg(3, target));
    assert.equal(formats.length, 5);
    edge = 4096;
    await fileToManualTweetImageInput(jpeg(4));
    assert.equal(widths.at(-1), 2048);
    assert.equal(formats.at(-1), 'image/jpeg');
  } finally {
    globalThis.Image = originalImage;
    globalThis.document = originalDocument;
  }
});
