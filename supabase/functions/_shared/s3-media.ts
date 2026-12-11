type Env = { get(name: string): string | undefined };
type S3Config = {
  provider: 's3'; bucket: string; region: string; accessKeyId: string; secretAccessKey: string;
  endpoint?: string; forcePathStyle: boolean; prefix: string; uploadTtl: number; readTtl: number;
  cloudFront?: { domain: string; keyPairId: string; privateKeyPem: string };
};
export type MediaConfig = S3Config | { provider: 'supabase' };
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest('SHA-256', bytes));

function safePath(value: string) {
  if (!value || value.includes('..') || /[\\\x00-\x1f\x7f]/.test(value)
    || value.split('/').some(part => !part || part === '.')) throw new Error('Invalid media path');
  return value;
}

export function buildMediaObjectKey(prefix: string, bucket: string, path: string) {
  const normalized = prefix.replace(/^\/+|\/+$/g, '');
  if (bucket.includes('/') || path.length > 1024) throw new Error('Invalid media path');
  return [normalized && safePath(normalized), safePath(bucket), safePath(path)].filter(Boolean).join('/');
}

function validateLocation(bucket: string, region: string) {
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') || /^\d+(\.\d+){3}$/.test(bucket)
    || !/^[a-z0-9-]+$/.test(region)) throw new Error('Invalid S3 location');
}

function mediaOrigin(value: string, bareDomain = false) {
  const source = bareDomain && !value.includes('://') ? 'https://' + value : value;
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/?$/.test(source)) throw new Error('Invalid media origin');
  const url = new URL(source);
  const host = url.hostname;
  if (!host.includes('.') || host.endsWith('.') || /^\d+(\.\d+){3}$/.test(host)
    || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || /(^|\.)(localhost|local|internal|localdomain|lan|home|arpa)$/.test(host)
    || /(^|\.)(metadata|instance-data)(\.|$)/.test(host)) throw new Error('Invalid media origin');
  return url;
}

function signingTtl(requested: number, maximum: number) {
  if (![requested, maximum].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid media TTL');
  return Math.min(requested, maximum, 604800);
}

export function readS3MediaConfig(env: Env): MediaConfig {
  const get = (name: string) => env.get('MEDIA_' + name)?.trim();
  const bucket = get('S3_BUCKET'), region = get('S3_REGION'), accessKeyId = get('S3_ACCESS_KEY_ID'), secretAccessKey = get('S3_SECRET_ACCESS_KEY');
  const provider = get('STORAGE_PROVIDER') || (bucket && region && accessKeyId && secretAccessKey ? 's3' : 'supabase');
  if (provider === 'supabase') return { provider };
  if (provider !== 's3' || !bucket || !region || !accessKeyId || !secretAccessKey) throw new Error('Incomplete media configuration');
  const domain = get('CLOUDFRONT_DOMAIN'), keyPairId = get('CLOUDFRONT_KEY_PAIR_ID'), privateKeyPem = get('CLOUDFRONT_PRIVATE_KEY_PEM');
  validateLocation(bucket, region);
  const endpoint = get('S3_ENDPOINT');
  if (endpoint) mediaOrigin(endpoint);
  if (domain) mediaOrigin(domain, true);
  const ttl = (name: string, max: number) => {
    const seconds = Number(get(name) || 300);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > max) throw new Error('Invalid media TTL');
    return seconds;
  };
  return {
    provider, bucket, region, accessKeyId, secretAccessKey, prefix: get('S3_KEY_PREFIX') || '',
    endpoint, forcePathStyle: get('S3_FORCE_PATH_STYLE') === 'true',
    uploadTtl: ttl('S3_UPLOAD_TTL_SECONDS', 600), readTtl: ttl('S3_READ_TTL_SECONDS', 604800),
    cloudFront: domain && keyPairId && privateKeyPem ? { domain, keyPairId, privateKeyPem } : undefined
  };
}

