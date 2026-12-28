import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import { parseCloudConfig } from './cloud-config.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export const PLATFORM_AI_MODELS = ['agnes', 'gemini', 'openai', 'kimi'] as const;
export type PlatformAiModelId = (typeof PLATFORM_AI_MODELS)[number];

export const PLATFORM_AI_FEATURES = [
  'copilot',
  'tweet_ai_autofill',
  'catalog_finder_vision',
  'catalog_finder_grounding',
  'map_ai_draft',
] as const;
export type PlatformAiFeatureId = (typeof PLATFORM_AI_FEATURES)[number];

export const PLATFORM_AI_CHANNELS = ['direct', 'tokenrouter'] as const;
export type PlatformAiUpstreamChannel = (typeof PLATFORM_AI_CHANNELS)[number];

export type PlatformAiChannelOrderPreset = {
  key: 'direct_then_tokenrouter' | 'tokenrouter_then_direct' | 'direct_only' | 'tokenrouter_only';
  label: string;
  shortLabel: string;
  order: readonly PlatformAiUpstreamChannel[];
};

export const PLATFORM_AI_CHANNEL_ORDER_PRESETS: readonly PlatformAiChannelOrderPreset[] = Object.freeze([
  Object.freeze({
    key: 'direct_then_tokenrouter' as const,
    label: '直连优先，失败回退 TokenRouter',
    shortLabel: '直连 -> TokenRouter',
    order: Object.freeze(['direct', 'tokenrouter'] as const),
  }),
  Object.freeze({
    key: 'tokenrouter_then_direct' as const,
    label: 'TokenRouter 优先，失败回退直连',
    shortLabel: 'TokenRouter -> 直连',
    order: Object.freeze(['tokenrouter', 'direct'] as const),
  }),
  Object.freeze({
    key: 'direct_only' as const,
    label: '仅使用官方直连通道',
    shortLabel: '仅直连',
    order: Object.freeze(['direct'] as const),
  }),
  Object.freeze({
    key: 'tokenrouter_only' as const,
    label: '仅使用 TokenRouter 聚合通道',
    shortLabel: '仅 TokenRouter',
    order: Object.freeze(['tokenrouter'] as const),
  }),
]);

export type PlatformAiModelMeta = {
  id: PlatformAiModelId;
  label: string;
  providerHint: string;
  supportsVision: boolean;
  supportsTokenRouter: boolean;
  defaultDirectModel: string;
  defaultTokenRouterModel: string | null;
};

export const PLATFORM_AI_MODEL_META: Readonly<Record<PlatformAiModelId, PlatformAiModelMeta>> = Object.freeze({
  agnes: Object.freeze({
    id: 'agnes',
    label: 'Agnes AI',
    providerHint: '独立直连（AGNES_API_KEY）',
    supportsVision: true,
    supportsTokenRouter: false,
    defaultDirectModel: 'agnes-2.5-flash',
    defaultTokenRouterModel: null,
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: 'Gemini Flash',
    providerHint: 'Google Gemini REST / TokenRouter',
    supportsVision: true,
    supportsTokenRouter: true,
    defaultDirectModel: 'gemini-3.5-flash',
    defaultTokenRouterModel: 'google/gemini-3.5-flash',
  }),
  openai: Object.freeze({
    id: 'openai',
    label: 'GPT mini',
    providerHint: 'OpenAI Chat / TokenRouter',
    supportsVision: true,
    supportsTokenRouter: true,
    defaultDirectModel: 'gpt-4.1-mini',
    defaultTokenRouterModel: 'openai/gpt-5.4-mini',
  }),
  kimi: Object.freeze({
    id: 'kimi',
    label: 'Kimi Vision',
    providerHint: 'Moonshot Kimi / TokenRouter',
    supportsVision: true,
    supportsTokenRouter: true,
    defaultDirectModel: 'kimi-k2.5',
    defaultTokenRouterModel: 'moonshotai/kimi-k2.5',
  }),
});

export type PlatformAiFeatureMeta = {
  id: PlatformAiFeatureId;
  label: string;
  badge: string;
  description: string;
  defaultModelId: PlatformAiModelId;
  allowedModelIds: readonly PlatformAiModelId[];
  supportsChannelOrder: boolean;
  supportsTokenRouter: boolean;
  defaultDirectPlaceholder?: string;
};

