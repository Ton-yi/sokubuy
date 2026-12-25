/**
 * Testable HTTP handler for Supabase Edge Function `map-ai-draft`.
 * Stage 2 of AI Map Studio — verifies user JWT & team map-edit capability,
 * enforces fail-closed platform_ai_settings & team AI quota governance, and invokes
 * Gemini Vision structured JSON output to label numbered hall booth islands & wall strips.
 */

const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_CROPS = 4;
const MAX_CANDIDATES = 180;
const TOTAL_SERVER_BUDGET_MS = 52_000;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_CORNERS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
const VALID_FLOWS = new Set([
  'snake', 'parallel-down', 'parallel-up', 'clockwise', 'counterclockwise',
  'left-to-right', 'right-to-left', 'top-to-bottom', 'bottom-to-top',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

type RpcOutcome = { data: unknown; error: { code?: string; message?: string } | null };
export type MapAiSupabaseLike = {
  auth: { getUser(jwt: string): PromiseLike<{ data: { user?: { id?: string; is_anonymous?: boolean } | null } | null; error: unknown }> };
  rpc(fn: string, params?: Record<string, unknown>): PromiseLike<RpcOutcome>;
  from?(table: string): {
    select(cols: string): {
      eq(col: string, val: string): {
        in(col: string, vals: readonly string[]): {
          order(col: string, opts: { ascending: boolean }): {
            limit(n: number): PromiseLike<{ data: Array<{ id?: string }> | null; error: unknown }>;
          };
        };
      };
    };
  };
};

export type MapAiEnvLike = { get(name: string): string | undefined };

export type MapAiDraftHandlerDeps = {
  service: Pick<MapAiSupabaseLike, 'rpc'> | null;
  caller: (jwt: string) => MapAiSupabaseLike;
  env?: MapAiEnvLike;
  fetchImpl?: typeof fetch;
};

type CandidateInput = {
  id: string;
  kind: 'island' | 'wall';
  cols?: number;
  rows?: number;
  side?: string;
  norm?: { x: number; y: number; width: number; height: number };
};

type ImageInput = { label?: string; mimeType: string; dataBase64: string };

type GeminiRoute = {
  channel: 'direct' | 'tokenrouter';
  url: string;
  model: string;
  headers: Record<string, string>;
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS_HEADERS });

/** Safe await wrapper for Supabase PostgREST builders (which are PromiseLike without .catch). */
async function safeRpc(client: Pick<MapAiSupabaseLike, 'rpc'>, fn: string, params?: Record<string, unknown>): Promise<RpcOutcome> {
  try {
    return await client.rpc(fn, params);
  } catch (err) {
    return { data: null, error: { code: 'RPC_THROW', message: err instanceof Error ? err.message : 'RPC failed' } };
  }
}

async function readJsonCapped(request: Request): Promise<Record<string, unknown>> {
  const rawLen = request.headers.get('content-length');
  if (rawLen !== null) {
    const len = Number(rawLen);
    if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'Request payload exceeds 12 MiB limit.');
    }
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'invalid_request', 'Missing request body.');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new HttpError(413, 'payload_too_large', 'Request payload exceeds 12 MiB limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(combined)); }
  catch { throw new HttpError(400, 'invalid_json', 'Malformed JSON body.'); }
  if (!isRecord(parsed)) throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object.');
  return parsed;
}

function validateImage(raw: unknown, field: string): ImageInput {
  if (!isRecord(raw) || typeof raw.mimeType !== 'string' || typeof raw.dataBase64 !== 'string') {
    throw new HttpError(400, 'invalid_request', `Invalid ${field}.`);
  }
  const mimeType = raw.mimeType.trim().toLowerCase();
  if (!ALLOWED_MIMES.has(mimeType)) {
    throw new HttpError(415, 'unsupported_media_type', 'Only PNG, JPEG, and WebP images are supported.');
  }
  const dataBase64 = raw.dataBase64.replace(/\s+/g, '');
  if (!dataBase64 || dataBase64.length > 6 * 1024 * 1024 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
    throw new HttpError(400, 'invalid_request', `Invalid base64 image in ${field}.`);
  }
  const label = typeof raw.label === 'string' ? raw.label.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 40) : undefined;
  return { ...(label ? { label } : {}), mimeType, dataBase64 };
}