const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encodedPath = (key: string) => safePath(key).split('/').map(encode).join('/');
type ObjectRequest = { config: S3Config; key: string };
type SignedRequest = ObjectRequest & { method: string; headers?: Record<string, string>; expiresIn?: number; bytes?: Uint8Array<ArrayBuffer> };

async function hmac(secret: ArrayBuffer | Uint8Array<ArrayBuffer>, value: string) {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, encoder.encode(value));
}

async function signedRequest({ config, key, method, headers = {}, expiresIn, bytes }: SignedRequest) {
  validateLocation(config.bucket, config.region);
  const url = mediaOrigin(config.endpoint || 'https://s3.' + config.region + '.amazonaws.com');
  if (!config.forcePathStyle) {
    const host = config.bucket + '.' + url.hostname;
    url.hostname = host;
    if (url.hostname !== host) throw new Error('Invalid S3 hostname');
  }
  url.pathname = url.pathname.replace(/\/$/, '') + '/' + (config.forcePathStyle ? encode(config.bucket) + '/' : '') + encodedPath(key);
  const timestamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = timestamp.slice(0, 8), scope = [date, config.region, 's3', 'aws4_request'].join('/');
  const payload = expiresIn === undefined ? await sha256(bytes ?? new Uint8Array()) : 'UNSIGNED-PAYLOAD';
  const fields: Record<string, string> = { host: url.host };
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[a-zA-Z0-9-]+$/.test(name) || /[\r\n\0]/.test(value)) throw new Error('Invalid signed header');
    fields[name.toLowerCase()] = value.trim().replace(/[ \t]+/g, ' ');
  }
  if (expiresIn === undefined) Object.assign(fields, { 'x-amz-date': timestamp, 'x-amz-content-sha256': payload });
  const names = Object.keys(fields).sort(), signedHeaders = names.join(';');
  const credential = config.accessKeyId + '/' + scope;
  const algorithm = 'AWS4-HMAC-SHA256';
  const query = expiresIn === undefined ? '' : Object.entries({
    'X-Amz-Algorithm': algorithm, 'X-Amz-Credential': credential,
    'X-Amz-Date': timestamp, 'X-Amz-Expires': String(expiresIn), 'X-Amz-SignedHeaders': signedHeaders
  })
    .map(([name, value]) => encode(name) + '=' + encode(value)).join('&');
  const canonical = [method, url.pathname, query, names.map(name => name + ':' + fields[name].trim() + '\n').join(''), signedHeaders, payload].join('\n');
  const stringToSign = [algorithm, timestamp, scope, await sha256(encoder.encode(canonical))].join('\n');
  const dayKey = await hmac(encoder.encode('AWS4' + config.secretAccessKey), date);
  const signingKey = await hmac(await hmac(await hmac(dayKey, config.region), 's3'), 'aws4_request');
  const signature = hex(await hmac(signingKey, stringToSign));
  if (expiresIn !== undefined) url.search = query + '&X-Amz-Signature=' + signature;
  else fields.authorization = algorithm + ' Credential=' + credential + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;
  delete fields.host;
  return { url: url.href, headers: fields };
}

