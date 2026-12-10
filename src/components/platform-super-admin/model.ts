import { type PlatformAiModelId, type PlatformAiUpstreamChannel, type PlatformAiChannelOrderPreset, type PlatformTeamAiQuotaItem, PLATFORM_AI_CHANNEL_ORDER_PRESETS, PlatformSuperAdminError, validatePlatformModelOverrideInput, PLATFORM_AI_MODELS, channelOrderKey, type PlatformAiSettings, PLATFORM_AI_MODEL_META, type PlatformChannelReadiness } from '../../lib/platform-super-admin.ts';

export type ModelId = PlatformAiModelId;
export type Channel = PlatformAiUpstreamChannel;
export type PresetKey = PlatformAiChannelOrderPreset['key'];
export type LoadState = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error';
export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';
export type OverrideField = 'direct' | 'tokenRouter';
export type FieldErrors = Record<string, string>;

export type OverrideDraft = { direct: string; tokenRouter: string };

export type RoutingDraft = {
  modelOrder: ModelId[];
  enabledModels: ModelId[];
  defaultChannelOrder: Channel[];
  channelOrderByModel: Partial<Record<ModelId, Channel[]>>;
  overrides: Record<ModelId, OverrideDraft>;
};

export type QuotaDraft = {
  aiEnabled: boolean;
  allowVision: boolean;
  limitText: string;
  allowedModels: ModelId[];
};

export type QuotaEditorState = {
  open: boolean;
  item: PlatformTeamAiQuotaItem;
  draft: QuotaDraft;
};

export type QuotaQuery = { search: string; offset: number };

export const PRESETS = PLATFORM_AI_CHANNEL_ORDER_PRESETS;
export const TEAM_PAGE_LIMIT = 20;
export const QUOTA_LIMIT_PRESETS = [0, 200, 500, 2000] as const;
export const NOTICE_TIMEOUT_MS = 6000;

export function describeError(error: unknown, fallback: string): string {
  if (error instanceof PlatformSuperAdminError) return error.message;
  return fallback;
}

export function overrideError(raw: string): string | null {
  try {
    validatePlatformModelOverrideInput(raw);
    return null;
  } catch (error) {
    return describeError(error, '模型标识符格式无效。');
  }
}

export function fieldKey(id: ModelId, field: OverrideField): string {
  return `${id}:${field}`;
}

export function mapModels<T>(fn: (id: ModelId) => T): Record<ModelId, T> {
  return Object.fromEntries(PLATFORM_AI_MODELS.map(id => [id, fn(id)])) as Record<ModelId, T>;
}

export function findPreset(order: readonly Channel[] | undefined): PlatformAiChannelOrderPreset | undefined {
  if (!order || order.length === 0) return undefined;
  const key = channelOrderKey(order);
  return PRESETS.find(preset => channelOrderKey(preset.order) === key);
}

export function presetByKey(key: string): PlatformAiChannelOrderPreset | undefined {
  return PRESETS.find(preset => preset.key === key);
}

export function isPresetKey(value: string): value is PresetKey {
  return PRESETS.some(preset => preset.key === value);
}

export function channelLabel(channel: Channel): string {
  return channel === 'direct' ? '直连' : 'TokenRouter';
}

export function describeOrder(order: readonly Channel[]): string {
  if (order.length === 0) return '无可用通道';
  return findPreset(order)?.shortLabel ?? order.map(channelLabel).join(' -> ');
}

export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

export function formatCount(value: number): string {
  return value.toLocaleString('zh-CN');
}

