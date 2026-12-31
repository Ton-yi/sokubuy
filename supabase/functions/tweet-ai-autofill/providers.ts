export const TWEET_AI_MODELS = ['agnes', 'gemini', 'openai', 'kimi'] as const;

export type TweetAiModelId = (typeof TWEET_AI_MODELS)[number];

export const PLATFORM_AI_FEATURES = [
  'copilot',
  'tweet_ai_autofill',
  'catalog_finder_vision',
  'catalog_finder_grounding',
  'map_ai_draft',
] as const;

export type PlatformAiFeatureId = (typeof PLATFORM_AI_FEATURES)[number];

export const DEFAULT_GEMINI_GROUNDING_MODEL = 'gemini-2.5-flash';

export type PlatformAiFeatureOverride = {
  modelId?: TweetAiModelId;
  channelOrder?: TweetAiUpstreamChannel[];
  directModel?: string;
  tokenRouterModel?: string;
};

export type ResolvedPlatformFeatureConfig = {
  featureId: PlatformAiFeatureId;
  modelId: TweetAiModelId;
  enabled: boolean;
  effectiveChannelOrder: TweetAiUpstreamChannel[];
  routes: ResolvedTweetAiProviderRoute[];
};

export type PlatformFeatureReadiness = {
  id: PlatformAiFeatureId;
  modelId: TweetAiModelId;
  enabled: boolean;
  effectiveChannelOrder: TweetAiUpstreamChannel[];
  activeChannel: TweetAiUpstreamChannel | null;
  effectiveDirectModel: string | null;
  effectiveTokenRouterModel: string | null;
  overridden: boolean;
};

export const TWEET_AI_UPSTREAM_CHANNELS = ['direct', 'tokenrouter'] as const;

export type TweetAiUpstreamChannel = (typeof TWEET_AI_UPSTREAM_CHANNELS)[number];

export const DEFAULT_TWEET_AI_CHANNEL_ORDER: readonly TweetAiUpstreamChannel[] = Object.freeze([
  'direct',
  'tokenrouter',
]);

export const TOKENROUTER_API_KEY_ENV = 'TOKENROUTER_API_KEY';
export const TOKENROUTER_BASE_URL_ENV = 'TOKENROUTER_BASE_URL';
export const DEFAULT_TOKENROUTER_BASE_URL = 'https://api.tokenrouter.com';
export const TWEET_AI_PROVIDER_ORDER_ENV = 'TWEET_AI_PROVIDER_ORDER';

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

export type TweetAiTokenRouterSpec = {
  modelEnv: string;
  baseUrlEnv: string;
  defaultModel: string;
  format: 'openai_compat' | 'gemini_rest';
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
  channelOrderEnv: string;
  tokenRouter: TweetAiTokenRouterSpec | null;
};

export type TweetAiRouteFailureStage =
  | 'http'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'invalid_json'
  | 'malformed_draft'
  | 'unknown';

export type TweetAiRouteDiagnostic = {
  channel: TweetAiUpstreamChannel;
  stage: TweetAiRouteFailureStage;
  httpStatus?: number;
  errorCode?: string;
};

export class TweetAiProviderError extends Error {
  readonly diagnostics: readonly TweetAiRouteDiagnostic[];

  constructor(message: string, diagnostics: readonly TweetAiRouteDiagnostic[]) {
    super(message);
    this.name = 'TweetAiProviderError';
    this.diagnostics = Object.freeze(diagnostics.map((d) => Object.freeze({ ...d })));
  }
}

export type ResolvedTweetAiProviderRoute = {
  channel: TweetAiUpstreamChannel;
  format: 'openai_compat' | 'gemini_rest';
  baseUrl: string;
  model: string;
  fallbackModel?: string;
  apiKey: string;
  authMode: 'bearer' | 'x-goog-api-key' | 'gemini_and_bearer';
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

export type PlatformAiModelOverride = {
  directModel?: string;
  tokenRouterModel?: string;
};

export type PlatformAiSettings = {
  inheritsEnvironmentChannelOrder: boolean;
  modelOrder: TweetAiModelId[];
  enabledModels: TweetAiModelId[];
  defaultChannelOrder: TweetAiUpstreamChannel[];
  channelOrderByModel: Partial<Record<TweetAiModelId, TweetAiUpstreamChannel[]>>;
  modelOverrides: Partial<Record<TweetAiModelId, PlatformAiModelOverride>>;
  featureOverrides: Partial<Record<PlatformAiFeatureId, PlatformAiFeatureOverride>>;
  version: number;
  updatedAt: string | null;
  updatedBy?: string | null;
};

export type TweetAiChannelReadiness = {
  supported: boolean;
  keyConfigured: boolean;
  routeValid: boolean;
  effectiveModel: string | null;
  defaultModel: string | null;
};

export type TweetAiSlotReadiness = {
  id: TweetAiModelId;
  label: string;
  supportsVision: boolean;
  enabled: boolean;
  effectiveChannelOrder: TweetAiUpstreamChannel[];
  activeChannel: TweetAiUpstreamChannel | null;
  direct: TweetAiChannelReadiness;
  tokenrouter: TweetAiChannelReadiness;
};

export type TweetAiPlatformChannelStatus = {
  tokenRouterKeyConfigured: boolean;
  slots: TweetAiSlotReadiness[];
  features: PlatformFeatureReadiness[];
};

export const DEFAULT_PLATFORM_AI_SETTINGS: PlatformAiSettings = Object.freeze({
  inheritsEnvironmentChannelOrder: true,
  modelOrder: [...TWEET_AI_MODELS],
  enabledModels: [...TWEET_AI_MODELS],
  defaultChannelOrder: [...DEFAULT_TWEET_AI_CHANNEL_ORDER],
  channelOrderByModel: Object.freeze({}),
  modelOverrides: Object.freeze({}),
  featureOverrides: Object.freeze({}),
  version: 1,
  updatedAt: null,
  updatedBy: null,
});

export type CallTweetAiProviderOptions = {
  onFallback?: () => void;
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
  channelOrder?: readonly TweetAiUpstreamChannel[];
  platformSettings?: PlatformAiSettings | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export const TWEET_AI_PROVIDER_REGISTRY: Readonly<Record<TweetAiModelId, TweetAiProviderSpec>> = Object.freeze({
  agnes: {
    id: 'agnes',
    label: 'Agnes AI',
    apiKeyEnv: 'AGNES_API_KEY',
    baseUrlEnv: 'AGNES_BASE_URL',
    defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
    modelEnv: 'AGNES_MODEL',
    defaultModel: 'agnes-2.5-flash',
    format: 'openai_compat',
    supportsVision: true,
    channelOrderEnv: 'AGNES_PROVIDER_ORDER',
    tokenRouter: null,
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini Flash',
    apiKeyEnv: 'GEMINI_API_KEY',
    baseUrlEnv: 'GEMINI_BASE_URL',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelEnv: 'GEMINI_MODEL',
    defaultModel: 'gemini-3.5-flash',
    format: 'gemini_rest',
    supportsVision: true,
    channelOrderEnv: 'GEMINI_PROVIDER_ORDER',
    tokenRouter: {
      modelEnv: 'TOKENROUTER_GEMINI_MODEL',
      baseUrlEnv: 'TOKENROUTER_GEMINI_BASE_URL',
      defaultModel: 'google/gemini-3.5-flash',
      format: 'gemini_rest',
    },
  },
  openai: {
    id: 'openai',
    label: 'GPT mini',
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    defaultBaseUrl: 'https://api.openai.com/v1',
    modelEnv: 'OPENAI_MODEL',
    defaultModel: 'gpt-4.1-mini',
    format: 'openai_compat',
    supportsVision: true,
    channelOrderEnv: 'OPENAI_PROVIDER_ORDER',
    tokenRouter: {
      modelEnv: 'TOKENROUTER_OPENAI_MODEL',
      baseUrlEnv: 'TOKENROUTER_OPENAI_BASE_URL',
      defaultModel: 'openai/gpt-5.4-mini',
      format: 'openai_compat',
    },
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
    channelOrderEnv: 'KIMI_PROVIDER_ORDER',
    tokenRouter: {
      modelEnv: 'TOKENROUTER_KIMI_MODEL',
      baseUrlEnv: 'TOKENROUTER_KIMI_BASE_URL',
      defaultModel: 'moonshotai/kimi-k2.5',
      format: 'openai_compat',
    },
  },
});

const ISO_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MAX_PRODUCTS = 50;
const MIN_CROP_SPAN = 10;
const DEFAULT_PROVIDER_TIMEOUT_MS = 45_000;
const PRIMARY_ROUTE_MAX_TIMEOUT_MS = 14_000;
const BACKUP_ROUTE_RESERVE_MS = 10_000;
const TWEET_AUTOFILL_MAX_OUTPUT_TOKENS = 2048;
export const DEFAULT_TWEET_AUTOFILL_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_TWEET_AUTOFILL_TOKENROUTER_GEMINI_MODEL = 'google/gemini-2.5-flash';
export const DEFAULT_COPILOT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_COPILOT_TOKENROUTER_GEMINI_MODEL = 'google/gemini-2.5-flash';
const GEMINI_25_THINKING_BUDGET_TOKENS = 1024;
const GEMINI_3_THINKING_LEVEL = 'LOW';
const MAX_PROVIDER_RESPONSE_BYTES = 4 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTweetAiModelId(value: unknown): value is TweetAiModelId {
  return typeof value === 'string' && (TWEET_AI_MODELS as readonly string[]).includes(value);
}

export function isTweetAiUpstreamChannel(value: unknown): value is TweetAiUpstreamChannel {
  return typeof value === 'string' && (TWEET_AI_UPSTREAM_CHANNELS as readonly string[]).includes(value);
}

export function parseTweetAiChannelOrder(
  raw: string | readonly TweetAiUpstreamChannel[] | null | undefined,
): TweetAiUpstreamChannel[] | null {
  if (!raw) return null;
  const items = typeof raw === 'string'
    ? raw.split(/[\s,;]+/)
    : Array.from(raw);
  const resolved: TweetAiUpstreamChannel[] = [];
  for (const item of items) {
    const normalized = typeof item === 'string' ? item.trim().toLowerCase() : '';
    if (isTweetAiUpstreamChannel(normalized) && !resolved.includes(normalized)) {
      resolved.push(normalized);
    }
  }
  return resolved.length > 0 ? resolved : null;
}

export function resolveTweetAiChannelOrder(
  modelId: TweetAiModelId,
  env: TweetAiProviderEnv,
  overrideOrder?: readonly TweetAiUpstreamChannel[],
): TweetAiUpstreamChannel[] {
  const spec = TWEET_AI_PROVIDER_REGISTRY[modelId];
  return (
    parseTweetAiChannelOrder(overrideOrder)
    ?? (spec ? parseTweetAiChannelOrder(env.get(spec.channelOrderEnv)) : null)
    ?? parseTweetAiChannelOrder(env.get(TWEET_AI_PROVIDER_ORDER_ENV))
    ?? [...DEFAULT_TWEET_AI_CHANNEL_ORDER]
  );
}

export function encodeGeminiModelPath(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) {
    throw new Error('Invalid Gemini model identifier.');
  }
  const rawSegments = trimmed.split('/');
  if (rawSegments.some((segment) => segment.trim().length === 0)) {
    throw new Error('Invalid Gemini model identifier.');
  }
  const encoded: string[] = [];
  for (const rawSegment of rawSegments) {
    const segment = rawSegment.trim();
    if (segment === '.' || segment === '..') {
      throw new Error('Invalid Gemini model identifier.');
    }
    encoded.push(encodeURIComponent(segment));
  }
  return encoded.join('/');
}

function normalizeTokenRouterBaseUrl(
  rawBaseUrl: string,
  format: 'openai_compat' | 'gemini_rest',
): string {
  const validated = validateProviderBaseUrl(rawBaseUrl);
  const root = validated.replace(/\/(?:v1beta|v1)$/i, '');
  return format === 'gemini_rest' ? `${root}/v1beta` : `${root}/v1`;
}

const MODEL_OVERRIDE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/;

function sanitizePlatformModelOverrideName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120 || !MODEL_OVERRIDE_NAME_RE.test(trimmed)) return undefined;
  if (trimmed.includes('//') || trimmed.endsWith('/')) return undefined;
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return undefined;
  return trimmed;
}

