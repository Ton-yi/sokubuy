import assert from 'node:assert/strict';
import { scrapeGenericPublicUrl } from '../supabase/functions/tweet-ai-autofill/scraper.ts';

// Runs with the repository's npm test command or with vitest run --globals.
const test = (globalThis as { test?: typeof import('node:test').test }).test ?? (await import('node:test')).test;

test('a catalog image link returning an HTML sign-in page is discarded before its body is read', async () => {
  const catalog = 'https://catalog.example.org/menu';
  let reads = 0, cancels = 0;
  const result = await scrapeGenericPublicUrl(catalog, {
    fetchImpl: async url => {
      if (String(url) === catalog) {
        return new Response('<html><img src="/members-only.jpg"><img src="/public.png"></html>', {
          headers: { 'content-type': 'text/html' },
        });
      }
      if (String(url).endsWith('.jpg')) {
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) { reads++; controller.enqueue(new TextEncoder().encode('<html>Sign in</html>')); controller.close(); },
          cancel() { cancels++; },
        }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return new Response(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13), {
        headers: { 'content-type': 'application/octet-stream' },
      });
    },
  });
  assert.equal(reads, 0);
  assert.equal(cancels, 1);
  assert.equal(result.status, 'ok');
  if (result.status === 'ok') assert.deepEqual(result.fetchedImages.map(x => x.mimeType), ['image/png']);
});
