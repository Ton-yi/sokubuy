export const TWEET_AI_MODELS = ['agnes', 'gemini', 'openai', 'kimi'] as const;

export type TweetAiModelId = (typeof TWEET_AI_MODELS)[number];

export type TweetAiCropBox = {
  imageIndex: number;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
};

export type TweetAiParsedProduct = {
  name: string;
  referenceUnitPriceMinor: number | null;
  purchaseLimitText: string | null;
  selected: boolean;
  quantity: number;
  cropBox: TweetAiCropBox | null;
};

export type TweetAiParsedDraft = {
  eventDay: string | null;
  hallId: string | null;
  hallName: string | null;
  boothCode: string | null;
  circleName: string | null;
  boothNotice: string | null;
  products: TweetAiParsedProduct[];
};

export type TweetAiProviderEnv = {
  get(name: string): string | undefined;
};

export type TweetAiProviderSpec = {
  id: TweetAiModelId;
  label: string;
  apiKeyEnv: string;
  baseUrlEnv: string;
  defaultBaseUrl: string;
  modelEnv: string;
  defaultModel: string;
  format: 'openai_compat' | 'gemini_rest';
  supportsVision: boolean;
};

export type TweetAiHallContext = {
  id: string;
  name: string;
  venueName?: string | null;
  day?: string | null;
  numbering?: unknown;
  prefixes?: readonly string[];
};

export type TweetAiPromptImage = {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
};

export type CallTweetAiProviderOptions = {
  modelId: TweetAiModelId;
  env: TweetAiProviderEnv;
  eventName?: string | null;
  days?: readonly string[];
  halls?: readonly TweetAiHallContext[];
  tweetUrl?: string | null;
  tweetAuthorName?: string | null;
  tweetAuthorHandle?: string | null;
  tweetText?: string | null;
  manualText?: string | null;
  userPurchaseNote?: string | null;
  images?: readonly TweetAiPromptImage[];
  includeVision?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export const TWEET_AI_PROVIDER_REGISTRY: Readonly<Record<TweetAiModelId, TweetAiProviderSpec>> = Object.freeze({
  agnes: {
    id: 'agnes',
    label: 'Agnes AI',
    apiKeyEnv: 'AGNES_API_KEY',
    baseUrlEnv: 'AGNES_BASE_URL',
    defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
    modelEnv: 'AGNES_MODEL',
    defaultModel: 'agnes-ai',
    format: 'openai_compat',
    supportsVision: true,
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini Flash',
    apiKeyEnv: 'GEMINI_API_KEY',
    baseUrlEnv: 'GEMINI_BASE_URL',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelEnv: 'GEMINI_MODEL',
    defaultModel: 'gemini-2.5-flash',
    format: 'gemini_rest',
    supportsVision: true,
  },
  openai: {
    id: 'openai',
    label: 'GPT-4.1 mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    defaultBaseUrl: 'https://api.openai.com/v1',
    modelEnv: 'OPENAI_MODEL',
    defaultModel: 'gpt-4.1-mini',
    format: 'openai_compat',
    supportsVision: true,
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi Vision',
    apiKeyEnv: 'KIMI_API_KEY',
    baseUrlEnv: 'KIMI_BASE_URL',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    modelEnv: 'KIMI_MODEL',
    defaultModel: 'kimi-k2.5',
    format: 'openai_compat',
    supportsVision: true,
  },
});

const ISO_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MAX_PRODUCTS = 50;
const MIN_CROP_SPAN = 10;
const DEFAULT_PROVIDER_TIMEOUT_MS = 45_000;
const MAX_PROVIDER_RESPONSE_BYTES = 4 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTweetAiModelId(value: unknown): value is TweetAiModelId {
  return typeof value === 'string' && (TWEET_AI_MODELS as readonly string[]).includes(value);
}

export function getConfiguredTweetAiProviders(
  env: TweetAiProviderEnv,
): Array<{ id: TweetAiModelId; label: string; supportsVision: boolean }> {
  const configured: Array<{ id: TweetAiModelId; label: string; supportsVision: boolean }> = [];
  for (const id of TWEET_AI_MODELS) {
    const spec = TWEET_AI_PROVIDER_REGISTRY[id];
    const key = env.get(spec.apiKeyEnv)?.trim() ?? '';
    if (key.length > 0) {
      configured.push({
        id: spec.id,
        label: spec.label,
        supportsVision: spec.supportsVision,
      });
    }
  }
  return configured;
}

function cleanBoundedString(value: unknown, maxLength: number, multiline = false): string | null {
  if (typeof value !== 'string') return null;
  const normalized = multiline
    ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
    : value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!normalized) return null;
  return normalized.length > maxLength ? normalized.slice(0, maxLength) : normalized;
}