export const PLATFORM_AI_FEATURE_META: Readonly<Record<PlatformAiFeatureId, PlatformAiFeatureMeta>> = Object.freeze({
  copilot: Object.freeze({
    id: 'copilot',
    label: 'AI 助手（Copilot）',
    badge: 'sokubuy-copilot',
    description: '侧边工作区问答、品书多图拆单与 QQ/微信聊天记录解析。可任选 4 个模型槽位或指定专用模型。',
    defaultModelId: 'gemini',
    allowedModelIds: PLATFORM_AI_MODELS,
    supportsChannelOrder: true,
    supportsTokenRouter: true,
  }),
  tweet_ai_autofill: Object.freeze({
    id: 'tweet_ai_autofill',
    label: 'AI 推文 / 品书识别填单',
    badge: 'tweet-ai-autofill',
    description: '解析 X 推文、公开品书页与手动上传品书图，提取摊位、商品、单价与裁切框。支持全部 4 个槽位，Gemini 默认使用 gemini-2.5-flash。',
    defaultModelId: 'gemini',
    allowedModelIds: PLATFORM_AI_MODELS,
    supportsChannelOrder: true,
    supportsTokenRouter: true,
  }),
  catalog_finder_vision: Object.freeze({
    id: 'catalog_finder_vision',
    label: 'AI 批量找图 · 视觉核验',
    badge: 'booth-catalog-finder',
    description: '核对候选品书图是否匹配目标摊位号、社团与本届活动。可单独指定更低成本或更精准的视觉模型。',
    defaultModelId: 'gemini',
    allowedModelIds: PLATFORM_AI_MODELS,
    supportsChannelOrder: true,
    supportsTokenRouter: true,
  }),
  catalog_finder_grounding: Object.freeze({
    id: 'catalog_finder_grounding',
    label: 'AI 批量找图 · Google 搜索 Grounding',
    badge: 'google_search',
    description: '联网检索社团公开品书链接（仅支持 Google Gemini 官方直连通道）。',
    defaultModelId: 'gemini',
    allowedModelIds: Object.freeze(['gemini'] as const),
    supportsChannelOrder: false,
    supportsTokenRouter: false,
    defaultDirectPlaceholder: 'gemini-2.5-flash',
  }),
  map_ai_draft: Object.freeze({
    id: 'map_ai_draft',
    label: 'AI 地图识别',
    badge: 'map-ai-draft',
    description: '识别展厅摊位岛与壁摊编号（Gemini Vision 结构化输出，留空继承全局 Gemini 槽位）。',
    defaultModelId: 'gemini',
    allowedModelIds: Object.freeze(['gemini'] as const),
    supportsChannelOrder: true,
    supportsTokenRouter: true,
  }),
});

export type PlatformAiModelOverride = {
  directModel?: string;
  tokenRouterModel?: string;
};

export type PlatformAiFeatureOverride = {
  modelId?: PlatformAiModelId;
  channelOrder?: PlatformAiUpstreamChannel[];
  directModel?: string;
  tokenRouterModel?: string;
};

