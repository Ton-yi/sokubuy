import { createContext, createElement, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  clonePriorityDisplayTiers,
  decodeResolvedPriorityDisplayStyle,
  DEFAULT_EVENT_PRIORITY_MODE,
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  FIVE_TIER_PRIORITIES,
  isPriorityDisplayPreset,
  isPriorityDisplayTone,
  isValidPriorityDisplayStyleName,
  isValidPriorityDisplayTiers,
  MAX_TEAM_PRIORITY_DISPLAY_STYLES,
  normalizeResolvedPriorityDisplayStyle,
  resolvePriorityDisplayTier,
  resolvePriorityLabel,
  shouldShowPriority,
  validatePriorityDisplayStyleName,
  validatePriorityDisplayTierLabel,
  type DemandPriority,
  type EventPriorityMode,
  type PriorityDisplayPreset,
  type PriorityDisplayTierConfig,
  type PriorityDisplayTiers,
  type PriorityDisplayTone,
  type ResolvedPriorityDisplayStyle,
  type TeamPriorityDisplayStyle,
} from '../domain/priority.ts';
import { DEFAULT_LOCALE, getLocale, subscribeLocale, type SupportedLocale } from '../i18n/index.ts';
import { isConflictCode } from './conflict-code.ts';
import { mapRequestBearer } from './map-request-auth.ts';

async function withRequestDeadline<T>(
  lifetime: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 15_000,
): Promise<T> {
  lifetime.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort(lifetime.reason);
  const timer = setTimeout(() => request.abort(new Error('连接超时，未及时收到服务器响应。')), timeoutMs);
  lifetime.addEventListener('abort', cancel, { once: true });
  const stopped = new Promise<never>((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });
  try {
    return await Promise.race([stopped, run(request.signal)]);
  } finally {
    clearTimeout(timer);
    lifetime.removeEventListener('abort', cancel);
  }
}

export { decodeResolvedPriorityDisplayStyle };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value));
}

function isRpcNotDeployedError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = (error.message ?? '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('could not find the function');
}

export class PriorityDisplayStyleAccessError extends Error {
  constructor(message = '当前账号无权管理优先级展示样式。') {
    super(message);
    this.name = 'PriorityDisplayStyleAccessError';
  }
}

export class PriorityDisplayStyleConflictError extends Error {
  constructor(message = '该优先级样式已被其他管理员修改，请刷新后再保存。') {
    super(message);
    this.name = 'PriorityDisplayStyleConflictError';
  }
}

export class PriorityDisplayStyleLimitError extends Error {
  constructor(message = `每个团队最多可创建 ${MAX_TEAM_PRIORITY_DISPLAY_STYLES} 套自定义优先级样式。`) {
    super(message);
    this.name = 'PriorityDisplayStyleLimitError';
  }
}

export type TeamPriorityDisplayStylesSnapshot = {
  teamId: string;
  canManage: boolean;
  styles: TeamPriorityDisplayStyle[];
  unsupported?: boolean;
};

export type PriorityDisplayStyleScope = {
  teamId: string;
  userId: string;
};

export type EventPriorityDisplayStyleScope = {
  teamId: string;
  eventId: string;
  userId: string;
};

export type UpsertTeamPriorityDisplayStyleInput = {
  styleId?: string | null;
  name: string;
  tiers: PriorityDisplayTiers;
  expectedRevision?: number | null;
};

export type UpdateEventPriorityDisplayStyleInput = {
  preset: PriorityDisplayPreset;
  styleId?: string | null;
};