function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year
    && probe.getUTCMonth() + 1 === month
    && probe.getUTCDate() === day
  );
}

function clampCoord(value: number): number {
  return Math.min(1000, Math.max(0, Math.round(value)));
}

function normalizeCropBox(raw: unknown, imageCount: number): TweetAiCropBox | null {
  if (imageCount <= 0 || !isRecord(raw)) return null;
  const { imageIndex, ymin, xmin, ymax, xmax } = raw;
  if (typeof imageIndex !== 'number' || !Number.isInteger(imageIndex) || imageIndex < 0 || imageIndex >= imageCount) {
    return null;
  }
  if (
    typeof ymin !== 'number' || !Number.isFinite(ymin)
    || typeof xmin !== 'number' || !Number.isFinite(xmin)
    || typeof ymax !== 'number' || !Number.isFinite(ymax)
    || typeof xmax !== 'number' || !Number.isFinite(xmax)
  ) {
    return null;
  }
  const cYmin = clampCoord(ymin);
  const cXmin = clampCoord(xmin);
  const cYmax = clampCoord(ymax);
  const cXmax = clampCoord(xmax);
  if (cYmax <= cYmin || cXmax <= cXmin) return null;
  if (cYmax - cYmin < MIN_CROP_SPAN || cXmax - cXmin < MIN_CROP_SPAN) return null;
  return {
    imageIndex,
    ymin: cYmin,
    xmin: cXmin,
    ymax: cYmax,
    xmax: cXmax,
  };
}

export function normalizeParsedDraft(
  raw: unknown,
  options: {
    imageCount: number;
    hasUserPurchaseNote: boolean;
    validHallIds?: readonly string[];
    validDays?: readonly string[];
  },
): TweetAiParsedDraft {
  const safeImageCount = Number.isFinite(options.imageCount) ? Math.max(0, Math.floor(options.imageCount)) : 0;
  const validDaySet = options.validDays ? new Set(options.validDays) : null;
  const validHallIdSet = options.validHallIds ? new Set(options.validHallIds) : null;

  if (!isRecord(raw)) {
    return {
      eventDay: null,
      hallId: null,
      hallName: null,
      boothCode: null,
      circleName: null,
      boothNotice: null,
      products: [],
    };
  }

  let eventDay = cleanBoundedString(raw.eventDay, 16);
  if (eventDay && (!isValidIsoDate(eventDay) || (validDaySet && !validDaySet.has(eventDay)))) {
    eventDay = null;
  }

  let hallId = cleanBoundedString(raw.hallId, 64);
  if (hallId && validHallIdSet && !validHallIdSet.has(hallId)) {
    hallId = null;
  }

  const hallName = cleanBoundedString(raw.hallName, 120);
  const boothCode = cleanBoundedString(raw.boothCode, 64);
  const circleName = cleanBoundedString(raw.circleName, 200);
  const boothNotice = cleanBoundedString(raw.boothNotice, 500, true);

  const products: TweetAiParsedProduct[] = [];
  if (Array.isArray(raw.products)) {
    for (const entry of raw.products) {
      if (products.length >= MAX_PRODUCTS) break;
      if (!isRecord(entry)) continue;
      const name = cleanBoundedString(entry.name, 300);
      if (!name) continue;

      let referenceUnitPriceMinor: number | null = null;
      if (
        typeof entry.referenceUnitPriceMinor === 'number'
        && Number.isSafeInteger(entry.referenceUnitPriceMinor)
        && entry.referenceUnitPriceMinor >= 0
      ) {
        referenceUnitPriceMinor = entry.referenceUnitPriceMinor;
      }

      const purchaseLimitText = cleanBoundedString(entry.purchaseLimitText, 200);
      const selected = typeof entry.selected === 'boolean'
        ? entry.selected
        : !options.hasUserPurchaseNote;

      let quantity = 1;
      if (typeof entry.quantity === 'number' && Number.isFinite(entry.quantity)) {
        quantity = Math.min(999, Math.max(1, Math.round(entry.quantity)));
      }

      const cropBox = normalizeCropBox(entry.cropBox, safeImageCount);

      products.push({
        name,
        referenceUnitPriceMinor,
        purchaseLimitText,
        selected,
        quantity,
        cropBox,
      });
    }
  }

  return {
    eventDay,
    hallId,
    hallName,
    boothCode,
    circleName,
    boothNotice,
    products,
  };
}