export type PlatformAiSettings = {
  modelOrder: PlatformAiModelId[];
  enabledModels: PlatformAiModelId[];
  defaultChannelOrder: PlatformAiUpstreamChannel[];
  channelOrderByModel: Partial<Record<PlatformAiModelId, PlatformAiUpstreamChannel[]>>;
  modelOverrides: Partial<Record<PlatformAiModelId, PlatformAiModelOverride>>;
  featureOverrides: Partial<Record<PlatformAiFeatureId, PlatformAiFeatureOverride>>;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type SavePlatformAiSettingsInput = {
  expectedVersion: number;
  modelOrder: readonly PlatformAiModelId[];
  enabledModels: readonly PlatformAiModelId[];
  defaultChannelOrder: readonly PlatformAiUpstreamChannel[];
  channelOrderByModel: Partial<Record<PlatformAiModelId, readonly PlatformAiUpstreamChannel[]>>;
  modelOverrides: Partial<Record<PlatformAiModelId, PlatformAiModelOverride>>;
  featureOverrides?: Partial<Record<PlatformAiFeatureId, PlatformAiFeatureOverride>>;
};

export type PlatformTeamAiQuotaItem = {
  teamId: string;
  teamName: string;
  createdAt: string | null;
  memberCount: number;
  eventCount: number;
  hasCustomQuota: boolean;
  version: number;
  aiEnabled: boolean;
  allowedModels: PlatformAiModelId[];
  allowVision: boolean;
  monthlyCallLimit: number;
  usageYm: string;
  usedCalls: number;
  remainingCalls: number;
  updatedAt: string | null;
};

export type PlatformTeamAiQuotaPage = {
  total: number;
  limit: number;
  offset: number;
  usageYm: string;
  items: PlatformTeamAiQuotaItem[];
};

export type SavePlatformTeamAiQuotaInput = {
  teamId: string;
  expectedVersion: number;
  aiEnabled: boolean;
  allowedModels: readonly PlatformAiModelId[];
  allowVision: boolean;
  monthlyCallLimit: number;
};

export type PlatformChannelReadiness = {
  supported: boolean;
  keyConfigured: boolean;
  routeValid: boolean;
  effectiveModel: string | null;
  defaultModel: string | null;
};

export type PlatformSlotReadiness = {
  id: PlatformAiModelId;
  label: string;
  supportsVision: boolean;
  enabled: boolean;
  effectiveChannelOrder: PlatformAiUpstreamChannel[];
  activeChannel: PlatformAiUpstreamChannel | null;
  direct: PlatformChannelReadiness;
  tokenrouter: PlatformChannelReadiness;
};

export type PlatformFeatureReadiness = {
  id: PlatformAiFeatureId;
  modelId: PlatformAiModelId;
  enabled: boolean;
  effectiveChannelOrder: PlatformAiUpstreamChannel[];
  activeChannel: PlatformAiUpstreamChannel | null;
  effectiveDirectModel: string | null;
  effectiveTokenRouterModel: string | null;
  overridden: boolean;
};

export type PlatformChannelStatusResult =
  | {
      available: true;
      tokenRouterKeyConfigured: boolean;
      slots: PlatformSlotReadiness[];
      features?: PlatformFeatureReadiness[];
    }
  | {
      available: false;
      reason: string;
    };

export type PlatformSuperAdminErrorCode = 'conflict' | 'forbidden' | 'validation' | 'unavailable' | 'unknown';

export class PlatformSuperAdminError extends Error {
  readonly code: PlatformSuperAdminErrorCode;
  readonly isConflict: boolean;
  readonly rpcCode?: string;

  constructor(
    code: PlatformSuperAdminErrorCode,
    message: string,
    options?: { rpcCode?: string; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'PlatformSuperAdminError';
    this.code = code;
    this.isConflict = code === 'conflict';
    this.rpcCode = options?.rpcCode;
  }
}

export function isPlatformSuperAdminConflictError(error: unknown): boolean {
  return error instanceof PlatformSuperAdminError && error.isConflict;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MODEL_OVERRIDE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/;
const TWEET_AI_FUNCTION = 'tweet-ai-autofill';

const adminCloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_URL
    : undefined,
  VITE_SUPABASE_PUBLISHABLE_KEY: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    : undefined,
  VITE_APP_ENVIRONMENT: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_APP_ENVIRONMENT
    : undefined,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PlatformSuperAdminError('unknown', message);
  return value;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function isPlatformAiModelId(value: unknown): value is PlatformAiModelId {
  return typeof value === 'string' && (PLATFORM_AI_MODELS as readonly string[]).includes(value);
}

export function isPlatformAiFeatureId(value: unknown): value is PlatformAiFeatureId {
  return typeof value === 'string' && (PLATFORM_AI_FEATURES as readonly string[]).includes(value);
}

export function isPlatformAiUpstreamChannel(value: unknown): value is PlatformAiUpstreamChannel {
  return typeof value === 'string' && (PLATFORM_AI_CHANNELS as readonly string[]).includes(value);
}

export function channelOrderKey(order: readonly PlatformAiUpstreamChannel[]): string {
  return order.join(',');
}

export function validatePlatformModelOverrideInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 120 || !MODEL_OVERRIDE_NAME_RE.test(trimmed) || trimmed.includes('//') || trimmed.endsWith('/')) {
    throw new PlatformSuperAdminError(
      'validation',
      '模型标识符格式无效：仅允许字母、数字及 . _ : @ / -，且不能包含连续斜杠或路径穿越片段。',
    );
  }
  const segments = trimmed.split('/');
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw new PlatformSuperAdminError(
      'validation',
      '模型标识符不能包含空路径段、"." 或 ".."。',
    );
  }
  return trimmed;
}