export function normalizePlatformAiSettings(raw: unknown): PlatformAiSettings {
  const rec = isRecord(raw) ? raw : null;

  const modelOrder: TweetAiModelId[] = [];
  if (rec && Array.isArray(rec.modelOrder)) {
    for (const item of rec.modelOrder) {
      if (isTweetAiModelId(item) && !modelOrder.includes(item)) {
        modelOrder.push(item);
      }
    }
  }
  for (const id of TWEET_AI_MODELS) {
    if (!modelOrder.includes(id)) modelOrder.push(id);
  }

  let enabledModels: TweetAiModelId[];
  if (rec && Array.isArray(rec.enabledModels)) {
    const enabledSet = new Set<TweetAiModelId>();
    for (const item of rec.enabledModels) {
      if (isTweetAiModelId(item)) enabledSet.add(item);
    }
    enabledModels = modelOrder.filter((id) => enabledSet.has(id));
  } else {
    enabledModels = [...modelOrder];
  }

  const rawDefaultOrder = rec && (typeof rec.defaultChannelOrder === 'string' || Array.isArray(rec.defaultChannelOrder))
    ? (rec.defaultChannelOrder as string | readonly TweetAiUpstreamChannel[])
    : null;
  const defaultChannelOrder = parseTweetAiChannelOrder(rawDefaultOrder) ?? [...DEFAULT_TWEET_AI_CHANNEL_ORDER];

  const channelOrderByModel: Partial<Record<TweetAiModelId, TweetAiUpstreamChannel[]>> = {};
  if (rec && isRecord(rec.channelOrderByModel)) {
    for (const id of TWEET_AI_MODELS) {
      const candidate = rec.channelOrderByModel[id];
      const parsed = (typeof candidate === 'string' || Array.isArray(candidate))
        ? parseTweetAiChannelOrder(candidate as string | readonly TweetAiUpstreamChannel[])
        : null;
      if (parsed) {
        channelOrderByModel[id] = parsed;
      }
    }
  }

  const modelOverrides: Partial<Record<TweetAiModelId, PlatformAiModelOverride>> = {};
  if (rec && isRecord(rec.modelOverrides)) {
    for (const id of TWEET_AI_MODELS) {
      const slotRaw = rec.modelOverrides[id];
      if (!isRecord(slotRaw)) continue;
      const directModel = sanitizePlatformModelOverrideName(slotRaw.directModel);
      const tokenRouterModel = sanitizePlatformModelOverrideName(slotRaw.tokenRouterModel);
      if (directModel || tokenRouterModel) {
        modelOverrides[id] = {
          ...(directModel ? { directModel } : {}),
          ...(tokenRouterModel ? { tokenRouterModel } : {}),
        };
      }
    }
  }

  const featureOverrides: Partial<Record<PlatformAiFeatureId, PlatformAiFeatureOverride>> = {};
  if (rec && isRecord(rec.featureOverrides)) {
    for (const fid of PLATFORM_AI_FEATURES) {
      const featRaw = rec.featureOverrides[fid];
      if (!isRecord(featRaw) || (featRaw.modelId != null && !isTweetAiModelId(featRaw.modelId))) continue;
      const entry: PlatformAiFeatureOverride = {};
      if (isTweetAiModelId(featRaw.modelId)) {
        if ((fid !== 'catalog_finder_grounding' && fid !== 'map_ai_draft') || featRaw.modelId === 'gemini') {
          entry.modelId = featRaw.modelId;
        }
      }
      const directOnly = fid === 'catalog_finder_grounding' || entry.modelId === 'agnes';
      if (typeof featRaw.channelOrder === 'string' || Array.isArray(featRaw.channelOrder)) {
        const parsedOrder = parseTweetAiChannelOrder(featRaw.channelOrder as string | readonly TweetAiUpstreamChannel[]);
        if (parsedOrder) {
          const validOrder = directOnly
            ? parsedOrder.filter((ch) => ch === 'direct')
            : parsedOrder;
          if (validOrder.length > 0) entry.channelOrder = validOrder;
        }
      }
      const directModel = sanitizePlatformModelOverrideName(featRaw.directModel);
      if (directModel) entry.directModel = directModel;
      if (!directOnly) {
        const tokenRouterModel = sanitizePlatformModelOverrideName(featRaw.tokenRouterModel);
        if (tokenRouterModel) entry.tokenRouterModel = tokenRouterModel;
      }
      if (entry.modelId || entry.channelOrder || entry.directModel || entry.tokenRouterModel) {
        featureOverrides[fid] = entry;
      }
    }
  }

  const version = rec && typeof rec.version === 'number' && Number.isSafeInteger(rec.version) && rec.version >= 1
    ? rec.version
    : 1;
  const updatedAt = rec && typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
    ? rec.updatedAt.trim()
    : null;
  const updatedBy = rec && typeof rec.updatedBy === 'string' && rec.updatedBy.trim()
    ? rec.updatedBy.trim()
    : null;

  return {
    modelOrder,
    enabledModels,
    inheritsEnvironmentChannelOrder: rec?.inheritsEnvironmentChannelOrder === true,
    defaultChannelOrder,
    channelOrderByModel,
    modelOverrides,
    featureOverrides,
    version,
    updatedAt,
    updatedBy,
  };
}