export function extractJsonFromLlmText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('AI provider returned empty output.');

  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fence / brace extraction.
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // Fall through to brace slice extraction.
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      // Fall through to throw below.
    }
  }

  throw new Error('AI provider returned invalid JSON.');
}

export function buildTweetAiSystemPrompt(): string {
  return [
    'You are a precision structured data extractor for Japanese doujin / comic convention circle menus (お品書き / 品书) and booth announcement tweets.',
    'Always return a single valid JSON object matching the exact schema below. Do not include markdown fences or explanatory prose.',
    '',
    'Output JSON schema:',
    '{',
    '  "eventDay": "YYYY-MM-DD from the provided event days, or null",',
    '  "hallId": "exact hall id string from the provided event halls list, or null",',
    '  "hallName": "matched hall display name, or null",',
    '  "boothCode": "booth code preserving joined booth suffixes like シ01ab or A-01ab, or null",',
    '  "circleName": "cleaned circle or creator name without booth code or event hashtag noise, or null",',
    '  "boothNotice": "booth-wide notices such as payment methods, queue instructions, or general limits, or null",',
    '  "products": [',
    '    {',
    '      "name": "product item title (non-empty string)",',
    '      "referenceUnitPriceMinor": 1500,',
    '      "purchaseLimitText": "per-item purchase limit text such as 1会計2点まで, or null",',
    '      "selected": true,',
    '      "quantity": 1,',
    '      "cropBox": { "imageIndex": 0, "ymin": 120, "xmin": 80, "ymax": 460, "xmax": 420 }',
    '    }',
    '  ]',
    '}',
    '',
    'Strict domain rules:',
    '1. Booth & Hall matching: Match eventDay strictly against event.days and hallId strictly against event.halls using hall name, day, numbering format, and prefixes. Preserve joined booth codes (e.g. シ01ab, A-01ab) completely.',
    '2. Prices vs Purchase Limits: referenceUnitPriceMinor is an integer unit price (e.g. 800 for 800円 / ¥800, 0 for 無料配布) or null when unknown. Put per-item purchase limits (e.g. 1会計2点まで, お一人様1限, 限购2个) ONLY in purchaseLimitText. NEVER treat a purchase limit as a price and NEVER invent a maximum unit price.',
    '3. User Purchase Note fusion:',
    '   - When userPurchaseNote is provided: still extract ALL catalog products into products[], set selected=true and the exact requested integer quantity (1..999) ONLY for products requested by userPurchaseNote, and set selected=false and quantity=1 for all unrequested catalog products.',
    '   - When userPurchaseNote is absent: set selected=true and quantity=1 for extracted products.',
    '4. Product cropBox (0..1000 normalized coordinates):',
    '   - Attached catalog images are indexed 0, 1, 2, ... in order.',
    '   - For each product that has an illustration or photo in the attached catalog images, provide cropBox as { imageIndex, ymin, xmin, ymax, xmax } with integers in 0..1000 tightly framing that single product visual.',
    '   - For text-only items or when no images are attached, set cropBox to null. NEVER return the entire catalog image as an individual product cropBox.',
  ].join('\n');
}

export function buildTweetAiUserPrompt(options: CallTweetAiProviderOptions, activeImageCount: number): string {
  const contextPayload = {
    event: {
      name: options.eventName ?? null,
      days: options.days ?? [],
      halls: (options.halls ?? []).map((hall) => ({
        id: hall.id,
        name: hall.name,
        venueName: hall.venueName ?? null,
        day: hall.day ?? null,
        numbering: hall.numbering ?? null,
        prefixes: hall.prefixes ?? [],
      })),
    },
    tweet: {
      url: options.tweetUrl ?? null,
      authorName: options.tweetAuthorName ?? null,
      authorHandle: options.tweetAuthorHandle ?? null,
      text: options.tweetText ?? null,
    },
    manualText: options.manualText?.trim() || null,
    userPurchaseNote: options.userPurchaseNote?.trim() || null,
    attachedImageCount: activeImageCount,
  };

  return [
    'Extract the booth location, circle metadata, and complete product list from the context and attached catalog images below.',
    'Return ONLY a valid JSON object matching the schema.',
    '',
    JSON.stringify(contextPayload, null, 2),
  ].join('\n');
}