function validateCandidates(raw: unknown): CandidateInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CANDIDATES) {
    throw new HttpError(400, 'invalid_request', `Candidates must contain 1 to ${MAX_CANDIDATES} items.`);
  }
  const seen = new Set<string>();
  const out: CandidateInput[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string') {
      throw new HttpError(400, 'invalid_request', 'Invalid candidate entry.');
    }
    const id = item.id.trim();
    if (!/^[A-Z][0-9]{3}$/.test(id) || seen.has(id)) {
      throw new HttpError(400, 'invalid_request', 'Invalid or duplicate candidate ID.');
    }
    seen.add(id);
    out.push({
      id,
      kind: item.kind === 'wall' ? 'wall' : 'island',
      cols: typeof item.cols === 'number' ? item.cols : undefined,
      rows: typeof item.rows === 'number' ? item.rows : undefined,
      side: typeof item.side === 'string' ? item.side.slice(0, 16) : undefined,
      norm: isRecord(item.norm) ? {
        x: Number(item.norm.x ?? 0), y: Number(item.norm.y ?? 0),
        width: Number(item.norm.width ?? 0), height: Number(item.norm.height ?? 0),
      } : undefined,
    });
  }
  return out;
}

function validateHttpsBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try { parsed = new URL(rawUrl.trim()); }
  catch { throw new HttpError(503, 'misconfigured_route', 'Configured AI base URL is invalid.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new HttpError(503, 'misconfigured_route', 'AI base URL must use HTTPS without credentials.');
  }
  return parsed.href.replace(/\/+$/, '');
}

function encodeModelPath(model: string): string {
  const clean = model.trim().replace(/^models\//, '');
  if (!/^[A-Za-z0-9._:@/-]{1,120}$/.test(clean) || clean.includes('..') || clean.includes('//')) {
    throw new HttpError(503, 'misconfigured_model', 'Configured Gemini model name is invalid.');
  }
  return clean;
}

function resolveGeminiRoutes(env: MapAiEnvLike, platformSettings: Record<string, unknown>): GeminiRoute[] {
  const enabledModels = Array.isArray(platformSettings.enabledModels)
    ? platformSettings.enabledModels.filter((m): m is string => typeof m === 'string')
    : [];
  if (!enabledModels.includes('gemini')) {
    throw new HttpError(403, 'model_disabled', 'Gemini vision is disabled in platform AI settings.');
  }

  const overrides = isRecord(platformSettings.modelOverrides) && isRecord(platformSettings.modelOverrides.gemini)
    ? platformSettings.modelOverrides.gemini
    : null;
  const channelOrderByModel = isRecord(platformSettings.channelOrderByModel)
    ? platformSettings.channelOrderByModel.gemini
    : null;
  const rawOrder = Array.isArray(channelOrderByModel)
    ? channelOrderByModel
    : Array.isArray(platformSettings.defaultChannelOrder)
      ? platformSettings.defaultChannelOrder
      : ['direct', 'tokenrouter'];
  const order = rawOrder.filter((c): c is 'direct' | 'tokenrouter' => c === 'direct' || c === 'tokenrouter');
  if (!order.length) order.push('direct', 'tokenrouter');

  const routes: GeminiRoute[] = [];
  const directKey = env.get('GEMINI_API_KEY')?.trim();
  const tokenRouterKey = env.get('TOKENROUTER_API_KEY')?.trim();

  for (const ch of order) {
    if (ch === 'direct' && directKey) {
      const base = validateHttpsBaseUrl(env.get('GEMINI_BASE_URL')?.trim() || 'https://generativelanguage.googleapis.com/v1beta');
      const model = encodeModelPath(
        (typeof overrides?.directModel === 'string' && overrides.directModel.trim())
        || env.get('GEMINI_MODEL')?.trim()
        || 'gemini-3.5-flash',
      );
      routes.push({
        channel: 'direct',
        model,
        url: `${base}/models/${model}:generateContent`,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': directKey },
      });
    } else if (ch === 'tokenrouter' && tokenRouterKey) {
      const base = validateHttpsBaseUrl(
        env.get('TOKENROUTER_GEMINI_BASE_URL')?.trim()
        || env.get('TOKENROUTER_BASE_URL')?.trim()
        || 'https://api.tokenrouter.com',
      );
      const model = encodeModelPath(
        (typeof overrides?.tokenRouterModel === 'string' && overrides.tokenRouterModel.trim())
        || env.get('TOKENROUTER_GEMINI_MODEL')?.trim()
        || 'google/gemini-3.5-flash',
      );
      const apiBase = /\/v1beta$/i.test(base) ? base : `${base}/v1beta`;
      routes.push({
        channel: 'tokenrouter',
        model,
        url: `${apiBase}/models/${model}:generateContent`,
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': tokenRouterKey,
          authorization: `Bearer ${tokenRouterKey}`,
        },
      });
    }
  }
  return routes;
}

