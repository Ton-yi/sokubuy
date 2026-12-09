import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { extractHtmlCatalogMetadata, fetchPublicUrlSafe } from '../supabase/functions/tweet-ai-autofill/scraper.ts';

test('each HTTPS hop dials that hop’s approved address with its original Host and TLS name', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected independent lookup'); });
  const options: RequestOptions[] = [];
  t.mock.method(https, 'request', (opts: RequestOptions, accept: (response: IncomingMessage) => void) => {
    const redirect = options.length === 0;
    options.push(opts);
    return Object.assign(new EventEmitter(), {
      end() {
        const response = Object.assign(new PassThrough(), {
          statusCode: redirect ? 302 : 200,
          headers: redirect ? { location: 'https://media.example.org/catalog.png' } : {},
        });
        accept(response as unknown as IncomingMessage);
        response.end();
      },
    });
  });
  const calls: string[] = [];
  const result = await fetchPublicUrlSafe('https://catalog.example.org/item', {
    resolveDns: async (host, family) => {
      calls.push(host);
      return family === 'A' ? [host.startsWith('media.') ? '8.8.4.4' : '8.8.8.8'] : [];
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(options.map((o) => [o.hostname, (o.headers as Record<string,string>).Host, (o as {servername:string}).servername]), [
    ['8.8.8.8', 'catalog.example.org', 'catalog.example.org'],
    ['8.8.4.4', 'media.example.org', 'media.example.org'],
  ]);
  assert.equal(calls.length, 4);
  if (result.ok) await result.response.body?.cancel();
});

test('slow DNS is cancelled by the request deadline before the connection starts', async () => {
  let fetched = false;
  const result = await fetchPublicUrlSafe('https://catalog.example.org/item', {
    deadlineAt: Date.now() + 30,
    resolveDns: async () => new Promise<string[]>((resolve) => setTimeout(() => resolve(['8.8.8.8']), 120)),
    fetchImpl: async () => { fetched = true; return new Response(); },
  });
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.equal(fetched, false);
});

test('valid HTML base and Unicode content preserve the catalog image and title', () => {
  const html = '<html lang="tr"><head><title>İstanbul</title><base href="../assets/"></head>'
    + '<body><img src="menu.png"></body></html>';
  const result = extractHtmlCatalogMetadata(html, 'https://catalog.example.org/show/item/index.html');
  assert.equal(result.title, 'İstanbul');
  assert.deepEqual(result.imageCandidateUrls, ['https://catalog.example.org/show/assets/menu.png']);
});

test('pinned transport streams negotiated compression, declines unadvertised Brotli and aborts a stalled body', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected independent lookup'); });
  const bytes = Buffer.from('catalog image data');
  const encodings = [
    ['gzip', gzipSync(bytes)], ['deflate', deflateSync(bytes)], ['br', brotliCompressSync(bytes)],
  ] as const;
  let index = 0;
  let incoming: PassThrough;
  t.mock.method(https, 'request', (_opts: RequestOptions, accept: (response: IncomingMessage) => void) => {
    return Object.assign(new EventEmitter(), {
      end() {
        const encoded = encodings[index++];
        incoming = new PassThrough();
        const response = Object.assign(incoming, {
          statusCode: 200, headers: encoded ? { 'content-encoding': encoded[0] } : {},
        });
        accept(response as unknown as IncomingMessage);
        if (encoded) response.end(encoded[1]);
      },
    });
  });
  const options = { resolveDns: async (_host: string, family: string) => family === 'A' ? ['8.8.8.8'] : [] };
  for (const [encoding] of encodings) {
    const result = await fetchPublicUrlSafe('https://catalog.example.org/item', options);
    if (encoding === 'br') {
      assert.deepEqual(result, { ok: false, reason: 'network' });
      continue;
    }
    assert.ok(result.ok);
    assert.deepEqual(Buffer.from(await result.response.arrayBuffer()), bytes, encoding);
  }
  const controller = new AbortController();
  const result = await fetchPublicUrlSafe('https://catalog.example.org/slow', { ...options, signal: controller.signal });
  assert.ok(result.ok);
  const reading = result.response.text();
  controller.abort();
  await assert.rejects(reading);
  assert.ok(incoming!.destroyed, 'cancellation closes the response stream');
});