function validateProviderBaseUrl(rawBaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl.trim());
  } catch {
    throw new Error('Invalid AI provider base URL.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('AI provider base URL must use HTTPS.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('AI provider base URL must not contain credentials.');
  }
  return parsed.href.replace(/\/+$/, '');
}

async function readProviderJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (text.length > MAX_PROVIDER_RESPONSE_BYTES) throw new Error('AI provider response exceeded size limit.');
    return JSON.parse(text);
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > MAX_PROVIDER_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error('AI provider response exceeded size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
}

function extractOpenAiContentText(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new Error('AI provider returned no completion choices.');
  }
  const choice = payload.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new Error('AI provider returned malformed completion choice.');
  }
  const content = choice.message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (isRecord(block) && typeof block.text === 'string') {
        parts.push(block.text);
      }
    }
    if (parts.length > 0) return parts.join('\n');
  }
  throw new Error('AI provider returned empty completion content.');
}

function extractGeminiContentText(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.candidates) || payload.candidates.length === 0) {
    throw new Error('Gemini provider returned no candidates.');
  }
  const candidate = payload.candidates[0];
  if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) {
    throw new Error('Gemini provider returned malformed candidate.');
  }
  const texts: string[] = [];
  for (const part of candidate.content.parts) {
    if (isRecord(part) && typeof part.text === 'string' && part.thought !== true) {
      texts.push(part.text);
    }
  }
  if (texts.length === 0) {
    throw new Error('Gemini provider returned empty content.');
  }
  return texts.join('\n');
}

export async function callTweetAiProvider(options: CallTweetAiProviderOptions): Promise<TweetAiParsedDraft> {
  const spec = TWEET_AI_PROVIDER_REGISTRY[options.modelId];
  if (!spec) {
    throw new Error('Unsupported AI model.');
  }

  const apiKey = options.env.get(spec.apiKeyEnv)?.trim() ?? '';
  if (!apiKey) {
    throw new Error('AI provider is not configured.');
  }

  const baseUrl = validateProviderBaseUrl(options.env.get(spec.baseUrlEnv)?.trim() || spec.defaultBaseUrl);
  const model = options.env.get(spec.modelEnv)?.trim() || spec.defaultModel;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const includeVision = options.includeVision ?? true;
  const activeImages = includeVision && Array.isArray(options.images) ? options.images.slice(0, 4) : [];

  const systemPrompt = buildTweetAiSystemPrompt();
  const userPrompt = buildTweetAiUserPrompt(options, activeImages.length);

  let rawContentText: string;

  if (spec.format === 'gemini_rest') {
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const parts: Array<Record<string, unknown>> = [{ text: userPrompt }];
    for (const img of activeImages) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.dataBase64,
        },
      });
    }

    const response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`AI provider ${spec.id} failed with HTTP ${response.status}.`);
    }

    const payload = await readProviderJson(response);
    rawContentText = extractGeminiContentText(payload);
  } else {
    const endpoint = `${baseUrl}/chat/completions`;
    const userContent = activeImages.length > 0
      ? [
        { type: 'text', text: userPrompt },
        ...activeImages.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
        })),
      ]
      : userPrompt;

    const requestBody: Record<string, unknown> = {
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    };
    if (spec.id !== 'kimi') {
      requestBody.temperature = 0.1;
    }

    const response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`AI provider ${spec.id} failed with HTTP ${response.status}.`);
    }

    const payload = await readProviderJson(response);
    rawContentText = extractOpenAiContentText(payload);
  }

  const parsedJson = extractJsonFromLlmText(rawContentText);
  if (!isRecord(parsedJson) || !Array.isArray(parsedJson.products)) {
    throw new Error(`AI provider ${spec.id} returned a malformed draft payload.`);
  }
  const validHallIds = options.halls ? options.halls.map((h) => h.id) : undefined;
  const validDays = options.days ? [...options.days] : undefined;

  return normalizeParsedDraft(parsedJson, {
    imageCount: activeImages.length,
    hasUserPurchaseNote: Boolean(options.userPurchaseNote?.trim()),
    validHallIds,
    validDays,
  });
}