function buildVisionPrompt(candidates: readonly CandidateInput[]): string {
  const summary = candidates.map(c =>
    `${c.id} (${c.kind}${c.kind === 'island' ? `, ${c.cols ?? 2} cols x ~${c.rows ?? 10} rows` : `, ${c.side ?? 'top'} wall ~${c.rows ?? 6} cells`})`,
  ).join('\n');
  return [
    'You are reading an exhibition/doujinshi hall floor map (such as Comiket or COMITIA).',
    'Image 1 is the numbered overview showing detected candidate boxes (I001.. for booth islands, W001.. for perimeter wall strips).',
    'Subsequent labeled images are high-resolution regional crops of the same map.',
    'For every candidate ID you can clearly identify, return its block prefix using ONLY Latin letters, Hiragana, Katakana, Kanji, or Hangul with NO digits (e.g. "ア", "A", "あ", "東壁"), starting booth number, startCorner, numbering flow, split ("double" if a/b half-booths, else "single"), and splitReversed if the a-half is opposite default.',
    'If a candidate prefix is unreadable, omit it rather than guessing.',
    'Candidates:\n' + summary,
  ].join('\n\n');
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    blocks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          prefix: { type: 'STRING' },
          startNumber: { type: 'INTEGER' },
          startCorner: { type: 'STRING', enum: ['top-left', 'top-right', 'bottom-left', 'bottom-right'] },
          flow: {
            type: 'STRING',
            enum: ['snake', 'parallel-down', 'parallel-up', 'clockwise', 'counterclockwise', 'left-to-right', 'right-to-left', 'top-to-bottom', 'bottom-to-top'],
          },
          split: { type: 'STRING', enum: ['double', 'single'] },
          splitReversed: { type: 'BOOLEAN' },
          confidence: { type: 'STRING', enum: ['high', 'medium'] },
        },
        required: ['id', 'prefix'],
      },
    },
  },
  required: ['blocks'],
};

function sanitizeVisionBlocks(rawText: string, allowedIds: ReadonlySet<string>) {
  const cleanedText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleanedText);
  if (!isRecord(parsed) || !Array.isArray(parsed.blocks)) {
    throw new Error('Malformed structured JSON response.');
  }
  const seen = new Set<string>();
  const labels: Array<Record<string, unknown>> = [];
  for (const item of parsed.blocks) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.prefix !== 'string') continue;
    const id = item.id.trim();
    if (!allowedIds.has(id) || seen.has(id)) continue;
    const prefix = item.prefix.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 24);
    if (!prefix) continue;
    seen.add(id);
    const startNumber = typeof item.startNumber === 'number' && Number.isSafeInteger(item.startNumber) && item.startNumber >= 1 && item.startNumber <= 999
      ? item.startNumber : 1;
    labels.push({
      id,
      prefix,
      startNumber,
      ...(typeof item.startCorner === 'string' && VALID_CORNERS.has(item.startCorner) ? { startCorner: item.startCorner } : {}),
      ...(typeof item.flow === 'string' && VALID_FLOWS.has(item.flow) ? { flow: item.flow } : {}),
      ...(item.split === 'single' || item.split === 'double' ? { split: item.split } : {}),
      ...(typeof item.splitReversed === 'boolean' ? { splitReversed: item.splitReversed } : {}),
      confidence: item.confidence === 'high' ? 'high' : 'medium',
    });
  }
  return labels;
}

