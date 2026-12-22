import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import { customerNameKey } from './customer-selection-memory.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export const TEAM_CUSTOMER_PRESET_MAX_COUNT = 200;
export const TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH = 200;

export type TeamCustomerPreset = {
  id: string;
  displayName: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type TeamCustomerPresetDraft = {
  id?: string;
  displayName: string;
};

export type TeamCustomerPresetsSnapshot = {
  teamId: string;
  revision: number;
  canManage: boolean;
  presets: TeamCustomerPreset[];
  unsupported?: boolean;
};

export type TeamCustomerPresetsScope = {
  teamId: string;
  userId: string;
};

export type SaveTeamCustomerPresetsInput = {
  operationId?: string;
  expectedRevision: number;
  presets: readonly TeamCustomerPresetDraft[];
};

export type CustomerCandidateSource = 'team' | 'event' | 'both';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F]/u;
const TRIM_EDGE_RE = /^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/gu;

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value));
}

function isRpcNotDeployedError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = (error.message ?? '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('could not find the function');
}

export class TeamCustomerPresetAccessError extends Error {
  constructor(message = '仅团队拥有者与管理者可维护团队常用客户名。') {
    super(message);
    this.name = 'TeamCustomerPresetAccessError';
  }
}

export class TeamCustomerPresetConflictError extends Error {
  constructor(message = '团队常用客户名已被其他管理者更新，请刷新后重试。') {
    super(message);
    this.name = 'TeamCustomerPresetConflictError';
  }
}

export class TeamCustomerPresetDuplicateError extends Error {
  constructor(message = '常用客户名列表存在重复项，请去重后保存。') {
    super(message);
    this.name = 'TeamCustomerPresetDuplicateError';
  }
}

export class TeamCustomerPresetLimitError extends Error {
  constructor(message = `每个团队最多可维护 ${TEAM_CUSTOMER_PRESET_MAX_COUNT} 个常用客户名。`) {
    super(message);
    this.name = 'TeamCustomerPresetLimitError';
  }
}

export function trimTeamCustomerPresetName(raw: string): string {
  return raw.replace(TRIM_EDGE_RE, '');
}

export function validateTeamCustomerPresetName(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (CONTROLS_RE.test(raw)) {
    return { ok: false, error: '客户名不能包含换行或控制字符。' };
  }
  const value = trimTeamCustomerPresetName(raw);
  if (!value) {
    return { ok: false, error: '请输入客户名。' };
  }
  if ([...value].length > TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH) {
    return { ok: false, error: `客户名最多 ${TEAM_CUSTOMER_PRESET_MAX_NAME_LENGTH} 个字符。` };
  }
  return { ok: true, value };
}

export function validateTeamCustomerPresetList(
  drafts: readonly TeamCustomerPresetDraft[],
): { ok: true; items: TeamCustomerPresetDraft[] } | { ok: false; index?: number; error: string } {
  if (drafts.length > TEAM_CUSTOMER_PRESET_MAX_COUNT) {
    return { ok: false, error: `最多支持 ${TEAM_CUSTOMER_PRESET_MAX_COUNT} 个常用客户名。` };
  }
  const seenKeys = new Set<string>();
  const items: TeamCustomerPresetDraft[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const draft = drafts[i]!;
    const check = validateTeamCustomerPresetName(draft.displayName);
    if (!check.ok) {
      return { ok: false, index: i, error: check.error };
    }
    const key = check.value.toLowerCase();
    if (seenKeys.has(key)) {
      return { ok: false, index: i, error: `客户名「${check.value}」已存在，请勿重复添加。` };
    }
    seenKeys.add(key);
    items.push(draft.id ? { id: draft.id, displayName: check.value } : { displayName: check.value });
  }
  return { ok: true, items };
}

export function reorderTeamCustomerPresets<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex
    || fromIndex < 0 || fromIndex >= items.length
    || toIndex < 0 || toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function classifyCustomerCandidateSource(
  name: string,
  teamCustomerKeys: ReadonlySet<string>,
  eventCustomerCounts?: ReadonlyMap<string, number>,
): CustomerCandidateSource {
  const key = customerNameKey(name);
  if (!key) return 'event';
  const isTeam = teamCustomerKeys.has(key);
  if (!isTeam) return 'event';
  const count = eventCustomerCounts?.get(key) ?? 0;
  return count > 0 ? 'both' : 'team';
}