export async function presignS3PutUrl(args: ObjectRequest & { contentType: string; contentLength: number; uploadId?: string; expiresIn?: number }) {
  return (await signedRequest({
    ...args, method: 'PUT', expiresIn: signingTtl(args.expiresIn ?? args.config.uploadTtl, args.config.uploadTtl),
    headers: {
      'content-type': args.contentType, 'content-length': String(args.contentLength), 'if-none-match': '*',
      ...(args.uploadId ? { 'x-amz-meta-upload-id': args.uploadId } : {})
    }
  })).url;
}
export async function presignS3GetUrl(args: ObjectRequest & { expiresIn?: number }) {
  return (await signedRequest({ ...args, method: 'GET', expiresIn: signingTtl(args.expiresIn ?? args.config.readTtl, args.config.readTtl) })).url;
}
async function send(args: SignedRequest) {
  const { url, headers } = await signedRequest(args);
  return fetch(url, { method: args.method, headers, body: args.bytes, redirect: 'error', signal: AbortSignal.timeout(30_000) });
}
export async function s3PutObject(args: ObjectRequest & { bytes: Uint8Array<ArrayBuffer>; contentType: string; cacheControl?: string }) {
  const response = await send({
    ...args, method: 'PUT', headers: {
      'content-type': args.contentType, 'if-none-match': '*',
      ...(args.cacheControl ? { 'cache-control': args.cacheControl } : {})
    }
  });
  if (!response.ok) throw new Error('Media write failed');
  return response.headers.get('etag');
}
export async function s3HeadObject(args: ObjectRequest) {
  const response = await send({ ...args, method: 'HEAD' });
  if (!response.ok && response.status !== 404) throw new Error('Media verification failed');
  const length = response.headers.get('content-length');
  return {
    exists: response.ok, contentLength: length === null ? null : Number(length),
    ...(response.headers.has('x-amz-meta-upload-id') ? { uploadId: response.headers.get('x-amz-meta-upload-id') } : {}),
    contentType: response.headers.get('content-type'), etag: response.headers.get('etag')
  };
}
export async function s3DeleteObject(args: ObjectRequest & { ifMatch?: string }) {
  const response = await send({ ...args, method: 'DELETE', headers: args.ifMatch ? { 'if-match': args.ifMatch } : {} });
  if (!response.ok && response.status !== 404) throw new Error('Media cleanup failed');
}

// DER length octets are big-endian. Wrap PKCS#1 in PrivateKeyInfo for WebCrypto.
function der(tag: number, value: number[]) {
  const length: number[] = [];
  for (let n = value.length; n; n = Math.floor(n / 256)) length.unshift(n % 256);
  return [tag, ...(value.length < 128 ? [value.length] : [128 + length.length, ...length]), ...value];
}
export async function signCloudFrontUrl(args: { domain: string; keyPairId: string; privateKeyPem: string; key: string; expiresAtEpoch: number }) {
  if (!Number.isSafeInteger(args.expiresAtEpoch) || args.expiresAtEpoch <= 0) throw new Error('Invalid media expiry');
  const origin = mediaOrigin(args.domain, true);
  const resource = origin.origin + '/' + encodedPath(args.key);
  const pem = args.privateKeyPem.replace(/\\n/g, '\n').trim();
  const match = /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----([A-Za-z0-9+/=\s]+)-----END \1-----$/.exec(pem);
  if (!match) throw new Error('Invalid CloudFront key');
  let bytes = Array.from(atob(match[2].replace(/\s/g, '')), c => c.charCodeAt(0));
  if (match[1] === 'RSA PRIVATE KEY') {
    const rsaAlgorithm = [0x30, 13, 6, 9, 42, 134, 72, 134, 247, 13, 1, 1, 1, 5, 0];
    bytes = der(0x30, [2, 1, 0, ...rsaAlgorithm, ...der(4, bytes)]);
  }
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(bytes), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, false, ['sign']);
  const policy = JSON.stringify({ Statement: [{ Resource: resource, Condition: { DateLessThan: { 'AWS:EpochTime': args.expiresAtEpoch } } }] });
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(policy));
  const signature = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/=/g, '_').replace(/\//g, '~');
  return resource + '?Expires=' + args.expiresAtEpoch + '&Signature=' + signature + '&Key-Pair-Id=' + encode(args.keyPairId);
}
export function signMediaReadUrl({ config, key, expiresIn = config.readTtl, directS3 = false }: ObjectRequest & { expiresIn?: number; directS3?: boolean }) {
  expiresIn = signingTtl(expiresIn, config.readTtl);
  return config.cloudFront && !directS3 ? signCloudFrontUrl({ ...config.cloudFront, key, expiresAtEpoch: Math.floor(Date.now() / 1000) + expiresIn })
    : presignS3GetUrl({ config, key, expiresIn });
}