async function computeInputHash(teamId: string, overviewB64: string, candidateIds: readonly string[]): Promise<string> {
  const sample = `${teamId}:${candidateIds.join(',')}:${overviewB64.slice(0, 2048)}:${overviewB64.length}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sample));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function createMapAiDraftHandler({
  service,
  caller,
  env = { get: () => undefined },
  fetchImpl = globalThis.fetch,
}: MapAiDraftHandlerDeps) {
  return async function handle(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed', message: 'Use POST.' }, 405);

    let reservationId: string | null = null;
    let providerBilled = false;
    try {
      if (!service) throw new HttpError(503, 'unavailable', 'AI map studio service is unavailable.');

      const authHeader = request.headers.get('authorization') ?? '';
      const jwt = /^Bearer\s+(\S+)$/i.exec(authHeader)?.[1];
      if (!jwt) throw new HttpError(401, 'unauthorized', 'Authentication required.');

      const callerClient = caller(jwt);
      const { data: userData, error: userErr } = await callerClient.auth.getUser(jwt);
      const user = userData?.user;
      if (userErr || !user?.id || user.is_anonymous === true) {
        throw new HttpError(401, 'unauthorized', 'Valid signed-in account required.');
      }

      const body = await readJsonCapped(request);
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      if (!UUID_RE.test(teamId)) throw new HttpError(400, 'invalid_request', 'Valid teamId is required.');

      let eventId: string | null = null;
      if (body.eventId !== undefined && body.eventId !== null && body.eventId !== '') {
        if (typeof body.eventId !== 'string' || !UUID_RE.test(body.eventId.trim())) {
          throw new HttpError(400, 'invalid_request', 'Invalid eventId.');
        }
        eventId = body.eventId.trim();
      }

      const overviewImage = validateImage(body.overviewImage, 'overviewImage');
      const rawCrops = Array.isArray(body.crops) ? body.crops.slice(0, MAX_CROPS) : [];
      const crops = rawCrops.map((crop, idx) => validateImage(crop, `crops[${idx}]`));
      const candidates = validateCandidates(body.candidates);

      // Verify caller holds map template editing capability on target team
      const { data: caps, error: capsErr } = await safeRpc(callerClient, 'get_map_asset_capabilities', {
        p_team_id: teamId,
        p_event_id: eventId,
      });
      if (capsErr || !isRecord(caps) || caps.canEditTemplates !== true) {
        throw new HttpError(403, 'forbidden', 'Team map editing permission is required.');
      }

      // Fail-closed platform AI settings check
      const { data: settingsData, error: settingsErr } = await safeRpc(service, 'tweet_ai_get_platform_settings');
      if (settingsErr || !isRecord(settingsData)) {
        throw new HttpError(503, 'unavailable', 'Platform AI settings are unavailable.');
      }

      // Resolve an active event for team-level quota governance when eventId wasn't explicitly supplied
      let quotaEventId = eventId;
      if (!quotaEventId && callerClient.from) {
        try {
          const evRes = await callerClient.from('events').select('id').eq('team_id', teamId)
            .in('status', ['draft', 'prepared', 'active']).order('created_at', { ascending: false }).limit(1);
          const candidateEv = evRes.data?.[0]?.id;
          if (typeof candidateEv === 'string' && UUID_RE.test(candidateEv)) quotaEventId = candidateEv;
        } catch { /* fall through */ }
      }

      if (quotaEventId) {
        const { data: ctxData, error: ctxErr } = await safeRpc(service, 'tweet_ai_resolve_context', {
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
          p_team_id: teamId,
          p_event_id: quotaEventId,
          p_portal_token: null,
        });
        if (ctxErr || !isRecord(ctxData)) {
          throw new HttpError(503, 'unavailable', 'Team AI governance context is unavailable.');
        }
        if (ctxData.canUseAi !== true || ctxData.allowVision !== true) {
          throw new HttpError(403, 'policy_disabled', 'AI vision is disabled by team or platform policy.');
        }
        const inputHash = await computeInputHash(teamId, overviewImage.dataBase64, candidates.map(c => c.id));
        const { data: resv, error: resvErr } = await safeRpc(service, 'tweet_ai_reserve_quota', {
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
          p_team_id: teamId,
          p_event_id: quotaEventId,
          p_portal_token: null,
          p_model: 'gemini',
          p_has_vision: true,
          p_input_hash: inputHash,
        });
        if (resvErr) {
          if (resvErr.code === '23514') {
            throw new HttpError(429, 'quota_exceeded', 'Team AI quota exceeded.');
          }
          if (resvErr.code === '42501') {
            throw new HttpError(403, 'policy_disabled', 'AI vision is disabled by policy.');
          }
          throw new HttpError(503, 'unavailable', 'Unable to reserve team AI quota.');
        }
        if (!isRecord(resv) || typeof resv.reservationId !== 'string') {
          throw new HttpError(503, 'unavailable', 'Invalid quota reservation response.');
        }
        reservationId = resv.reservationId;
      }

      const routes = resolveGeminiRoutes(env, settingsData);
      if (!routes.length) {
        throw new HttpError(503, 'ai_unavailable', 'Gemini vision channel is not configured.');
      }

      const parts: Array<Record<string, unknown>> = [
        { text: buildVisionPrompt(candidates) },
        { text: 'Overview image (numbered candidate boxes):' },
        { inlineData: { mimeType: overviewImage.mimeType, data: overviewImage.dataBase64 } },
        ...crops.flatMap((crop, i) => [
          { text: `High-resolution regional crop (${crop.label ?? `region_${i + 1}`}):` },
          { inlineData: { mimeType: crop.mimeType, data: crop.dataBase64 } },
        ]),
      ];
      const maxOutputTokens = Math.min(16384, Math.max(4096, candidates.length * 90));
      const geminiPayload = JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      });

      const allowedIds = new Set(candidates.map(c => c.id));
      const deadlineAt = Date.now() + TOTAL_SERVER_BUDGET_MS;
      let parsedLabels: Array<Record<string, unknown>> | null = null;
      let usedModel = '';
      let usedChannel = '';

      for (const route of routes) {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs < 3000) break;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(remainingMs, 35_000));
        try {
          const response = await fetchImpl(route.url, {
            method: 'POST',
            headers: route.headers,
            body: geminiPayload,
            redirect: 'error',
            signal: controller.signal,
          });
          if (!response.ok) {
            console.error(`map-ai-draft upstream ${route.channel} status=${response.status}`);
            continue;
          }
          providerBilled = true;
          const json = await response.json();
          const candidate0 = isRecord(json) && Array.isArray(json.candidates) && isRecord(json.candidates[0])
            ? json.candidates[0] : null;
          const text = candidate0 && isRecord(candidate0.content)
            && Array.isArray(candidate0.content.parts)
            && isRecord(candidate0.content.parts[0])
            && typeof candidate0.content.parts[0].text === 'string'
            ? candidate0.content.parts[0].text
            : '';
          if (!text) continue;
          parsedLabels = sanitizeVisionBlocks(text, allowedIds);
          usedModel = route.model;
          usedChannel = route.channel;
          break;
        } catch (err) {
          console.error(`map-ai-draft route ${route.channel} failed:`, err instanceof Error ? err.name : 'unknown');
        } finally {
          clearTimeout(timer);
        }
      }

      if (!parsedLabels) {
        throw new HttpError(502, 'provider_failed', 'Gemini vision request failed.');
      }

      if (reservationId) {
        const resId = reservationId;
        reservationId = null;
        await safeRpc(service, 'tweet_ai_finalize_quota', { p_reservation_id: resId });
      }
      return reply({ labels: parsedLabels, modelUsed: usedModel, channelUsed: usedChannel, degraded: false });
    } catch (failure) {
      if (service && reservationId) {
        const resId = reservationId;
        reservationId = null;
        // Finalize if upstream billed a response; refund only when no upstream call succeeded.
        await safeRpc(service, providerBilled ? 'tweet_ai_finalize_quota' : 'tweet_ai_refund_quota', { p_reservation_id: resId });
      }
      if (failure instanceof HttpError) {
        return reply({ error: failure.code, message: failure.message }, failure.status);
      }
      return reply({ error: 'internal_error', message: 'Unable to analyze hall map.' }, 500);
    }
  };
}