function featureModelDefaults(feature: PlatformAiFeatureId, modelId: TweetAiModelId, env: TweetAiProviderEnv) {
  if (modelId !== 'gemini') return {};
  if (feature === 'tweet_ai_autofill') {
    return {
      directModel: sanitizePlatformModelOverrideName(env.get('GEMINI_TWEET_AUTOFILL_MODEL')) || DEFAULT_TWEET_AUTOFILL_GEMINI_MODEL,
      tokenRouterModel: sanitizePlatformModelOverrideName(env.get('TOKENROUTER_GEMINI_TWEET_AUTOFILL_MODEL')) || DEFAULT_TWEET_AUTOFILL_TOKENROUTER_GEMINI_MODEL,
    };
  }
  if (feature !== 'copilot') return {};
  return {
    directModel: sanitizePlatformModelOverrideName(env.get('GEMINI_COPILOT_MODEL')) || DEFAULT_COPILOT_GEMINI_MODEL,
    tokenRouterModel: sanitizePlatformModelOverrideName(env.get('TOKENROUTER_GEMINI_COPILOT_MODEL')) || DEFAULT_COPILOT_TOKENROUTER_GEMINI_MODEL,
  };
}

/** Resolve effective model slot, channel order, and upstream routes for a specific platform AI feature. */
export function resolvePlatformFeatureConfig(
  featureId: PlatformAiFeatureId,
  env: TweetAiProviderEnv,
  platformSettings?: PlatformAiSettings | null,
): ResolvedPlatformFeatureConfig {
  const normalized = platformSettings
    ? normalizePlatformAiSettings(platformSettings)
    : DEFAULT_PLATFORM_AI_SETTINGS;
  const override = normalized.featureOverrides[featureId];
  const geminiOnly = featureId === 'catalog_finder_grounding' || featureId === 'map_ai_draft';
  const modelId: TweetAiModelId = geminiOnly ? 'gemini' : (override?.modelId ?? 'gemini');
  const enabled = normalized.enabledModels.includes(modelId);

  if (featureId === 'catalog_finder_grounding') {
    const geminiOrder = resolveEffectivePlatformChannelOrder('gemini', env, normalized);
    const directAllowed = (override?.channelOrder ?? geminiOrder).includes('direct');
    const effectiveChannelOrder: TweetAiUpstreamChannel[] = directAllowed ? ['direct'] : [];
    const directApiKey = env.get('GEMINI_API_KEY')?.trim() ?? '';
    const routes: ResolvedTweetAiProviderRoute[] = [];
    if (directAllowed && directApiKey) {
      try {
        const baseUrl = validateProviderBaseUrl(
          env.get('GEMINI_BASE_URL')?.trim() || TWEET_AI_PROVIDER_REGISTRY.gemini.defaultBaseUrl,
        );
        const model = override?.directModel
          || env.get('GEMINI_GROUNDING_MODEL')?.trim()
          || DEFAULT_GEMINI_GROUNDING_MODEL;
        encodeGeminiModelPath(model);
        routes.push({
          channel: 'direct',
          format: 'gemini_rest',
          baseUrl,
          model,
          apiKey: directApiKey,
          authMode: 'x-goog-api-key',
        });
      } catch {
        // Isolate malformed direct route configuration.
      }
    }
    return { featureId, modelId, enabled, effectiveChannelOrder, routes };
  }

  const routing = resolveFeatureSlotRoutes(featureId, modelId, env, normalized);
  return { featureId, modelId, enabled, ...routing };
}

function resolveFeatureSlotRoutes(
  featureId: PlatformAiFeatureId,
  modelId: TweetAiModelId,
  env: TweetAiProviderEnv,
  normalized: PlatformAiSettings,
  channelOrder?: readonly TweetAiUpstreamChannel[],
) {
  // A caller may explicitly select a different slot from the feature's configured default.
  const feature = normalized.featureOverrides[featureId];
  const override = (feature?.modelId ?? 'gemini') === modelId ? feature : undefined;
  const mergedOverrides: PlatformAiSettings['modelOverrides'] = {
    ...normalized.modelOverrides,
    [modelId]: {
      ...normalized.modelOverrides[modelId],
      ...featureModelDefaults(featureId, modelId, env),
      ...(override?.directModel ? { directModel: override.directModel } : {}),
      ...(override?.tokenRouterModel ? { tokenRouterModel: override.tokenRouterModel } : {}),
    },
  };
  const mergedSettings: PlatformAiSettings = {
    ...normalized,
    modelOverrides: mergedOverrides,
  };
  const spec = TWEET_AI_PROVIDER_REGISTRY[modelId];
  const effectiveChannelOrder: TweetAiUpstreamChannel[] = spec.tokenRouter
    ? resolveEffectivePlatformChannelOrder(modelId, env, mergedSettings, channelOrder ?? override?.channelOrder)
    : ['direct'];
  const routes = resolveTweetAiProviderRoutes(modelId, env, {
    channelOrder: effectiveChannelOrder,
    platformSettings: mergedSettings,
  });
  // Keep the configured channel order. If a model is retired, only the
  // default of this same enabled slot and channel can replace it.
  const defaults = featureModelDefaults(featureId, modelId, env);
  for (const route of routes) {
    const model = route.channel === 'direct'
      ? defaults.directModel ?? sanitizePlatformModelOverrideName(env.get(spec.modelEnv)) ?? spec.defaultModel
      : defaults.tokenRouterModel ?? (spec.tokenRouter && (sanitizePlatformModelOverrideName(env.get(spec.tokenRouter.modelEnv)) ?? spec.tokenRouter.defaultModel));
    if (model && model !== route.model) route.fallbackModel = model;
  }
  return { effectiveChannelOrder, routes };
}

export function isUnavailableModel(status?: number, errorCode?: string): boolean {
  return status === 404 || status === 410 || (status === 400 && !!errorCode?.split('/').includes('model_not_found'));
}

export function queueModelFallback(
  routes: ResolvedTweetAiProviderRoute[], route: ResolvedTweetAiProviderRoute, status?: number, errorCode?: string,
) {
  if (route.fallbackModel && isUnavailableModel(status, errorCode)) {
    routes.push({ ...route, model: route.fallbackModel, fallbackModel: undefined });
  }
}

export function resolveTweetAiAutofillRoutes(
  modelId: TweetAiModelId,
  env: TweetAiProviderEnv,
  options: Pick<CallTweetAiProviderOptions, 'platformSettings' | 'channelOrder'> = {},
): ResolvedTweetAiProviderRoute[] {
  const settings = options.platformSettings
    ? normalizePlatformAiSettings(options.platformSettings)
    : DEFAULT_PLATFORM_AI_SETTINGS;
  return resolveFeatureSlotRoutes('tweet_ai_autofill', modelId, env, settings, options.channelOrder).routes;
}