export function formatYm(ym: string): string {
  const [year, month] = ym.split('-');
  if (!year || !month) return ym;
  return `${year} 年 ${Number(month)} 月`;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function draftFromSettings(settings: PlatformAiSettings): RoutingDraft {
  const channelOrderByModel: Partial<Record<ModelId, Channel[]>> = {};
  for (const id of PLATFORM_AI_MODELS) {
    const order = settings.channelOrderByModel[id];
    if (order && order.length > 0) channelOrderByModel[id] = [...order];
  }
  return {
    modelOrder: [...settings.modelOrder],
    enabledModels: settings.modelOrder.filter(id => settings.enabledModels.includes(id)),
    defaultChannelOrder: [...settings.defaultChannelOrder],
    channelOrderByModel,
    overrides: mapModels(id => ({
      direct: settings.modelOverrides[id]?.directModel ?? '',
      tokenRouter: settings.modelOverrides[id]?.tokenRouterModel ?? '',
    })),
  };
}

export function draftSignature(draft: RoutingDraft): string {
  return JSON.stringify({
    modelOrder: draft.modelOrder,
    enabled: PLATFORM_AI_MODELS.filter(id => draft.enabledModels.includes(id)),
    defaultOrder: channelOrderKey(draft.defaultChannelOrder),
    byModel: PLATFORM_AI_MODELS.map(id => {
      const order = draft.channelOrderByModel[id];
      return order && order.length > 0 ? channelOrderKey(order) : '';
    }),
    overrides: PLATFORM_AI_MODELS.map(id => [
      draft.overrides[id].direct.trim(),
      PLATFORM_AI_MODEL_META[id].supportsTokenRouter ? draft.overrides[id].tokenRouter.trim() : '',
    ]),
  });
}

export function effectiveDraftOrder(draft: RoutingDraft, id: ModelId): Channel[] {
  const order = draft.channelOrderByModel[id] ?? draft.defaultChannelOrder;
  return PLATFORM_AI_MODEL_META[id].supportsTokenRouter
    ? [...order]
    : order.filter(channel => channel === 'direct');
}

export function quotaDraftFrom(item: PlatformTeamAiQuotaItem): QuotaDraft {
  return {
    aiEnabled: item.aiEnabled,
    allowVision: item.allowVision,
    limitText: String(item.monthlyCallLimit),
    allowedModels: PLATFORM_AI_MODELS.filter(id => item.allowedModels.includes(id)),
  };
}

export function parseLimit(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function quotaDraftChanged(item: PlatformTeamAiQuotaItem, draft: QuotaDraft): boolean {
  const limit = parseLimit(draft.limitText);
  if (limit === null) return true;
  const allowedA = PLATFORM_AI_MODELS.filter(id => item.allowedModels.includes(id)).join(',');
  const allowedB = PLATFORM_AI_MODELS.filter(id => draft.allowedModels.includes(id)).join(',');
  return item.aiEnabled !== draft.aiEnabled
    || item.allowVision !== draft.allowVision
    || item.monthlyCallLimit !== limit
    || allowedA !== allowedB;
}

export function usagePercent(used: number, limit: number): number {
  if (limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export function usageTone(item: PlatformTeamAiQuotaItem): Tone {
  if (!item.aiEnabled) return 'neutral';
  if (item.monthlyCallLimit === 0) return item.usedCalls > 0 ? 'danger' : 'neutral';
  if (item.usedCalls >= item.monthlyCallLimit) return 'danger';
  if (item.usedCalls / item.monthlyCallLimit >= 0.8) return 'warn';
  return 'ok';
}

export function directReadiness(readiness: PlatformChannelReadiness | undefined): { tone: Tone; label: string } {
  if (!readiness) return { tone: 'neutral', label: '未探测' };
  if (!readiness.keyConfigured) return { tone: 'warn', label: '未配置' };
  if (!readiness.routeValid) return { tone: 'danger', label: '异常' };
  return { tone: 'ok', label: '已配置' };
}

export function tokenRouterReadiness(
  readiness: PlatformChannelReadiness | undefined,
  supported: boolean,
): { tone: Tone; label: string } {
  if (!supported) return { tone: 'neutral', label: '不支持' };
  if (!readiness) return { tone: 'neutral', label: '未探测' };
  if (!readiness.supported) return { tone: 'neutral', label: '不支持' };
  if (!readiness.keyConfigured) return { tone: 'warn', label: '未配置' };
  if (!readiness.routeValid) return { tone: 'danger', label: '异常' };
  return { tone: 'ok', label: '已配置' };
}
