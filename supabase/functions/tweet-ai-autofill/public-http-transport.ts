import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';

export type PinnedDestination = { hostname: string; servername?: string; port: string };

/** Both runtimes authenticate the original name and dial only the validated literal. */
export function fetchAtPublicAddress(
  url: URL, address: string, headers: Record<string, string>, signal: AbortSignal,
): Promise<Response> {
  const family = isIP(address);
  if (!family) throw new Error('Expected a validated IP literal.');
  const original = url.hostname.replace(/^\[|\]$/g, '');
  const secure = url.protocol === 'https:';
  const destination: PinnedDestination = {
    hostname: address, servername: secure && !isIP(original) ? original : undefined,
    port: url.port || (secure ? '443' : '80'),
  };
  const requestHeaders = { ...headers, 'accept-encoding': 'gzip, deflate', Host: url.host };
  if ('Deno' in globalThis) {
    return import('./deno-public-http.ts').then(({ fetchAtDenoAddress }) =>
      fetchAtDenoAddress(url, destination, requestHeaders, signal));
  }
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const req = (secure ? https : http).request({
      ...destination, family, path: url.pathname + url.search, method: 'GET', agent: false, headers: requestHeaders, signal,
    }, message => {
      try {
        resolve(publicHttpResponse(message.statusCode ?? 0, message.headers, message, signal, () => message.destroy()));
      } catch (error) {
        message.destroy();
        reject(error);
      }
    });
    req.once('error', reject);
    req.end();
  });
}

export function publicHttpResponse(
  status: number, rawHeaders: Record<string, string | string[] | undefined>,
  incoming: Readable, signal: AbortSignal, dispose: () => void,
): Response {
  const headers = new Headers();
  for (const name of ['content-length', 'content-type', 'location']) {
    const value = rawHeaders[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  // A discarded or aborted Node stream may still emit its final socket error.
  incoming.on('error', () => {});
  if ([204, 205, 304].includes(status)) { dispose(); return new Response(null, { status, headers }); }

  const encoding = String(rawHeaders['content-encoding'] ?? 'identity').trim().toLowerCase();
  // Pull one network chunk at a time. Older Deno toWeb adapters cannot set a
  // byte-based queuing strategy and may buffer thousands of chunks ahead.
  const chunks: AsyncIterator<Uint8Array> = incoming[Symbol.asyncIterator]();
  let body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
  }, { highWaterMark: 0 }) as NonNullable<Response['body']>;
  if (encoding === 'gzip' || encoding === 'deflate' || encoding === 'x-gzip') {
    body = body.pipeThrough(new DecompressionStream(encoding === 'x-gzip' ? 'gzip' : encoding));
    headers.delete('content-length');
  } else if (encoding && encoding !== 'identity') {
    throw new Error('Unsupported response encoding.');
  }
  const reader = body.getReader();
  let downstream: ReadableStreamDefaultController<Uint8Array>;
  const close = () => {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    dispose();
  };
  const abort = () => { downstream.error(signal.reason); close(); };
  // Reject a pending consumer read immediately when the deadline expires,
  // even if a socket read is still waiting for data after headers.
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      downstream = controller;
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (signal.aborted) return;
        if (next.done) { controller.close(); close(); }
        else controller.enqueue(next.value);
      } catch (error) { controller.error(error); close(); }
    },
    cancel: close,
  }, { highWaterMark: 0 }), { status, headers });
}