export function resolveEffectivePlatformChannelOrder(
  modelId: TweetAiModelId,
  env: TweetAiProviderEnv,
  settings?: PlatformAiSettings | null,
  overrideOrder?: readonly TweetAiUpstreamChannel[],
): TweetAiUpstreamChannel[] {
  const explicit = parseTweetAiChannelOrder(overrideOrder);
  if (explicit) return explicit;
  if (settings && !settings.inheritsEnvironmentChannelOrder) {
    const normalized = normalizePlatformAiSettings(settings);
    if (!TWEET_AI_PROVIDER_REGISTRY[modelId].tokenRouter) return ['direct'];
    const perSlot = normalized.channelOrderByModel[modelId];
    if (perSlot && perSlot.length > 0) return [...perSlot];
    return [...normalized.defaultChannelOrder];
  }
  return resolveTweetAiChannelOrder(modelId, env);
}

export function resolveTweetAiProviderRoutes(
  modelId: TweetAiModelId,
  env: TweetAiProviderEnv,
  options: {
    channelOrder?: readonly TweetAiUpstreamChannel[];
    platformSettings?: PlatformAiSettings | null;
  } = {},
): ResolvedTweetAiProviderRoute[] {
  const spec = TWEET_AI_PROVIDER_REGISTRY[modelId];
  if (!spec) return [];

  const normalizedSettings = options.platformSettings
    ? normalizePlatformAiSettings(options.platformSettings)
    : null;
  const order = resolveEffectivePlatformChannelOrder(modelId, env, normalizedSettings, options.channelOrder);
  const slotOverride = normalizedSettings?.modelOverrides[modelId];
  const directApiKey = env.get(spec.apiKeyEnv)?.trim() ?? '';
  const tokenRouterApiKey = env.get(TOKENROUTER_API_KEY_ENV)?.trim() ?? '';
  const routes: ResolvedTweetAiProviderRoute[] = [];

  for (const channel of order) {
    if (channel === 'direct') {
      if (!directApiKey) continue;
      try {
        const baseUrl = validateProviderBaseUrl(env.get(spec.baseUrlEnv)?.trim() || spec.defaultBaseUrl);
        const model = slotOverride?.directModel || env.get(spec.modelEnv)?.trim() || spec.defaultModel;
        if (spec.format === 'gemini_rest') {
          encodeGeminiModelPath(model);
        }
        routes.push({
          channel: 'direct',
          format: spec.format,
          baseUrl,
          model,
          apiKey: directApiKey,
          authMode: spec.format === 'gemini_rest' ? 'x-goog-api-key' : 'bearer',
        });
      } catch {
        // Isolate malformed direct route config so healthy backup channels remain usable.
      }
    } else if (channel === 'tokenrouter') {
      if (!spec.tokenRouter || !tokenRouterApiKey) continue;
      try {
        const rawBaseUrl = env.get(spec.tokenRouter.baseUrlEnv)?.trim()
          || env.get(TOKENROUTER_BASE_URL_ENV)?.trim()
          || DEFAULT_TOKENROUTER_BASE_URL;
        const baseUrl = normalizeTokenRouterBaseUrl(rawBaseUrl, spec.tokenRouter.format);
        const model = slotOverride?.tokenRouterModel
          || env.get(spec.tokenRouter.modelEnv)?.trim()
          || (!directApiKey ? env.get(spec.modelEnv)?.trim() : '')
          || spec.tokenRouter.defaultModel;
        if (spec.tokenRouter.format === 'gemini_rest') {
          encodeGeminiModelPath(model);
        }
        routes.push({
          channel: 'tokenrouter',
          format: spec.tokenRouter.format,
          baseUrl,
          model,
          apiKey: tokenRouterApiKey,
          authMode: spec.tokenRouter.format === 'gemini_rest' ? 'gemini_and_bearer' : 'bearer',
        });
      } catch {
        // Isolate malformed TokenRouter route config so healthy direct channels remain usable.
      }
    }
  }

  return routes;
}

export function probeTweetAiChannelStatus(
  env: TweetAiProviderEnv,
  platformSettings?: PlatformAiSettings | null,
): TweetAiPlatformChannelStatus {
  const normalizedSettings = platformSettings
    ? normalizePlatformAiSettings(platformSettings)
    : null;
  const slotOrder = normalizedSettings ? normalizedSettings.modelOrder : [...TWEET_AI_MODELS];
  const enabledSet = new Set<TweetAiModelId>(
    normalizedSettings ? normalizedSettings.enabledModels : TWEET_AI_MODELS,
  );
  const tokenRouterKeyConfigured = Boolean(env.get(TOKENROUTER_API_KEY_ENV)?.trim());

  const slots: TweetAiSlotReadiness[] = slotOrder.map((id) => {
    const spec = TWEET_AI_PROVIDER_REGISTRY[id];
    const slotOverride = normalizedSettings?.modelOverrides[id];
    const effectiveChannelOrder = resolveEffectivePlatformChannelOrder(id, env, normalizedSettings);

    const directKeyConfigured = Boolean(env.get(spec.apiKeyEnv)?.trim());
    const directEffectiveModel = slotOverride?.directModel
      || env.get(spec.modelEnv)?.trim()
      || spec.defaultModel;
    let directRouteValid = false;
    if (directKeyConfigured) {
      try {
        validateProviderBaseUrl(env.get(spec.baseUrlEnv)?.trim() || spec.defaultBaseUrl);
        if (spec.format === 'gemini_rest') {
          encodeGeminiModelPath(directEffectiveModel);
        }
        directRouteValid = true;
      } catch {
        directRouteValid = false;
      }
    }

    let tokenrouter: TweetAiChannelReadiness;
    if (!spec.tokenRouter) {
      tokenrouter = {
        supported: false,
        keyConfigured: false,
        routeValid: false,
        effectiveModel: null,
        defaultModel: null,
      };
    } else {
      const trEffectiveModel = slotOverride?.tokenRouterModel
        || env.get(spec.tokenRouter.modelEnv)?.trim()
        || (!directKeyConfigured ? env.get(spec.modelEnv)?.trim() : '')
        || spec.tokenRouter.defaultModel;
      let trRouteValid = false;
      if (tokenRouterKeyConfigured) {
        try {
          const rawBaseUrl = env.get(spec.tokenRouter.baseUrlEnv)?.trim()
            || env.get(TOKENROUTER_BASE_URL_ENV)?.trim()
            || DEFAULT_TOKENROUTER_BASE_URL;
          normalizeTokenRouterBaseUrl(rawBaseUrl, spec.tokenRouter.format);
          if (spec.tokenRouter.format === 'gemini_rest') {
            encodeGeminiModelPath(trEffectiveModel);
          }
          trRouteValid = true;
        } catch {
          trRouteValid = false;
        }
      }
      tokenrouter = {
        supported: true,
        keyConfigured: tokenRouterKeyConfigured,
        routeValid: trRouteValid,
        effectiveModel: trEffectiveModel,
        defaultModel: spec.tokenRouter.defaultModel,
      };
    }

    const direct: TweetAiChannelReadiness = {
      supported: true,
      keyConfigured: directKeyConfigured,
      routeValid: directRouteValid,
      effectiveModel: directEffectiveModel,
      defaultModel: spec.defaultModel,
    };

    let activeChannel: TweetAiUpstreamChannel | null = null;
    for (const ch of effectiveChannelOrder) {
      if (ch === 'direct' && direct.routeValid) {
        activeChannel = 'direct';
        break;
      }
      if (ch === 'tokenrouter' && tokenrouter.routeValid) {
        activeChannel = 'tokenrouter';
        break;
      }
    }

    return {
      id: spec.id,
      label: spec.label,
      supportsVision: spec.supportsVision,
      enabled: enabledSet.has(id),
      effectiveChannelOrder,
      activeChannel,
      direct,
      tokenrouter,
    };
  });

  const features: PlatformFeatureReadiness[] = PLATFORM_AI_FEATURES.map((fid) => {
    const resolved = resolvePlatformFeatureConfig(fid, env, normalizedSettings);
    const override = normalizedSettings?.featureOverrides[fid];
    const defaults = featureModelDefaults(fid, resolved.modelId, env);
    const slotReadiness = slots.find((slot) => slot.id === resolved.modelId);
    const effectiveDirectModel = fid === 'catalog_finder_grounding'
      ? (override?.directModel || env.get('GEMINI_GROUNDING_MODEL')?.trim() || DEFAULT_GEMINI_GROUNDING_MODEL)
      : (override?.directModel || defaults.directModel || slotReadiness?.direct.effectiveModel || TWEET_AI_PROVIDER_REGISTRY[resolved.modelId].defaultModel);
    const effectiveTokenRouterModel = fid === 'catalog_finder_grounding' || !TWEET_AI_PROVIDER_REGISTRY[resolved.modelId].tokenRouter
      ? null
      : (override?.tokenRouterModel || defaults.tokenRouterModel || slotReadiness?.tokenrouter.effectiveModel || TWEET_AI_PROVIDER_REGISTRY[resolved.modelId].tokenRouter?.defaultModel || null);
    return {
      id: fid,
      modelId: resolved.modelId,
      enabled: resolved.enabled,
      effectiveChannelOrder: resolved.effectiveChannelOrder,
      activeChannel: resolved.routes[0]?.channel ?? null,
      effectiveDirectModel,
      effectiveTokenRouterModel,
      overridden: Boolean(override && (override.modelId || override.channelOrder || override.directModel || override.tokenRouterModel)),
    };
  });

  return {
    tokenRouterKeyConfigured,
    slots,
    features,
  };
}