function decodeChannelOrder(raw: unknown, message: string): PlatformAiUpstreamChannel[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  const resolved: PlatformAiUpstreamChannel[] = [];
  for (const item of raw) {
    if (!isPlatformAiUpstreamChannel(item) || resolved.includes(item)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    resolved.push(item);
  }
  return resolved;
}

function decodeNullableString(value: unknown, message: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new PlatformSuperAdminError('unknown', message);
  return value;
}

export function decodePlatformAiSettings(raw: unknown): PlatformAiSettings {
  const message = '全局 AI 配置响应格式无法识别，请刷新后重试。';
  const row = asRecord(raw, message);

  if (!Array.isArray(row.modelOrder) || row.modelOrder.length !== PLATFORM_AI_MODELS.length) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  const modelOrder: PlatformAiModelId[] = [];
  for (const item of row.modelOrder) {
    if (!isPlatformAiModelId(item) || modelOrder.includes(item)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    modelOrder.push(item);
  }

  if (!Array.isArray(row.enabledModels) || row.enabledModels.length > PLATFORM_AI_MODELS.length) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  const enabledModels: PlatformAiModelId[] = [];
  for (const item of row.enabledModels) {
    if (!isPlatformAiModelId(item) || enabledModels.includes(item)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    enabledModels.push(item);
  }

  const defaultChannelOrder = decodeChannelOrder(row.defaultChannelOrder, message);

  const rawChannelMap = row.channelOrderByModel === undefined ? {} : row.channelOrderByModel;
  const channelRec = asRecord(rawChannelMap, message);
  const channelOrderByModel: Partial<Record<PlatformAiModelId, PlatformAiUpstreamChannel[]>> = {};
  for (const [key, val] of Object.entries(channelRec)) {
    if (!isPlatformAiModelId(key)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    channelOrderByModel[key] = decodeChannelOrder(val, message);
  }

  const rawOverrides = row.modelOverrides === undefined ? {} : row.modelOverrides;
  const overrideRec = asRecord(rawOverrides, message);
  const modelOverrides: Partial<Record<PlatformAiModelId, PlatformAiModelOverride>> = {};
  for (const [key, val] of Object.entries(overrideRec)) {
    if (!isPlatformAiModelId(key)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    const slotRec = asRecord(val, message);
    const entry: PlatformAiModelOverride = {};
    if (slotRec.directModel !== undefined && slotRec.directModel !== null) {
      if (typeof slotRec.directModel !== 'string') throw new PlatformSuperAdminError('unknown', message);
      const valid = validatePlatformModelOverrideInput(slotRec.directModel);
      if (valid) entry.directModel = valid;
    }
    if (slotRec.tokenRouterModel !== undefined && slotRec.tokenRouterModel !== null) {
      if (typeof slotRec.tokenRouterModel !== 'string') throw new PlatformSuperAdminError('unknown', message);
      const valid = validatePlatformModelOverrideInput(slotRec.tokenRouterModel);
      if (valid) entry.tokenRouterModel = valid;
    }
    if (entry.directModel || entry.tokenRouterModel) {
      modelOverrides[key] = entry;
    }
  }

  const rawFeatures = row.featureOverrides === undefined ? {} : row.featureOverrides;
  const featureRec = asRecord(rawFeatures, message);
  const featureOverrides: Partial<Record<PlatformAiFeatureId, PlatformAiFeatureOverride>> = {};
  for (const [key, val] of Object.entries(featureRec)) {
    if (!isPlatformAiFeatureId(key)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    const meta = PLATFORM_AI_FEATURE_META[key];
    const featObj = asRecord(val, message);
    const entry: PlatformAiFeatureOverride = {};
    if (featObj.modelId !== undefined && featObj.modelId !== null) {
      if (!isPlatformAiModelId(featObj.modelId) || !meta.allowedModelIds.includes(featObj.modelId)) {
        throw new PlatformSuperAdminError('unknown', message);
      }
      entry.modelId = featObj.modelId;
    }
    const slotSupportsRouter = PLATFORM_AI_MODEL_META[entry.modelId ?? meta.defaultModelId].supportsTokenRouter;
    if (featObj.channelOrder !== undefined && featObj.channelOrder !== null) {
      const order = decodeChannelOrder(featObj.channelOrder, message);
      if (!meta.supportsChannelOrder && order.some(ch => ch !== 'direct')) {
        throw new PlatformSuperAdminError('unknown', message);
      }
      const filtered = slotSupportsRouter ? order : order.filter(channel => channel === 'direct');
      if (filtered.length) entry.channelOrder = filtered;
    }
    if (featObj.directModel !== undefined && featObj.directModel !== null) {
      if (typeof featObj.directModel !== 'string') throw new PlatformSuperAdminError('unknown', message);
      const valid = validatePlatformModelOverrideInput(featObj.directModel);
      if (valid) entry.directModel = valid;
    }
    if (slotSupportsRouter && featObj.tokenRouterModel !== undefined && featObj.tokenRouterModel !== null) {
      if (!meta.supportsTokenRouter || typeof featObj.tokenRouterModel !== 'string') {
        throw new PlatformSuperAdminError('unknown', message);
      }
      const valid = validatePlatformModelOverrideInput(featObj.tokenRouterModel);
      if (valid) entry.tokenRouterModel = valid;
    }
    if (entry.modelId || entry.channelOrder || entry.directModel || entry.tokenRouterModel) {
      featureOverrides[key] = entry;
    }
  }

  if (!isPositiveInt(row.version)) {
    throw new PlatformSuperAdminError('unknown', message);
  }

  return {
    modelOrder,
    enabledModels,
    defaultChannelOrder,
    channelOrderByModel,
    modelOverrides,
    featureOverrides,
    version: row.version,
    updatedAt: decodeNullableString(row.updatedAt, message),
    updatedBy: decodeNullableString(row.updatedBy, message),
  };
}

export function decodePlatformTeamAiQuotaItem(raw: unknown): PlatformTeamAiQuotaItem {
  const message = '团队 AI 配额条目格式无法识别，请刷新后重试。';
  const row = asRecord(raw, message);
  if (
    typeof row.teamId !== 'string' || !UUID_RE.test(row.teamId)
    || typeof row.teamName !== 'string'
    || !isNonNegativeInt(row.memberCount)
    || !isNonNegativeInt(row.eventCount)
    || typeof row.hasCustomQuota !== 'boolean'
    || !isNonNegativeInt(row.version)
    || typeof row.aiEnabled !== 'boolean'
    || !Array.isArray(row.allowedModels) || row.allowedModels.length > PLATFORM_AI_MODELS.length
    || typeof row.allowVision !== 'boolean'
    || !isNonNegativeInt(row.monthlyCallLimit)
    || typeof row.usageYm !== 'string' || !USAGE_YM_RE.test(row.usageYm)
    || !isNonNegativeInt(row.usedCalls)
    || !isNonNegativeInt(row.remainingCalls)
  ) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  const allowedModels: PlatformAiModelId[] = [];
  for (const item of row.allowedModels) {
    if (!isPlatformAiModelId(item) || allowedModels.includes(item)) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    allowedModels.push(item);
  }
  return {
    teamId: row.teamId,
    teamName: row.teamName,
    createdAt: decodeNullableString(row.createdAt, message),
    memberCount: row.memberCount,
    eventCount: row.eventCount,
    hasCustomQuota: row.hasCustomQuota,
    version: row.version,
    aiEnabled: row.aiEnabled,
    allowedModels,
    allowVision: row.allowVision,
    monthlyCallLimit: row.monthlyCallLimit,
    usageYm: row.usageYm,
    usedCalls: row.usedCalls,
    remainingCalls: row.remainingCalls,
    updatedAt: decodeNullableString(row.updatedAt, message),
  };
}

export function decodePlatformTeamAiQuotaPage(raw: unknown): PlatformTeamAiQuotaPage {
  const message = '团队 AI 配额列表格式无法识别，请刷新后重试。';
  const row = asRecord(raw, message);
  if (
    !isNonNegativeInt(row.total)
    || !isPositiveInt(row.limit)
    || !isNonNegativeInt(row.offset)
    || typeof row.usageYm !== 'string' || !USAGE_YM_RE.test(row.usageYm)
    || !Array.isArray(row.items)
  ) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  return {
    total: row.total,
    limit: row.limit,
    offset: row.offset,
    usageYm: row.usageYm,
    items: row.items.map(decodePlatformTeamAiQuotaItem),
  };
}

function decodeChannelReadiness(raw: unknown, message: string): PlatformChannelReadiness {
  const row = asRecord(raw, message);
  if (
    typeof row.supported !== 'boolean'
    || typeof row.keyConfigured !== 'boolean'
    || typeof row.routeValid !== 'boolean'
  ) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  return {
    supported: row.supported,
    keyConfigured: row.keyConfigured,
    routeValid: row.routeValid,
    effectiveModel: decodeNullableString(row.effectiveModel, message),
    defaultModel: decodeNullableString(row.defaultModel, message),
  };
}

export function decodePlatformChannelStatusResponse(raw: unknown): {
  tokenRouterKeyConfigured: boolean;
  slots: PlatformSlotReadiness[];
  features?: PlatformFeatureReadiness[];
} {
  const message = '通道密钥探测响应格式无法识别。';
  const row = asRecord(raw, message);
  if (
    row.status !== 'ok'
    || typeof row.tokenRouterKeyConfigured !== 'boolean'
    || !Array.isArray(row.slots)
    || row.slots.length > PLATFORM_AI_MODELS.length
  ) {
    throw new PlatformSuperAdminError('unknown', message);
  }
  const seen = new Set<PlatformAiModelId>();
  const slots: PlatformSlotReadiness[] = row.slots.map(entry => {
    const item = asRecord(entry, message);
    const activeChannel = item.activeChannel === undefined ? null : item.activeChannel;
    if (
      !isPlatformAiModelId(item.id)
      || seen.has(item.id)
      || typeof item.label !== 'string' || !item.label.trim()
      || typeof item.supportsVision !== 'boolean'
      || typeof item.enabled !== 'boolean'
      || (activeChannel !== null && !isPlatformAiUpstreamChannel(activeChannel))
    ) {
      throw new PlatformSuperAdminError('unknown', message);
    }
    seen.add(item.id);
    return {
      id: item.id,
      label: item.label.trim(),
      supportsVision: item.supportsVision,
      enabled: item.enabled,
      effectiveChannelOrder: decodeChannelOrder(item.effectiveChannelOrder, message),
      activeChannel,
      direct: decodeChannelReadiness(item.direct, message),
      tokenrouter: decodeChannelReadiness(item.tokenrouter, message),
    };
  });
  let features: PlatformFeatureReadiness[] | undefined;
  if (Array.isArray(row.features)) {
    const seenFeatures = new Set<PlatformAiFeatureId>();
    features = [];
    for (const entry of row.features) {
      if (!isRecord(entry) || !isPlatformAiFeatureId(entry.id) || seenFeatures.has(entry.id)) continue;
      if (!isPlatformAiModelId(entry.modelId) || typeof entry.enabled !== 'boolean' || typeof entry.overridden !== 'boolean') continue;
      const activeChannel = entry.activeChannel === undefined ? null : entry.activeChannel;
      if (activeChannel !== null && !isPlatformAiUpstreamChannel(activeChannel)) continue;
      const rawOrder = Array.isArray(entry.effectiveChannelOrder)
        ? entry.effectiveChannelOrder.filter(isPlatformAiUpstreamChannel)
        : [];
      seenFeatures.add(entry.id);
      features.push({
        id: entry.id,
        modelId: entry.modelId,
        enabled: entry.enabled,
        effectiveChannelOrder: rawOrder,
        activeChannel,
        effectiveDirectModel: decodeNullableString(entry.effectiveDirectModel, message),
        effectiveTokenRouterModel: decodeNullableString(entry.effectiveTokenRouterModel, message),
        overridden: entry.overridden,
      });
    }
  }
  return {
    tokenRouterKeyConfigured: row.tokenRouterKeyConfigured,
    slots,
    ...(features ? { features } : {}),
  };
}

function mapRpcError(error: { code?: string; message?: string }, fallbackMessage: string): PlatformSuperAdminError {
  const code = typeof error.code === 'string' ? error.code : undefined;
  if (isConflictCode(code)) {
    return new PlatformSuperAdminError(
      'conflict',
      '配置已被其他超管更新，请重新载入最新数据后再保存。',
      { rpcCode: code },
    );
  }
  if (code === '42501') {
    return new PlatformSuperAdminError(
      'forbidden',
      '当前账号不具备平台超管权限，操作已拒绝。',
      { rpcCode: code },
    );
  }
  if (code === '22023' || code === '23503') {
    return new PlatformSuperAdminError(
      'validation',
      '提交的参数格式无效或目标记录不存在，请检查后重试。',
      { rpcCode: code },
    );
  }
  if (code === 'PGRST202' || code === '42883') {
    return new PlatformSuperAdminError(
      'unavailable',
      '平台超管数据库接口尚未部署，请先完成对应迁移。',
      { rpcCode: code },
    );
  }
  return new PlatformSuperAdminError('unknown', fallbackMessage, { rpcCode: code });
}

function resolveFunctionsEndpoint(client: SupabaseClient): { endpoint: string; apikey: string | null } | null {
  const bag = client as unknown as Record<string, unknown>;
  let functionsBase: string | null = null;
  if (typeof bag.functionsUrl === 'string' && bag.functionsUrl) {
    functionsBase = bag.functionsUrl;
  } else if (bag.functionsUrl instanceof URL) {
    functionsBase = bag.functionsUrl.toString();
  } else if (typeof bag.supabaseUrl === 'string' && bag.supabaseUrl) {
    functionsBase = new URL('functions/v1', bag.supabaseUrl.replace(/\/?$/, '/')).toString();
  } else if (adminCloudConfig.status === 'configured') {
    functionsBase = new URL('functions/v1', adminCloudConfig.url.replace(/\/?$/, '/')).toString();
  }
  if (!functionsBase) return null;
  const apikey = typeof bag.supabaseKey === 'string' && bag.supabaseKey
    ? bag.supabaseKey
    : adminCloudConfig.status === 'configured'
      ? adminCloudConfig.publishableKey
      : null;
  return {
    endpoint: `${functionsBase.replace(/\/$/, '')}/${TWEET_AI_FUNCTION}`,
    apikey,
  };
}

function runWithDeadline<T>(
  signal: AbortSignal | undefined,
  action: (deadline: AbortSignal) => Promise<T>,
): Promise<T> {
  return withFieldRequestDeadline(signal ?? new AbortController().signal, action);
}

export async function checkPlatformSuperAdmin(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  return runWithDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('is_platform_super_admin')
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (error.code === 'PGRST202' || error.code === '42883' || error.code === '42501') {
        return false;
      }
      throw mapRpcError(error, '暂时无法核对平台超管身份。');
    }
    return data === true;
  });
}

export async function loadPlatformAiSettings(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): Promise<PlatformAiSettings> {
  return runWithDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('platform_admin_get_ai_settings')
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) throw mapRpcError(error, '暂时无法读取全局 AI 通道配置。');
    return decodePlatformAiSettings(data);
  });
}