function decodePresetRow(value: unknown, message: string): TeamCustomerPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== 'string' || !UUID_RE.test(row.id)
    || typeof row.displayName !== 'string' || !trimTeamCustomerPresetName(row.displayName)
    || typeof row.sortOrder !== 'number' || !Number.isSafeInteger(row.sortOrder) || row.sortOrder < 0
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
  ) {
    throw new Error(message);
  }
  return {
    id: row.id,
    displayName: row.displayName,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function decodeSnapshot(data: unknown, expectedTeamId: string): TeamCustomerPresetsSnapshot {
  const message = '团队常用客户名资料无法识别，请刷新重试。';
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(message);
  const row = data as Record<string, unknown>;
  if (
    typeof row.teamId !== 'string' || row.teamId.toLowerCase() !== expectedTeamId.toLowerCase()
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0
    || typeof row.canManage !== 'boolean'
    || !Array.isArray(row.presets)
  ) {
    throw new Error(message);
  }
  const seen = new Set<string>();
  const presets = row.presets.map(item => {
    const decoded = decodePresetRow(item, message);
    const idKey = decoded.id.toLowerCase();
    if (seen.has(idKey)) throw new Error(message);
    seen.add(idKey);
    return decoded;
  });
  return {
    teamId: row.teamId,
    revision: row.revision,
    canManage: row.canManage,
    presets,
  };
}

function mapRpcError(error: { code?: string; message?: string }, action: 'list' | 'save'): never {
  const code = error.code ?? '';
  if (code === '42501') {
    throw new TeamCustomerPresetAccessError(
      action === 'list'
        ? '当前账号无权读取该团队的常用客户名。'
        : '仅团队拥有者与管理者可维护团队常用客户名。',
    );
  }
  if (isConflictCode(code)) {
    throw new TeamCustomerPresetConflictError();
  }
  if (code === '23505') {
    throw new TeamCustomerPresetDuplicateError();
  }
  if (code === '23514') {
    throw new TeamCustomerPresetLimitError();
  }
  if (code === '22023') {
    throw new Error('请核对客户名格式（1–200 字，不含控制字符）后重试。');
  }
  throw new Error(
    action === 'list'
      ? '暂时无法读取团队常用客户名，请稍后重试。'
      : '团队常用客户名保存结果尚未确认，请刷新核对后重试。',
  );
}

export async function listTeamCustomerPresets(
  client: SupabaseClient,
  scope: TeamCustomerPresetsScope,
  signal?: AbortSignal,
): Promise<TeamCustomerPresetsSnapshot> {
  signal?.throwIfAborted();
  const { teamId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(userId)) {
    throw new Error('团队或账号编号无效。');
  }
  const lifetime = signal ?? new AbortController().signal;
  return withFieldRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const request = client.rpc('list_team_customer_presets', { p_team_id: teamId });
    const response = typeof request.setHeader === 'function'
      ? await request.setHeader('Authorization', bearer).abortSignal(deadline)
      : await request;
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (response.error) {
      if (isRpcNotDeployedError(response.error)) {
        return { teamId, revision: 0, canManage: false, presets: [], unsupported: true };
      }
      mapRpcError(response.error, 'list');
    }
    return decodeSnapshot(response.data, teamId);
  });
}

export async function saveTeamCustomerPresets(
  client: SupabaseClient,
  scope: TeamCustomerPresetsScope,
  input: SaveTeamCustomerPresetsInput,
  signal?: AbortSignal,
): Promise<TeamCustomerPresetsSnapshot> {
  signal?.throwIfAborted();
  const { teamId, userId } = scope;
  if (!UUID_RE.test(teamId) || !UUID_RE.test(userId)) {
    throw new Error('团队或账号编号无效。');
  }
  const validated = validateTeamCustomerPresetList(input.presets);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const opId = input.operationId ?? operationId();
  const payload = validated.items.map(item => (
    item.id ? { id: item.id, displayName: item.displayName } : { displayName: item.displayName }
  ));
  const lifetime = signal ?? new AbortController().signal;
  return withFieldRequestDeadline(lifetime, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const request = client.rpc('save_team_customer_presets', {
      p_team_id: teamId,
      p_operation_id: opId,
      p_expected_revision: input.expectedRevision,
      p_presets: payload,
    });
    const response = typeof request.setHeader === 'function'
      ? await request.setHeader('Authorization', bearer).abortSignal(deadline)
      : await request;
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (response.error) {
      mapRpcError(response.error, 'save');
    }
    return decodeSnapshot(response.data, teamId);
  });
}