export function decodeTeamPriorityDisplayStyle(
  value: unknown,
  expectedTeamId?: string,
  message = '团队优先级样式资料无法识别，请刷新重试。',
): TeamPriorityDisplayStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== 'string' || !UUID_RE.test(row.id)
    || typeof row.teamId !== 'string' || !UUID_RE.test(row.teamId)
    || (expectedTeamId && row.teamId.toLowerCase() !== expectedTeamId.toLowerCase())
    || !isValidPriorityDisplayStyleName(row.name)
    || !isValidPriorityDisplayTiers(row.tiers)
    || typeof row.sortOrder !== 'number' || !Number.isSafeInteger(row.sortOrder) || row.sortOrder < 0
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
  ) {
    throw new Error(message);
  }
  return {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    tiers: clonePriorityDisplayTiers(row.tiers),
    sortOrder: row.sortOrder,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapStyleRpcError(
  error: { code?: string; message?: string },
  action: 'list' | 'upsert' | 'delete' | 'event',
): never {
  const code = error.code ?? '';
  if (code === '42501') {
    throw new PriorityDisplayStyleAccessError(
      action === 'event'
        ? '只有活动管理者可以修改活动优先级展示样式。'
        : action === 'list'
          ? '当前账号无权读取该团队的优先级展示样式。'
          : '仅团队拥有者与管理者可维护团队自定义优先级样式。',
    );
  }
  if (isConflictCode(code)) {
    throw new PriorityDisplayStyleConflictError();
  }
  if (code === '23514') {
    throw new PriorityDisplayStyleLimitError();
  }
  if (code === '22023') {
    if (action === 'event') {
      throw new Error('所选优先级展示样式无效或已被删除，请刷新列表后重试。');
    }
    if (action === 'delete') {
      throw new Error('该自定义优先级样式不存在或已被删除，请刷新列表。');
    }
    throw new Error('请核对样式名称（1–40 字）与全部 5 档短标签（1–8 字）及配色设置。');
  }
  throw new Error(
    action === 'list'
      ? '暂时无法读取团队优先级样式，请稍后重试。'
      : action === 'delete'
        ? '删除团队优先级样式失败，请刷新核对。'
        : action === 'event'
          ? '活动优先级展示样式保存结果尚未确认，请刷新核对。'
          : '保存团队优先级样式失败，请稍后重试。',
  );
}

export async function listTeamPriorityDisplayStyles(
  client: SupabaseClient,
  scope: PriorityDisplayStyleScope,
  signal?: AbortSignal,
): Promise<TeamPriorityDisplayStylesSnapshot> {
  signal?.throwIfAborted();
  const { teamId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(userId)) {
    throw new Error('团队或账号编号无效。');
  }
  const lifetime = signal ?? new AbortController().signal;
  return withRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('list_team_priority_display_styles', { p_team_id: teamId })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        return { teamId, canManage: false, styles: [], unsupported: true };
      }
      mapStyleRpcError(error, 'list');
    }
    const message = '团队优先级样式列表资料无法识别，请刷新重试。';
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(message);
    const row = data as Record<string, unknown>;
    if (
      typeof row.teamId !== 'string' || row.teamId.toLowerCase() !== teamId.toLowerCase()
      || typeof row.canManage !== 'boolean'
      || !Array.isArray(row.styles)
    ) {
      throw new Error(message);
    }
    const seen = new Set<string>();
    const styles = row.styles.map(item => {
      const decoded = decodeTeamPriorityDisplayStyle(item, teamId, message);
      if (seen.has(decoded.id.toLowerCase())) throw new Error(message);
      seen.add(decoded.id.toLowerCase());
      return decoded;
    });
    return { teamId: row.teamId, canManage: row.canManage, styles };
  });
}

export async function upsertTeamPriorityDisplayStyle(
  client: SupabaseClient,
  scope: PriorityDisplayStyleScope,
  input: UpsertTeamPriorityDisplayStyleInput,
  signal?: AbortSignal,
): Promise<TeamPriorityDisplayStyle> {
  signal?.throwIfAborted();
  const { teamId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(userId)) {
    throw new Error('团队或账号编号无效。');
  }
  if (input.styleId !== undefined && input.styleId !== null && !UUID_RE.test(input.styleId)) {
    throw new Error('优先级样式编号无效。');
  }
  const nameCheck = validatePriorityDisplayStyleName(input.name);
  if (!nameCheck.ok) throw new Error(nameCheck.error);
  const sanitizedTiers = {} as PriorityDisplayTiers;
  for (const tier of FIVE_TIER_PRIORITIES) {
    const rawTier = input.tiers?.[tier];
    if (!rawTier || typeof rawTier.label !== 'string') {
      throw new Error('请填写全部 5 个档位的显示标签。');
    }
    const labelCheck = validatePriorityDisplayTierLabel(rawTier.label);
    if (!labelCheck.ok) throw new Error(labelCheck.error);
    if (!isPriorityDisplayTone(rawTier.tone)) {
      throw new Error('请选择有效的档位配色。');
    }
    sanitizedTiers[tier] = { label: labelCheck.value, tone: rawTier.tone };
  }
  if (
    input.expectedRevision !== undefined
    && input.expectedRevision !== null
    && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
  ) {
    throw new Error('样式版本号无效，请刷新后重试。');
  }

  const lifetime = signal ?? new AbortController().signal;
  return withRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('upsert_team_priority_display_style', {
        p_team_id: teamId,
        p_style_id: input.styleId ?? null,
        p_name: nameCheck.value,
        p_tiers: sanitizedTiers,
        ...(input.expectedRevision !== undefined ? { p_expected_revision: input.expectedRevision } : {}),
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        throw new Error('当前数据库尚未升级优先级展示样式功能，请待迁移应用后再试。');
      }
      mapStyleRpcError(error, 'upsert');
    }
    return decodeTeamPriorityDisplayStyle(data, teamId);
  });
}