export async function savePlatformAiSettings(
  client: SupabaseClient,
  userId: string,
  input: SavePlatformAiSettingsInput,
  signal?: AbortSignal,
): Promise<PlatformAiSettings> {
  const sanitizedOverrides: Record<string, PlatformAiModelOverride> = {};
  for (const id of PLATFORM_AI_MODELS) {
    const rawSlot = input.modelOverrides[id];
    if (!rawSlot) continue;
    const directModel = rawSlot.directModel !== undefined
      ? validatePlatformModelOverrideInput(rawSlot.directModel)
      : null;
    const tokenRouterModel = rawSlot.tokenRouterModel !== undefined
      ? validatePlatformModelOverrideInput(rawSlot.tokenRouterModel)
      : null;
    if (directModel || tokenRouterModel) {
      sanitizedOverrides[id] = {
        ...(directModel ? { directModel } : {}),
        ...(tokenRouterModel ? { tokenRouterModel } : {}),
      };
    }
  }

  const sanitizedChannelByModel: Record<string, PlatformAiUpstreamChannel[]> = {};
  for (const id of PLATFORM_AI_MODELS) {
    const order = input.channelOrderByModel[id];
    if (order && order.length > 0) {
      sanitizedChannelByModel[id] = [...order];
    }
  }

  const sanitizedFeatureOverrides: Record<string, PlatformAiFeatureOverride> = {};
  if (input.featureOverrides) {
    for (const fid of PLATFORM_AI_FEATURES) {
      const meta = PLATFORM_AI_FEATURE_META[fid];
      const rawFeat = input.featureOverrides[fid];
      if (!rawFeat) continue;
      const entry: PlatformAiFeatureOverride = {};
      if (rawFeat.modelId && meta.allowedModelIds.includes(rawFeat.modelId)) {
        entry.modelId = rawFeat.modelId;
      }
      const effectiveSlot = entry.modelId ?? meta.defaultModelId;
      const supportsTr = meta.supportsTokenRouter && PLATFORM_AI_MODEL_META[effectiveSlot].supportsTokenRouter;
      if (rawFeat.channelOrder && rawFeat.channelOrder.length > 0) {
        const filteredOrder = supportsTr && meta.supportsChannelOrder
          ? [...rawFeat.channelOrder]
          : rawFeat.channelOrder.filter(ch => ch === 'direct');
        if (filteredOrder.length > 0) {
          entry.channelOrder = filteredOrder;
        }
      }
      const directModel = rawFeat.directModel !== undefined
        ? validatePlatformModelOverrideInput(rawFeat.directModel)
        : null;
      if (directModel) entry.directModel = directModel;
      const tokenRouterModel = supportsTr && rawFeat.tokenRouterModel !== undefined
        ? validatePlatformModelOverrideInput(rawFeat.tokenRouterModel)
        : null;
      if (tokenRouterModel) entry.tokenRouterModel = tokenRouterModel;
      if (entry.modelId || entry.channelOrder || entry.directModel || entry.tokenRouterModel) {
        sanitizedFeatureOverrides[fid] = entry;
      }
    }
  }

  return runWithDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const rpcArgs: Record<string, unknown> = {
      p_expected_version: input.expectedVersion,
      p_model_order: [...input.modelOrder],
      p_enabled_models: [...input.enabledModels],
      p_default_channel_order: [...input.defaultChannelOrder],
      p_channel_order_by_model: sanitizedChannelByModel,
      p_model_overrides: sanitizedOverrides,
      ...(input.featureOverrides !== undefined ? { p_feature_overrides: sanitizedFeatureOverrides } : {}),
    };
    const { data, error } = await client
      .rpc('platform_admin_update_ai_settings', rpcArgs)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) throw mapRpcError(error, '保存全局 AI 通道配置失败，请稍后重试。');
    return decodePlatformAiSettings(data);
  });
}