export function getConfiguredTweetAiProviders(
  env: TweetAiProviderEnv,
  options: {
    channelOrderByModel?: Partial<Record<TweetAiModelId, readonly TweetAiUpstreamChannel[]>>;
    platformSettings?: PlatformAiSettings | null;
  } = {},
): Array<{ id: TweetAiModelId; label: string; supportsVision: boolean }> {
  const normalizedSettings = options.platformSettings
    ? normalizePlatformAiSettings(options.platformSettings)
    : null;
  const slotOrder = normalizedSettings ? normalizedSettings.modelOrder : TWEET_AI_MODELS;
  const enabledSet = normalizedSettings ? new Set<TweetAiModelId>(normalizedSettings.enabledModels) : null;
  const configured: Array<{ id: TweetAiModelId; label: string; supportsVision: boolean }> = [];
  for (const id of slotOrder) {
    if (enabledSet && !enabledSet.has(id)) continue;
    const spec = TWEET_AI_PROVIDER_REGISTRY[id];
    let hasRoute = false;
    try {
      hasRoute = resolveTweetAiAutofillRoutes(id, env, {
        channelOrder: options.channelOrderByModel?.[id],
        platformSettings: normalizedSettings,
      }).length > 0;
    } catch {
      hasRoute = false;
    }
    if (hasRoute) {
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

// Kept here so tweet-ai-autofill is independently deployable. Copilot imports the
// same pure parser, including the conservative boundaries for mixed circle text.
const lookupPrefix = '[A-Za-zぁ-ゖァ-ヺー\\p{Script=Han}々〆ㄱ-ㅣ가-힣]';
const leadingHall = new RegExp('^([東东][1-8]?|[西南][1-4]?)[-·・/]?(' + lookupPrefix + '+-?\\d+.*)$', 'u');
const codePrefix = new RegExp('^(' + lookupPrefix + '+|[ΛΔ〇⊂×]|[01825](?=-))(?=-?\\d)', 'u');
const joinedSuffix = /^([^\d-]+|[01825])(-?)(\d+)[aA](?:[+.·・/,、&-](?:(?:\1-?)?\3)?)?[bB]$/u;
const simpleBooth = new RegExp('^(?:(' + lookupPrefix + '{1,16})-\\d{1,8}|(' + lookupPrefix + '{1,3}|[ΛΔ〇01825⊂×])-?\\d{1,8})(?:ab|[a-z]|[+.·・/-](?:(?:\\1|\\2)-?)?\\d{1,8}|(?:\\1|\\2)-?\\d{1,8})?$', 'u');

export function cleanBoothLookupText(raw: string) {
  // Compatibility normalization of Han can merge two distinct catalog prefixes.
  const compact = raw.replace(/[^\p{Script=Han}\u3131-\u3163]+/gu, s => s.normalize('NFKC'))
    .replace(/\s/gu, '').replace(/[‐‑‒–—―−﹣－]/gu, '-');
  const dayMatch = /(?:([1-4])日目|day([1-4]))/iu.exec(compact);
  const dayOrdinal = dayMatch ? Number(dayMatch[1] ?? dayMatch[2]) : null;
  const cleanedCode = compact
    .replace(/\([月火水木金土日]\)|[月火水木金土日]曜日|[1-4]日目|day[1-4]/giu, '')
    .replace(/[“”"「」『』()【】\[\]〈〉《》]|ブロック|ホール|スペース|地区|館|馆|エリア/gu, '');
  const hall = leadingHall.exec(cleanedCode);
  return { cleanedCode, hallHint: hall?.[1] ?? null, strippedCode: hall?.[2] ?? null, dayOrdinal };
}

export function normalizeTolerantBoothCode(raw: string): string {
  const { cleanedCode, hallHint, strippedCode } = cleanBoothLookupText(raw);
  if (hallHint && strippedCode && /\d$/.test(hallHint)) return hallHint + normalizeBoothSuffix(strippedCode);
  return normalizeBoothSuffix(cleanedCode);
}

function normalizeBoothSuffix(code: string): string {
  return code.replace(joinedSuffix, '$1$2$3ab').replace(/\d[A-Z]$/u, s => s.toLowerCase());
}

export function looksLikeBoothCode(raw: string): boolean {
  const { cleanedCode, strippedCode } = cleanBoothLookupText(raw);
  const code = normalizeBoothSuffix(strippedCode ?? cleanedCode);
  // A year or a hall on its own is not a booth. A numeric OCR prefix needs a dash.
  return !/^(?:[東东][1-8]$|[西南][1-4]$|\d\d)/u.test(code) && simpleBooth.test(code);
}

// Work on original offsets so we never normalize, lowercase or trim characters inside a name.
function extractBooth(raw: string | null, fromCircle = false) {
  if (!raw || !/[0-9０-９]/u.test(raw)) return null;
  const boundaries = /[\s“”"「」『』()（）【】\[\]〈〉《》@＠]+/gu;
  const starts = [0], ends: number[] = [];
  for (const m of raw.matchAll(boundaries)) {
    ends.push(m.index);
    starts.push(m.index + m[0].length);
  }
  ends.push(raw.length);
  for (let i = 0; i < starts.length; i++) {
    // Include a day, hall, quoted prefix and spaced join, but never absorb an
    // unrelated word preceding a complete label (e.g. "Studio A-04a").
    for (let j = Math.min(i + 10, ends.length - 1); j >= i; j--) {
      const fragment = raw.slice(starts[i], ends[j]);
      if (!fragment || !looksLikeBoothCode(fragment)) continue;
      if (fromCircle && /^(?:C1\d{2}|CP\d{2}|FF\d{2})$/i.test(fragment.normalize('NFKC').trim())) continue;
      const first = raw.slice(starts[i], ends[i]);
      if (i < j && !/[0-9０-９]/u.test(first) && !/^(?:[東东西南]|.*(?:地区|ホール|館|馆)|Day|[月火水木金土日](?:曜日)?)$/iu.test(first)
        && looksLikeBoothCode(raw.slice(starts[i + 1], ends[j]))) continue;
      const before = raw.slice(0, starts[i]).replace(/[\s“"「『(（【\[〈《/／|｜@＠:：・·-]+$/gu, '');
      const after = raw.slice(ends[j]).replace(/^[\s”"」』)）】\]〉》/／|｜@＠:：・·-]+/gu, '');
      const { cleanedCode, hallHint, strippedCode, dayOrdinal } = cleanBoothLookupText(fragment);
      // Bare numbered names (A-1, AK47, Project D51) need stronger location
      // evidence than an optional hyphen followed by digits.
      if (fromCircle && !hallHint && !dayOrdinal && /^[a-z]+(?:-\d|\d+)$/iu.test(cleanedCode)) continue;
      // A hall number cannot belong to a letter prefix. A bare direction may be
      // part of a real prefix, so keep it until the map's prefix set is available.
      const code = hallHint && /\d$/.test(hallHint) && strippedCode ? strippedCode : cleanedCode;
      return { code: normalizeBoothSuffix(code), hallHint, dayOrdinal, rest: [before, after].filter(Boolean).join(' ').trim() || null };
    }
  }
  return null;
}

type BoothFields = { boothCode: string | null; circleName: string | null; hallName: string | null };

function sameBoothIdentity(a: string, b: string): boolean {
  const norm = (value: string) => {
    const clean = cleanBoothLookupText(value);
    const base = normalizeBoothSuffix(clean.strippedCode ?? clean.cleanedCode);
    return base.replace(/-/g, '');
  };
  const na = norm(a), nb = norm(b);
  return Boolean(na && nb && na === nb);
}

export function sanitizeBoothAndCircleFields(input: BoothFields) {
  const booth = input.boothCode?.trim() || null;
  const circle = input.circleName?.trim() || null;
  const fromBooth = extractBooth(booth, false);
  const fromCircle = extractBooth(circle, true);
  const swapped = !!booth && !fromBooth && !!fromCircle;
  const source = fromBooth ?? fromCircle;
  // When boothCode is already valid, only strip a booth token from circleName if it duplicates
  // the same booth (avoiding truncating legitimate numbered names like "AK47 工房", "Project D51", "桜2026").
  const stripCircleToken = Boolean(fromCircle && (!fromBooth || sameBoothIdentity(fromBooth.code, fromCircle.code)));
  const circleName = swapped ? booth : (stripCircleToken ? fromCircle!.rest : circle) ?? fromBooth?.rest ?? null;
  return {
    boothCode: source?.code ?? booth, circleName,
    hallName: input.hallName?.trim() || source?.hallHint || (stripCircleToken ? fromCircle?.hallHint : null) || null,
    dayOrdinal: source?.dayOrdinal ?? (stripCircleToken ? fromCircle?.dayOrdinal : null) ?? null,
    swapped, extractedFromCircle: !!fromCircle && !fromBooth,
  };
}

export type BoothLookupHall = Omit<TweetAiHallContext, 'id'> & { id?: string; hallId?: string };

export function resolveBoothPrefix(
  input: { boothCode: string | null; hallName: string | null; eventDay: string | null; dayOrdinal?: number | null },
  halls: readonly BoothLookupHall[],
  validDays?: readonly string[],
) {
  const { cleanedCode, strippedCode, hallHint, dayOrdinal: parsedOrdinal } = cleanBoothLookupText(input.boothCode ?? '');
  const dayOrdinal = input.dayOrdinal ?? parsedOrdinal;
  const key = (name: string) => name.normalize('NFKC').toLowerCase().replace(/东/g, '東').replace(/ホール|[館馆\s]/gu, '');
  const matchesHint = (name: string, hintKey: string) => {
    const norm = key(name);
    if (norm.includes(hintKey)) return true;
    if (/^[東西南][1-8]$/u.test(hintKey)) return norm.includes(hintKey[0]) && norm.includes(hintKey[1]);
    return false;
  };
  let targetDay = input.eventDay;
  let unresolvedDay = false;
  if (!targetDay && dayOrdinal !== null) {
    const dayPool = validDays?.length
      ? [...new Set(validDays)].sort()
      : [...new Set(halls.map(h => h.day).filter((d): d is string => Boolean(d)))].sort();
    targetDay = dayPool[dayOrdinal - 1] ?? null;
    if (!targetDay) unresolvedDay = true;
  }
  const dayScope = unresolvedDay ? [] : halls.filter(h => !targetDay || !h.day || h.day === targetDay);
  const explicitHint = key(input.hallName?.trim() || '');
  const inferredHint = key(hallHint || '');
  const hint = explicitHint || inferredHint;
  const hintScope = hint ? dayScope.filter(h => matchesHint(h.name, hint)) : [];
  // Check literal unstripped prefix across the eligible day BEFORE narrowing by a direction
  // inferred from that very prefix (so literal prefix "東A" in 特別館 beats stripping to "A" in 東7).
  const rawScope = explicitHint ? (hintScope.length ? hintScope : []) : dayScope;
  const rawPrefix = hallHint && /\d$/.test(hallHint) ? undefined : codePrefix.exec(cleanedCode)?.[1];
  const rawHits = rawPrefix ? rawScope.filter(h => h.prefixes?.includes(rawPrefix)) : [];
  const narrowedRawHits = rawHits.length > 1 && hintScope.length
    ? rawHits.filter(h => hintScope.includes(h))
    : rawHits;
  const effectiveRawHits = narrowedRawHits.length ? narrowedRawHits : rawHits;
  const stripScope = hint ? hintScope : dayScope;
  const probeCode = normalizeBoothSuffix(strippedCode ?? cleanedCode);
  const prefix = codePrefix.exec(probeCode)?.[1];
  const hits = effectiveRawHits.length || !prefix ? effectiveRawHits : stripScope.filter(h => h.prefixes?.includes(prefix));
  const resolved = hits.length === 1 ? hits[0] : null;
  const hallStripped = !!strippedCode && !effectiveRawHits.length && !!resolved;
  return {
    normalizedBoothCode: hallStripped ? probeCode : normalizeTolerantBoothCode(cleanedCode) || null,
    resolvedHallName: resolved?.name ?? input.hallName ?? hallHint,
    resolvedHallId: resolved?.hallId ?? resolved?.id ?? null,
    resolvedDay: resolved?.day ?? targetDay, unresolvedDay, hallStripped,
    probeCode, prefix, probeHalls: hits.length ? [] : (hintScope.length ? hintScope : dayScope),
  };
}

const outOfScopeDraftLocations = new WeakSet<TweetAiParsedDraft>();

export function hasOutOfScopeAiLocation(draft: TweetAiParsedDraft): boolean {
  return outOfScopeDraftLocations.has(draft);
}

export function normalizeParsedDraft(
  raw: unknown,
  options: {
    imageCount: number;
    hasUserPurchaseNote: boolean;
    validHallIds?: readonly string[];
    validDays?: readonly string[];
    halls?: readonly TweetAiHallContext[];
  },
): TweetAiParsedDraft {
  const safeImageCount = Number.isFinite(options.imageCount) ? Math.max(0, Math.floor(options.imageCount)) : 0;
  const validDaySet = options.validDays ? new Set(options.validDays) : null;
  const validHallIdSet = options.validHallIds ? new Set(options.validHallIds)
    : options.halls ? new Set(options.halls.map(h => h.id)) : null;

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

  const rawEventDay = cleanBoundedString(raw.eventDay, 16);
  const validIsoDay = rawEventDay && isValidIsoDate(rawEventDay) ? rawEventDay : null;
  const explicitDayOutOfScope = Boolean(validIsoDay && validDaySet && !validDaySet.has(validIsoDay));
  // Preserve a valid out-of-scope ISO date across JSON serialization and parse-cache hits
  // so neither the server booth matcher nor the client single-day fallback silently remaps it.
  let eventDay: string | null = validIsoDay;

  const rawHallId = cleanBoundedString(raw.hallId, 64);
  const explicitHallOutOfScope = Boolean(rawHallId && validHallIdSet && !validHallIdSet.has(rawHallId));
  let hallId = explicitHallOutOfScope ? null : rawHallId;

  const fields = sanitizeBoothAndCircleFields({
    hallName: cleanBoundedString(raw.hallName, 120),
    boothCode: cleanBoundedString(raw.boothCode, 200),
    circleName: cleanBoundedString(raw.circleName, 200),
  });
  const { circleName } = fields;
  const locationOutOfScope = explicitDayOutOfScope || explicitHallOutOfScope || raw._outOfScopeLocation === true;
  const resolved = resolveBoothPrefix(
    { ...fields, eventDay },
    locationOutOfScope ? [] : (options.halls ?? []).filter(h => !hallId || h.id === hallId),
    locationOutOfScope ? [] : options.validDays,
  );
  const boothCode = cleanBoundedString(resolved.normalizedBoothCode, 64);
  const hallName = fields.hallName ?? resolved.resolvedHallName;
  if (!locationOutOfScope && !eventDay && resolved.resolvedDay && (!validDaySet || validDaySet.has(resolved.resolvedDay))) {
    eventDay = resolved.resolvedDay;
  }
  if (!locationOutOfScope && !hallId && resolved.resolvedHallId && validHallIdSet?.has(resolved.resolvedHallId)) {
    hallId = resolved.resolvedHallId;
  }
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

  const normalized: TweetAiParsedDraft = {
    eventDay,
    hallId,
    hallName,
    boothCode,
    circleName,
    boothNotice,
    products,
  };
  if (locationOutOfScope || resolved.unresolvedDay) {
    outOfScopeDraftLocations.add(normalized);
  }
  return normalized;
}

export const normalizeTweetAiDraft = normalizeParsedDraft;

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
    '   - Hall names (東/西/南, 東1..東8, 西1..西4, 南1..南4) are NEVER part of the boothCode prefix. Put halls only in hallName/hallId.',
    '   - The boothCode prefix MUST come from event.halls[].prefixes with exact case and script. NEVER invent kanji like 東人 or 沖人 by fusing a hall and a letter.',
    '   - NEVER swap boothCode and circleName. Keep circleName free of booth codes and hall prefixes, even for names starting with digits like 70年式悠久機関.',
    '2. Prices vs Purchase Limits: referenceUnitPriceMinor is an integer unit price (e.g. 800 for 800円 / ¥800, 0 for 無料配布) or null when unknown. Put per-item purchase limits (e.g. 1会計2点まで, お一人様1限, 限购2个) ONLY in purchaseLimitText. NEVER treat a purchase limit as a price and NEVER invent a maximum unit price.',
    '3. User Purchase Note fusion:',
    '   - When userPurchaseNote is provided: still extract ALL catalog products into products[], set selected=true and the exact requested integer quantity (1..999) ONLY for products requested by userPurchaseNote, and set selected=false and quantity=1 for all unrequested catalog products.',
    '   - When userPurchaseNote is absent: set selected=true and quantity=1 for extracted products.',
    '4. Product cropBox (0..1000 normalized coordinates):',
    '   - Attached catalog images are indexed 0, 1, 2, ... in order.',
    '   - For each product that has an illustration or photo in the attached catalog images, provide cropBox as { imageIndex, ymin, xmin, ymax, xmax } with integers in 0..1000 tightly framing that product visual.',
    '   - When multiple variants, characters, or items in the same series share a single group photo / product showcase block, DO return a tight cropBox framing that shared group-photo block for each of those items rather than falling back to null.',
    '   - Only set cropBox to null for purely text-only items with no product photo/illustration or when no images are attached. NEVER return the entire catalog poster or whole catalog page as an individual product cropBox.',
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
    ...(options.userPurchaseNote?.trim() ? {
      purchaseSelection: {
        requested: 'Use userPurchaseNote as the authority for selected and quantity. Match by product name, alias, translation, character, variant, price and image position. Match exact variants before choosing a generic item.',
        quantity: 'Attach each requested integer to its matching item only. Recognize counters and separators across languages. For example 立牌 2 個和色紙 1 張 means 2 acrylic stands and 1 shikishi.',
        unmatched: 'Keep every unrequested catalog item, with selected=false and quantity=1. Never substitute a similar product when the requested one is absent.',
      },
    } : {}),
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
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('AI provider base URL must not contain query or fragment.');
  }
  return parsed.href.replace(/\/+$/, '');
}

async function readProviderJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (text.length > MAX_PROVIDER_RESPONSE_BYTES) throw new Error('AI provider response exceeded size limit.');
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('AI provider returned invalid JSON.');
    }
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
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
  } catch {
    throw new Error('AI provider returned invalid JSON.');
  }
}

export function extractOpenAiContentText(payload: unknown): string {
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

export function extractGeminiContentText(payload: unknown): string {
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
  return texts.join('');
}

const MIN_ROUTE_ATTEMPT_TIMEOUT_MS = 1_000;
const MAX_ERROR_DIAGNOSTIC_BYTES = 4096;

const KNOWN_UPSTREAM_ERROR_CODES: ReadonlySet<string> = new Set([
  'invalid_api_key',
  'ip_not_allowed',
  'model_not_found',
  'not_found',
  'insufficient_quota',
  'quota_exceeded',
  'rate_limit_exceeded',
  'rate_limit_error',
  'permission_denied',
  'permission_error',
  'unauthenticated',
  'authentication_error',
  'resource_exhausted',
  'invalid_argument',
  'invalid_request_error',
  'bad_request',
  'unauthorized',
  'forbidden',
  'internal',
  'internal_error',
  'server_error',
  'unavailable',
  'service_unavailable',
  'overloaded',
  'overloaded_error',
  'timeout',
  'deadline_exceeded',
  'api_error',
  'agnesai_error',
  'content_filter',
  'context_length_exceeded',
]);

async function readBoundedErrorBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }
  const reader = response.body?.getReader();
  if (!reader) {
    return null;
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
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
  return bytes;
}

export async function readAllowlistedUpstreamErrorCode(response: Response): Promise<string | undefined> {
  try {
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('json')) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const bytes = await readBoundedErrorBytes(response, MAX_ERROR_DIAGNOSTIC_BYTES);
    if (!bytes || bytes.byteLength === 0) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    if (!isRecord(parsed)) return undefined;
    const err = isRecord(parsed.error) ? parsed.error : parsed;
    const matched: string[] = [];
    for (const raw of [err.status, err.type, err.code]) {
      if (typeof raw !== 'string') continue;
      const normalized = raw.trim().toLowerCase();
      if (KNOWN_UPSTREAM_ERROR_CODES.has(normalized) && !matched.includes(normalized)) {
        matched.push(normalized);
      }
    }
    return matched.length > 0 ? matched.join('/') : undefined;
  } catch {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
}

function classifyRouteError(
  channel: TweetAiUpstreamChannel,
  error: unknown,
  parentSignal?: AbortSignal,
): TweetAiRouteDiagnostic {
  if (error instanceof TweetAiProviderError && error.diagnostics.length > 0) {
    return error.diagnostics[0];
  }
  if (parentSignal?.aborted) {
    return { channel, stage: 'aborted' };
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return { channel, stage: 'timeout' };
    }
    if (error.message.includes('invalid JSON')) {
      return { channel, stage: 'invalid_json' };
    }
    if (error.message.includes('malformed draft')) {
      return { channel, stage: 'malformed_draft' };
    }
    if (error.name === 'TypeError') {
      return { channel, stage: 'network' };
    }
  }
  return { channel, stage: 'unknown' };
}

export function isOpenAiReasoningModel(model: string): boolean {
  const leafModel = (model.split('/').pop() ?? model).trim().toLowerCase();
  return /^(?:gpt-5(?:$|[.-])|o[134](?:$|[.-]))/.test(leafModel);
}

export function shouldSendTemperature(specId: TweetAiModelId, model: string): boolean {
  if (specId === 'kimi') return false;
  if (isOpenAiReasoningModel(model)) {
    return false;
  }
  return true;
}

export function buildGeminiThinkingConfig(model: string, options?: { thinkingBudget?: number }): Record<string, unknown> | null {
  const leafModel = (model.split('/').pop() ?? model).trim().toLowerCase();
  const isPro = /(?:^|[.-])pro(?:$|[.-])/.test(leafModel);
  if (/^gemini-2\.5(?:$|[.-])/.test(leafModel)) {
    const budget = options?.thinkingBudget;
    const requested = typeof budget === 'number' && Number.isFinite(budget) && budget >= 0
      ? Math.floor(budget) : GEMINI_25_THINKING_BUDGET_TOKENS;
    return { thinkingBudget: isPro ? Math.max(128, requested) : requested };
  }
  if (/^gemini-[3-9](?:$|[.-])/.test(leafModel)) {
    return { thinkingLevel: !isPro && options?.thinkingBudget === 0 ? 'MINIMAL' : GEMINI_3_THINKING_LEVEL };
  }
  return null;
}

export function computeRouteAttemptTimeoutMs(remainingMs: number, remainingRoutes: number): number {
  if (remainingRoutes <= 1) return remainingMs;
  const reserveFloor = Math.min(
    Math.floor(remainingMs / remainingRoutes),
    MIN_ROUTE_ATTEMPT_TIMEOUT_MS + 200,
  );
  const reservePerBackup = Math.min(
    BACKUP_ROUTE_RESERVE_MS,
    Math.max(reserveFloor, Math.floor(remainingMs / (remainingRoutes + 1))),
  );
  const totalReserve = reservePerBackup * (remainingRoutes - 1);
  const primaryBudget = Math.min(PRIMARY_ROUTE_MAX_TIMEOUT_MS, remainingMs - totalReserve);
  return Math.max(MIN_ROUTE_ATTEMPT_TIMEOUT_MS, primaryBudget);
}

function buildAttemptSignal(timeoutMs: number, parentSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!parentSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, parentSignal]);
  }
  return timeoutSignal;
}

async function invokeTweetAiRoute(
  spec: TweetAiProviderSpec,
  route: ResolvedTweetAiProviderRoute,
  params: {
    systemPrompt: string;
    userPrompt: string;
    thinkingBudget: number;
    activeImages: readonly TweetAiPromptImage[];
    fetchImpl: typeof fetch;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  const { systemPrompt, userPrompt, activeImages, fetchImpl, timeoutMs, signal } = params;

  if (route.format === 'gemini_rest') {
    const endpoint = `${route.baseUrl}/models/${encodeGeminiModelPath(route.model)}:generateContent`;
    const parts: Array<Record<string, unknown>> = [{ text: userPrompt }];
    for (const img of activeImages) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.dataBase64,
        },
      });
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-goog-api-key': route.apiKey,
    };
    if (route.authMode === 'gemini_and_bearer') {
      headers.Authorization = `Bearer ${route.apiKey}`;
    }

    const generationConfig: Record<string, unknown> = {
      temperature: 0.1,
      responseMimeType: 'application/json',
      maxOutputTokens: TWEET_AUTOFILL_MAX_OUTPUT_TOKENS,
    };
    const thinkingConfig = buildGeminiThinkingConfig(route.model, { thinkingBudget: params.thinkingBudget });
    if (thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }

    const response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts }],
        generationConfig,
      }),
      signal: buildAttemptSignal(timeoutMs, signal),
    });

    if (!response.ok) {
      const errorCode = await readAllowlistedUpstreamErrorCode(response);
      const diagnostic: TweetAiRouteDiagnostic = {
        channel: route.channel,
        stage: 'http',
        httpStatus: response.status,
        ...(errorCode ? { errorCode } : {}),
      };
      throw new TweetAiProviderError(
        `AI provider ${spec.id} (${route.channel}) failed with HTTP ${response.status}${errorCode ? ` (${errorCode})` : ''}.`,
        [diagnostic],
      );
    }

    const payload = await readProviderJson(response);
    return extractGeminiContentText(payload);
  }

  const endpoint = `${route.baseUrl}/chat/completions`;
  const userContent = activeImages.length > 0
    ? [
      { type: 'text', text: userPrompt },
      ...activeImages.map((img) => ({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.dataBase64}`,
          detail: 'high',
        },
      })),
    ]
    : userPrompt;

  const requestBody: Record<string, unknown> = {
    model: route.model,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  };
  if (spec.id === 'openai' && isOpenAiReasoningModel(route.model)) {
    requestBody.max_completion_tokens = TWEET_AUTOFILL_MAX_OUTPUT_TOKENS;
    requestBody.reasoning_effort = 'low';
  } else {
    requestBody.max_tokens = TWEET_AUTOFILL_MAX_OUTPUT_TOKENS;
  }
  if (shouldSendTemperature(spec.id, route.model)) {
    requestBody.temperature = 0.1;
  }

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${route.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: buildAttemptSignal(timeoutMs, signal),
  });

  if (!response.ok) {
    const errorCode = await readAllowlistedUpstreamErrorCode(response);
    const diagnostic: TweetAiRouteDiagnostic = {
      channel: route.channel,
      stage: 'http',
      httpStatus: response.status,
      ...(errorCode ? { errorCode } : {}),
    };
    throw new TweetAiProviderError(
      `AI provider ${spec.id} (${route.channel}) failed with HTTP ${response.status}${errorCode ? ` (${errorCode})` : ''}.`,
      [diagnostic],
    );
  }

  const payload = await readProviderJson(response);
  return extractOpenAiContentText(payload);
}

export async function callTweetAiProvider(options: CallTweetAiProviderOptions): Promise<TweetAiParsedDraft> {
  const spec = TWEET_AI_PROVIDER_REGISTRY[options.modelId];
  if (!spec) {
    throw new Error('Unsupported AI model.');
  }

  if (options.platformSettings) {
    const normalizedSettings = normalizePlatformAiSettings(options.platformSettings);
    if (!normalizedSettings.enabledModels.includes(options.modelId)) {
      throw new Error('AI provider is disabled by platform settings.');
    }
  }

  const routes = resolveTweetAiAutofillRoutes(options.modelId, options.env, options);
  if (routes.length === 0) {
    throw new Error('AI provider is not configured.');
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const includeVision = options.includeVision ?? true;
  const activeImages = includeVision && Array.isArray(options.images) ? options.images.slice(0, 4) : [];

  const systemPrompt = buildTweetAiSystemPrompt();
  const userPrompt = buildTweetAiUserPrompt(options, activeImages.length);
  const validHallIds = options.halls ? options.halls.map((h) => h.id) : undefined;
  const validDays = options.days ? [...options.days] : undefined;
  const deadlineAt = Date.now() + timeoutMs;

  const diagnostics: TweetAiRouteDiagnostic[] = [];
  for (let i = 0; i < routes.length; i += 1) {
    const route = routes[i];
    if (options.signal?.aborted) {
      diagnostics.push({ channel: route.channel, stage: 'aborted' });
      throw new TweetAiProviderError('AI provider request was cancelled.', diagnostics);
    }
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs < MIN_ROUTE_ATTEMPT_TIMEOUT_MS) {
      diagnostics.push({ channel: route.channel, stage: 'timeout' });
      throw new TweetAiProviderError(`AI provider ${spec.id} timed out.`, diagnostics);
    }

    const remainingRoutes = routes.length - i;
    const attemptTimeoutMs = computeRouteAttemptTimeoutMs(remainingMs, remainingRoutes);

    try {
      const rawContentText = await invokeTweetAiRoute(spec, route, {
        systemPrompt,
        userPrompt,
        thinkingBudget: options.userPurchaseNote?.trim() ? 128 : 0,
        activeImages,
        fetchImpl,
        timeoutMs: attemptTimeoutMs,
        signal: options.signal,
      });

      const parsedJson = extractJsonFromLlmText(rawContentText);
      if (!isRecord(parsedJson) || !Array.isArray(parsedJson.products)) {
        throw new TweetAiProviderError(
          `AI provider ${spec.id} (${route.channel}) returned a malformed draft payload.`,
          [{ channel: route.channel, stage: 'malformed_draft' }],
        );
      }

      if (i > 0) options.onFallback?.();
      return normalizeParsedDraft(parsedJson, {
        imageCount: activeImages.length,
        hasUserPurchaseNote: Boolean(options.userPurchaseNote?.trim()),
        validHallIds,
        validDays,
        halls: options.halls,
      });
    } catch (error) {
      const diag = classifyRouteError(route.channel, error, options.signal);
      diagnostics.push(diag);
      queueModelFallback(routes, route, diag.httpStatus, diag.errorCode);
      if (options.signal?.aborted || i === routes.length - 1) {
        const safeMessage = error instanceof TweetAiProviderError
          ? error.message
          : diag.stage === 'invalid_json'
            ? `AI provider ${spec.id} (${route.channel}) returned invalid JSON.`
            : diag.stage === 'malformed_draft'
              ? `AI provider ${spec.id} (${route.channel}) returned a malformed draft payload.`
              : `AI provider ${spec.id} failed.`;
        throw new TweetAiProviderError(safeMessage, diagnostics);
      }
    }
  }

  throw new TweetAiProviderError(`AI provider ${spec.id} failed.`, diagnostics);
}
