// Supabase resolves pinned npm: specifiers when bundling its Edge Functions.
// @ts-ignore Node's local typechecker cannot resolve Deno npm: specifiers.
import { buildConnector, Client } from 'npm:undici@6.28.0';
import { publicHttpResponse, type PinnedDestination } from './public-http-transport.ts';

/** Deno 2.1's node:https loses SNI when its hostname is an IP. Undici's
 * connector uses node:net and node:tls with independent dial and TLS names. */
export async function fetchAtDenoAddress(
  url: URL, destination: PinnedDestination, headers: Record<string, string>, signal: AbortSignal,
): Promise<Response> {
  const connect = buildConnector({});
  const client = new Client(url.origin, {
    pipelining: 0,
    connect: (...[options, callback]: Parameters<typeof connect>) => connect({ ...options, ...destination }, callback),
  });
  const close = () => { void client.destroy().catch(() => {}); };
  try {
    const { statusCode, headers: responseHeaders, body } = await client.request({
      method: 'GET', path: url.pathname + url.search, headers, signal,
    });
    return publicHttpResponse(statusCode, responseHeaders, body, signal, close);
  } catch (error) {
    close();
    throw error;
  }
}