export async function listPlatformTeamAiQuotas(
  client: SupabaseClient,
  userId: string,
  options: { search?: string; limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<PlatformTeamAiQuotaPage> {
  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  const search = options.search?.trim() || null;
  return runWithDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('platform_admin_list_team_ai_quotas', {
        p_search: search,
        p_limit: limit,
        p_offset: offset,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) throw mapRpcError(error, '暂时无法读取团队 AI 配额列表。');
    return decodePlatformTeamAiQuotaPage(data);
  });
}

export async function savePlatformTeamAiQuota(
  client: SupabaseClient,
  userId: string,
  input: SavePlatformTeamAiQuotaInput,
  signal?: AbortSignal,
): Promise<PlatformTeamAiQuotaItem> {
  if (!UUID_RE.test(input.teamId)) {
    throw new PlatformSuperAdminError('validation', '团队标识格式无效。');
  }
  if (!Number.isSafeInteger(input.monthlyCallLimit) || input.monthlyCallLimit < 0) {
    throw new PlatformSuperAdminError('validation', '月度调用上限须为不小于 0 的整数。');
  }
  return runWithDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('platform_admin_update_team_ai_quota', {
        p_team_id: input.teamId,
        p_expected_version: input.expectedVersion,
        p_ai_enabled: input.aiEnabled,
        p_allowed_models: [...input.allowedModels],
        p_allow_vision: input.allowVision,
        p_monthly_call_limit: input.monthlyCallLimit,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) throw mapRpcError(error, '保存团队 AI 配额失败，请稍后重试。');
    return decodePlatformTeamAiQuotaItem(data);
  });
}