export async function deleteTeamPriorityDisplayStyle(
  client: SupabaseClient,
  scope: PriorityDisplayStyleScope,
  styleId: string,
  signal?: AbortSignal,
): Promise<{ deletedId: string; resetEventCount: number }> {
  signal?.throwIfAborted();
  const { teamId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(userId) || !UUID_RE.test(styleId)) {
    throw new Error('团队、账号或样式编号无效。');
  }
  const lifetime = signal ?? new AbortController().signal;
  return withRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('delete_team_priority_display_style', {
        p_team_id: teamId,
        p_style_id: styleId,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        throw new Error('当前数据库尚未升级优先级展示样式功能，请待迁移应用后再试。');
      }
      mapStyleRpcError(error, 'delete');
    }
    if (
      !data || typeof data !== 'object' || Array.isArray(data)
      || typeof (data as Record<string, unknown>).deletedId !== 'string'
      || ((data as Record<string, unknown>).deletedId as string).toLowerCase() !== styleId.toLowerCase()
      || typeof (data as Record<string, unknown>).resetEventCount !== 'number'
      || !Number.isSafeInteger((data as Record<string, unknown>).resetEventCount)
      || ((data as Record<string, unknown>).resetEventCount as number) < 0
    ) {
      throw new Error('删除优先级样式的结果尚未确认，请刷新核对。');
    }
    const row = data as { deletedId: string; resetEventCount: number };
    return { deletedId: row.deletedId, resetEventCount: row.resetEventCount };
  });
}

export async function updateEventPriorityDisplayStyle(
  client: SupabaseClient,
  scope: EventPriorityDisplayStyleScope,
  input: UpdateEventPriorityDisplayStyleInput,
  signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; priorityDisplayStyle: ResolvedPriorityDisplayStyle }> {
  signal?.throwIfAborted();
  const { teamId, eventId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(eventId) || !UUID_RE.test(userId)) {
    throw new Error('请选择有效的活动。');
  }
  if (!isPriorityDisplayPreset(input.preset)) {
    throw new Error('请选择有效的优先级展示样式。');
  }
  const styleId = input.preset === 'custom' ? (input.styleId ?? null) : null;
  if (input.preset === 'custom' && (!styleId || !UUID_RE.test(styleId))) {
    throw new Error('请选择一个有效的团队自定义样式。');
  }
  if (input.preset !== 'custom' && input.styleId !== undefined && input.styleId !== null) {
    throw new Error('内置预设样式不能关联团队自定义样式编号。');
  }

  const lifetime = signal ?? new AbortController().signal;
  return withRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc('update_event_priority_display_style', {
        p_team_id: teamId,
        p_event_id: eventId,
        p_preset: input.preset,
        p_style_id: styleId,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        throw new Error('当前数据库尚未升级优先级展示样式功能，请待迁移应用后再试。');
      }
      mapStyleRpcError(error, 'event');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('活动优先级展示样式保存结果尚未确认，请刷新核对。');
    }
    const row = data as Record<string, unknown>;
    if (
      typeof row.teamId !== 'string' || row.teamId.toLowerCase() !== teamId.toLowerCase()
      || typeof row.eventId !== 'string' || row.eventId.toLowerCase() !== eventId.toLowerCase()
    ) {
      throw new Error('活动优先级展示样式保存结果尚未确认，请刷新核对。');
    }
    const priorityDisplayStyle = decodeResolvedPriorityDisplayStyle(
      row.priorityDisplayStyle,
      '活动优先级展示样式保存结果尚未确认，请刷新核对。',
    );
    return { teamId: row.teamId, eventId: row.eventId, priorityDisplayStyle };
  });
}