export async function fetchPlatformAiChannelStatus(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): Promise<PlatformChannelStatusResult> {
  signal?.throwIfAborted();
  const target = resolveFunctionsEndpoint(client);
  if (!target) {
    return {
      available: false,
      reason: '未配置云端 Edge Function 地址，暂不显示实时密钥就绪探测。',
    };
  }

  let bearer: string;
  try {
    bearer = await mapRequestBearer(client, userId, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      available: false,
      reason: '当前登录会话不可用，暂未能探测边缘函数通道状态。',
    };
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: bearer,
    };
    if (target.apikey) {
      headers.apikey = target.apikey;
    }
    const response = await runWithDeadline<Response>(signal, async deadline => {
      return await fetch(target.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'platform_channel_status' }),
        cache: 'no-store',
        signal: deadline,
      });
    });

    if (!response.ok) {
      if (response.status === 400 || response.status === 404 || response.status === 405) {
        return {
          available: false,
          reason: '边缘函数尚未部署通道状态探测接口（不影响下方数据库配置的读取与保存）。',
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          available: false,
          reason: '边缘函数通道探测鉴权未通过，请确认登录会话与超管身份。',
        };
      }
      return {
        available: false,
        reason: `通道探测服务暂时不可用（HTTP ${response.status}），可照常编辑并保存配置。`,
      };
    }

    const payload: unknown = await response.json();
    const decoded = decodePlatformChannelStatusResponse(payload);
    return {
      available: true,
      tokenRouterKeyConfigured: decoded.tokenRouterKeyConfigured,
      slots: decoded.slots,
      ...(decoded.features ? { features: decoded.features } : {}),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      available: false,
      reason: '无法连接通道状态探测接口，已自动降级为仅数据库治理模式。',
    };
  }
}