/* --------------------------------------------------------------------------
 * React Context Provider & Hook (usable in plain .ts via createElement)
 * -------------------------------------------------------------------------- */

export type PriorityDisplayStyleContextValue = {
  mode: EventPriorityMode;
  style: ResolvedPriorityDisplayStyle;
  locale: SupportedLocale;
  isVisible: boolean;
  resolveTier: (
    tier: DemandPriority,
    overrides?: {
      mode?: EventPriorityMode;
      style?: ResolvedPriorityDisplayStyle | null;
      locale?: SupportedLocale;
    },
  ) => PriorityDisplayTierConfig;
  resolveLabel: (
    tier: DemandPriority,
    options?: {
      mode?: EventPriorityMode;
      style?: ResolvedPriorityDisplayStyle | null;
      locale?: SupportedLocale;
      variant?: 'short' | 'label' | 'verbose';
    },
  ) => string;
  resolveTone: (
    tier: DemandPriority,
    overrides?: {
      mode?: EventPriorityMode;
      style?: ResolvedPriorityDisplayStyle | null;
      locale?: SupportedLocale;
    },
  ) => PriorityDisplayTone;
};

export type PriorityDisplayStyleProviderProps = {
  mode?: EventPriorityMode;
  style?: ResolvedPriorityDisplayStyle | null;
  locale?: SupportedLocale;
  children?: ReactNode;
};

function buildContextValue(
  mode: EventPriorityMode,
  style: ResolvedPriorityDisplayStyle,
  locale: SupportedLocale,
): PriorityDisplayStyleContextValue {
  return {
    mode,
    style,
    locale,
    isVisible: shouldShowPriority(mode),
    resolveTier: (tier, overrides) => resolvePriorityDisplayTier(
      tier,
      overrides?.mode ?? mode,
      overrides?.style !== undefined ? overrides.style : style,
      overrides?.locale ?? locale,
    ),
    resolveLabel: (tier, options) => resolvePriorityLabel(tier, {
      mode: options?.mode ?? mode,
      style: options?.style !== undefined ? options.style : style,
      locale: options?.locale ?? locale,
      variant: options?.variant ?? 'short',
    }),
    resolveTone: (tier, overrides) => resolvePriorityDisplayTier(
      tier,
      overrides?.mode ?? mode,
      overrides?.style !== undefined ? overrides.style : style,
      overrides?.locale ?? locale,
    ).tone,
  };
}

const PriorityDisplayStyleContext = createContext<PriorityDisplayStyleContextValue | null>(null);

function safeGetLocale(): SupportedLocale {
  if (typeof window !== 'undefined' && !window.location) return DEFAULT_LOCALE;
  try {
    return getLocale();
  } catch {
    return DEFAULT_LOCALE;
  }
}

function safeSubscribeLocale(listener: () => void): () => void {
  if (typeof window !== 'undefined' && !window.location) return () => {};
  try {
    return subscribeLocale(listener);
  } catch {
    return () => {};
  }
}

function useSafeLocale(): SupportedLocale {
  return useSyncExternalStore(safeSubscribeLocale, safeGetLocale, safeGetLocale);
}

export function PriorityDisplayStyleProvider({
  mode = DEFAULT_EVENT_PRIORITY_MODE,
  style,
  locale: explicitLocale,
  children,
}: PriorityDisplayStyleProviderProps) {
  const activeLocale = useSafeLocale();
  const resolvedLocale = explicitLocale ?? activeLocale;
  const normalizedStyle = useMemo(
    () => normalizeResolvedPriorityDisplayStyle(style),
    [style],
  );
  const value = useMemo(
    () => buildContextValue(mode, normalizedStyle, resolvedLocale),
    [mode, normalizedStyle, resolvedLocale],
  );
  return createElement(PriorityDisplayStyleContext.Provider, { value }, children);
}

export function usePriorityDisplayStyle(): PriorityDisplayStyleContextValue {
  const ctx = useContext(PriorityDisplayStyleContext);
  const locale = useSafeLocale();
  return useMemo(
    () => ctx ?? buildContextValue(DEFAULT_EVENT_PRIORITY_MODE, DEFAULT_PRIORITY_DISPLAY_STYLE, locale),
    [ctx, locale],
  );
}
