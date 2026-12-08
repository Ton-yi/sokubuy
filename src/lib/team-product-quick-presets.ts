import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type ProductQuickPresetApplyMode = 'overwrite' | 'prefix' | 'suffix';

export type ProductQuickPreset = {
  id: string;
  sortOrder: number;
  shortLabel: string;
  fillText: string;
  applyMode: ProductQuickPresetApplyMode;
};

export type ProductQuickPresetDraft = {
  id?: string;
  shortLabel: string;
  fillText: string;
  applyMode: ProductQuickPresetApplyMode;
};

export type TeamProductQuickPresetsSnapshot = {
  teamId: string;
  revision: number;
  canManage: boolean;
  presets: ProductQuickPreset[];
  unsupported?: boolean;
};

export type TeamProductQuickPresetsScope = {
  client: SupabaseClient;
  teamId: string;
  userId: string;
  eventId?: string;
};

export type ShortLabelCheckResult =
  | { ok: true; value: string; bytes: number; isSingleEmoji: boolean }
  | { ok: false; error: string; bytes: number };

export type FillTextCheckResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export type ProductQuickPresetValidationResult =
  | {
      ok: true;
      shortLabel: string;
      fillText: string;
      applyMode: ProductQuickPresetApplyMode;
      bytes: number;
      isSingleEmoji: boolean;
    }
  | { ok: false; field: 'shortLabel' | 'fillText' | 'applyMode'; error: string };

export const PRODUCT_QUICK_PRESET_MAX_COUNT = 30;
export const PRODUCT_QUICK_PRESET_MAX_SHORT_BYTES = 6;
export const PRODUCT_QUICK_PRESET_MAX_EMOJI_BYTES = 32;
export const PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH = 120;
export const DEFAULT_FALLBACK_PRESET_ID = '00000000-0000-0000-0000-000000000001';

export const DEFAULT_PRODUCT_QUICK_PRESETS: readonly ProductQuickPreset[] = Object.freeze([
  Object.freeze({
    id: DEFAULT_FALLBACK_PRESET_ID,
    sortOrder: 0,
    shortLabel: '新作',
    fillText: '新作',
    applyMode: 'overwrite',
  }),
]);

export const PRODUCT_QUICK_PRESET_MODES: readonly ProductQuickPresetApplyMode[] = Object.freeze([
  'overwrite',
  'prefix',
  'suffix',
]);

export const PRODUCT_QUICK_PRESET_MODE_LABELS: Record<ProductQuickPresetApplyMode, string> = {
  overwrite: '覆写填入',
  prefix: '追加前缀',
  suffix: '追加后缀',
};

export const PRODUCT_QUICK_PRESET_MODE_SHORT_LABELS: Record<ProductQuickPresetApplyMode, string> = {
  overwrite: '覆写',
  prefix: '前缀',
  suffix: '后缀',
};

export const PRODUCT_QUICK_PRESET_MODE_HINTS: Record<ProductQuickPresetApplyMode, string> = {
  overwrite: '直接填入此名称；若当前已是该值，再点清空取消',
  prefix: '加在当前商品名前；已带此前缀时再点移除，不重复堆叠',
  suffix: '加在当前商品名后；已带此后缀时再点移除，不重复堆叠',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F]/u;
const TRIM_EDGE_RE = /^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/gu;

// Must stay strictly aligned with `private.valid_product_quick_preset_short_label(text)` in SQL.
const SINGLE_EMOJI_CLUSTER_RE =
  /^(?:[0-9#*](?:\uFE0F)?\u20E3|[\u{1F1E6}-\u{1F1FF}]{2}|\u{1F3F4}[\u{E0020}-\u{E007E}]{1,14}\u{E007F}|[\u231A-\u231B\u23E9-\u23F3\u23F8-\u23FA\u25AA-\u25AB\u25B6\u25C0\u25FB-\u25FE\u2600-\u27BF\u2934-\u2935\u2B05-\u2B07\u2B1B-\u2B1C\u2B50\u2B55\u3030\u303D\u3297\u3299\u{1F000}-\u{1F1E5}\u{1F200}-\u{1F3FA}\u{1F400}-\u{1FAFF}](?:\uFE0F)?[\u{1F3FB}-\u{1F3FF}]?(?:\uFE0F)?(?:\u200D[\u231A-\u231B\u23E9-\u23F3\u23F8-\u23FA\u25AA-\u25AB\u25B6\u25C0\u25FB-\u25FE\u2600-\u27BF\u2934-\u2935\u2B05-\u2B07\u2B1B-\u2B1C\u2B50\u2B55\u3030\u303D\u3297\u3299\u{1F000}-\u{1F1E5}\u{1F200}-\u{1F3FA}\u{1F400}-\u{1FAFF}](?:\uFE0F)?[\u{1F3FB}-\u{1F3FF}]?(?:\uFE0F)?){0,5})$/u;

const utf8Encoder = new TextEncoder();

export class TeamProductQuickPresetAccessError extends Error {
  constructor(message = '当前账号无权管理团队商品名快捷词条。') {
    super(message);
    this.name = 'TeamProductQuickPresetAccessError';
  }
}

export class TeamProductQuickPresetConflictError extends Error {
  constructor(message = '快捷词条已被其他管理员更新，请刷新后重试。') {
    super(message);
    this.name = 'TeamProductQuickPresetConflictError';
  }
}

export function isProductQuickPresetApplyMode(value: unknown): value is ProductQuickPresetApplyMode {
  return value === 'overwrite' || value === 'prefix' || value === 'suffix';
}

export function trimPresetEdgeWhitespace(value: string): string {
  return value.replace(TRIM_EDGE_RE, '');
}

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

export function isSingleEmojiCluster(value: string): boolean {
  if (!value || CONTROLS_RE.test(value)) return false;
  const bytes = utf8ByteLength(value);
  return bytes > 0 && bytes <= PRODUCT_QUICK_PRESET_MAX_EMOJI_BYTES && SINGLE_EMOJI_CLUSTER_RE.test(value);
}

/**
 * Validates `short_label` using the exact same rules as PostgreSQL:
 * - trimmed non-empty, no control characters
 * - <= 6 UTF-8 bytes (e.g. up to 2 CJK chars or 6 ASCII chars or small emoji)
 * - OR a single Emoji grapheme cluster (e.g. VS16 / keycap / flag / skin-tone / ZWJ)
 */
export function validateProductQuickPresetShortLabel(raw: string): ShortLabelCheckResult {
  const value = trimPresetEdgeWhitespace(raw);
  const bytes = utf8ByteLength(value);
  if (!value) {
    return { ok: false, error: '请输入按钮短标签。', bytes: 0 };
  }
  if (CONTROLS_RE.test(value)) {
    return { ok: false, error: '按钮短标签不能包含换行或控制字符。', bytes };
  }
  const singleEmoji = isSingleEmojiCluster(value);
  if (bytes <= PRODUCT_QUICK_PRESET_MAX_SHORT_BYTES || singleEmoji) {
    return { ok: true, value, bytes, isSingleEmoji: singleEmoji };
  }
  return {
    ok: false,
    error: '短标签限 6 字节内（最多 2 个汉字、6 个半角字符或 1 个 Emoji）。',
    bytes,
  };
}

export function validateProductQuickPresetFillText(
  raw: string,
  applyMode: ProductQuickPresetApplyMode,
): FillTextCheckResult {
  const value = applyMode === 'overwrite' ? trimPresetEdgeWhitespace(raw) : raw;
  const trimmed = trimPresetEdgeWhitespace(value);
  if (!trimmed) {
    return { ok: false, error: '请输入点击后填入的文本内容。' };
  }
  if (CONTROLS_RE.test(value)) {
    return { ok: false, error: '填入文本不能包含换行或控制字符。' };
  }
  if ([...value].length > PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH) {
    return {
      ok: false,
      error: `填入文本最多 ${PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH} 个字符。`,
    };
  }
  return { ok: true, value };
}

export function validateProductQuickPresetDraft(
  draft: ProductQuickPresetDraft,
): ProductQuickPresetValidationResult {
  if (!isProductQuickPresetApplyMode(draft.applyMode)) {
    return { ok: false, field: 'applyMode', error: '请选择有效的点击行为。' };
  }
  const shortCheck = validateProductQuickPresetShortLabel(draft.shortLabel);
  if (!shortCheck.ok) {
    return { ok: false, field: 'shortLabel', error: shortCheck.error };
  }
  const fillCheck = validateProductQuickPresetFillText(draft.fillText, draft.applyMode);
  if (!fillCheck.ok) {
    return { ok: false, field: 'fillText', error: fillCheck.error };
  }
  return {
    ok: true,
    shortLabel: shortCheck.value,
    fillText: fillCheck.value,
    applyMode: draft.applyMode,
    bytes: shortCheck.bytes,
    isSingleEmoji: shortCheck.isSingleEmoji,
  };
}

export function isProductQuickPresetActive(
  currentValue: string,
  preset: Pick<ProductQuickPreset, 'fillText' | 'applyMode'>,
): boolean {
  const fill = preset.fillText;
  if (!fill) return false;
  switch (preset.applyMode) {
    case 'overwrite':
      return currentValue.trim() === fill.trim();
    case 'prefix': {
      if (currentValue.startsWith(fill)) return true;
      const trimmedFill = fill.trimStart();
      return trimmedFill.length > 0 && currentValue.trimStart().startsWith(trimmedFill);
    }
    case 'suffix': {
      if (currentValue.endsWith(fill)) return true;
      const trimmedFill = fill.trimEnd();
      return trimmedFill.length > 0 && currentValue.trimEnd().endsWith(trimmedFill);
    }
  }
}

export function applyProductQuickPreset(
  currentValue: string,
  preset: Pick<ProductQuickPreset, 'fillText' | 'applyMode'>,
  maxLength = 300,
): string {
  const fill = preset.fillText;
  if (!fill) return currentValue;
  switch (preset.applyMode) {
    case 'overwrite':
      return currentValue.trim() === fill.trim() ? '' : fill.slice(0, maxLength);
    case 'prefix': {
      if (currentValue.startsWith(fill)) {
        return currentValue.slice(fill.length);
      }
      const trimmedStart = currentValue.trimStart();
      const trimmedFill = fill.trimStart();
      if (trimmedFill.length > 0 && trimmedStart.startsWith(trimmedFill)) {
        return trimmedStart.slice(trimmedFill.length);
      }
      const combined = fill + currentValue;
      return combined.length > maxLength ? combined.slice(0, maxLength) : combined;
    }
    case 'suffix': {
      if (currentValue.endsWith(fill)) {
        return currentValue.slice(0, currentValue.length - fill.length);
      }
      const trimmedEnd = currentValue.trimEnd();
      const trimmedFill = fill.trimEnd();
      if (trimmedFill.length > 0 && trimmedEnd.endsWith(trimmedFill)) {
        return trimmedEnd.slice(0, trimmedEnd.length - trimmedFill.length);
      }
      const combined = currentValue + fill;
      return combined.length > maxLength ? combined.slice(0, maxLength) : combined;
    }
  }
}

export function describeProductQuickPresetAction(
  currentValue: string,
  preset: Pick<ProductQuickPreset, 'shortLabel' | 'fillText' | 'applyMode'>,
): string {
  const active = isProductQuickPresetActive(currentValue, preset);
  if (preset.applyMode === 'overwrite') {
    return active ? `清空「${preset.fillText}」` : `填入「${preset.fillText}」`;
  }
  if (preset.applyMode === 'prefix') {
    return active ? `移除前缀「${preset.fillText}」` : `追加前缀「${preset.fillText}」`;
  }
  return active ? `移除后缀「${preset.fillText}」` : `追加后缀「${preset.fillText}」`;
}

export function previewProductQuickPreset(
  sampleValue: string,
  preset: Pick<ProductQuickPreset, 'fillText' | 'applyMode'>,
): { before: string; after: string; toggledBack: string } {
  const after = applyProductQuickPreset(sampleValue, preset);
  const toggledBack = applyProductQuickPreset(after, preset);
  return { before: sampleValue, after, toggledBack };
}

export function reorderPresetList<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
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

const PRESET_PUBLIC_KEYS = new Set(['id', 'sortOrder', 'shortLabel', 'fillText', 'applyMode']);

export function decodeProductQuickPresetsList(
  value: unknown,
  message = '商品名快捷词条资料无法识别，请刷新重试。',
): ProductQuickPreset[] {
  if (!Array.isArray(value) || value.length > PRODUCT_QUICK_PRESET_MAX_COUNT) {
    throw new Error(message);
  }
  const seen = new Set<string>();
  const presets: ProductQuickPreset[] = value.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(message);
    }
    const row = entry as Record<string, unknown>;
    if (Object.keys(row).some(key => !PRESET_PUBLIC_KEYS.has(key))) {
      throw new Error(message);
    }
    if (
      typeof row.id !== 'string' || !UUID_RE.test(row.id) || seen.has(row.id.toLowerCase())
      || typeof row.sortOrder !== 'number' || !Number.isSafeInteger(row.sortOrder) || row.sortOrder < 0
      || typeof row.shortLabel !== 'string'
      || typeof row.fillText !== 'string'
      || !isProductQuickPresetApplyMode(row.applyMode)
    ) {
      throw new Error(message);
    }
    const shortCheck = validateProductQuickPresetShortLabel(row.shortLabel);
    const fillCheck = validateProductQuickPresetFillText(row.fillText, row.applyMode);
    if (!shortCheck.ok || !fillCheck.ok) {
      throw new Error(message);
    }
    seen.add(row.id.toLowerCase());
    return {
      id: row.id,
      sortOrder: row.sortOrder,
      shortLabel: shortCheck.value,
      fillText: fillCheck.value,
      applyMode: row.applyMode,
    };
  });
  return presets.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

function decodeTeamPresetsSnapshot(
  value: unknown,
  expectedTeamId: string,
  message = '团队商品名快捷词条资料无法识别，请刷新重试。',
): TeamProductQuickPresetsSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(message);
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.teamId !== 'string' || row.teamId.toLowerCase() !== expectedTeamId.toLowerCase()
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0
    || typeof row.canManage !== 'boolean'
  ) {
    throw new Error(message);
  }
  return {
    teamId: row.teamId,
    revision: row.revision,
    canManage: row.canManage,
    presets: decodeProductQuickPresetsList(row.presets, message),
  };
}

function isRpcNotDeployedError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = (error.message ?? '').toLowerCase();
  return code === 'PGRST202' || code === '42883' || msg.includes('could not find the function');
}

function mapPresetRpcError(error: { code?: string; message?: string }, action: 'load' | 'save'): never {
  const code = error.code ?? '';
  if (code === '42501') {
    throw new TeamProductQuickPresetAccessError(
      action === 'load'
        ? '当前账号无权读取该团队的商品名快捷词条。'
        : '仅团队拥有者与管理者可修改商品名快捷词条。',
    );
  }
  if (isConflictCode(code)) {
    throw new TeamProductQuickPresetConflictError();
  }
  if (code === '23505') {
    throw new Error('此次保存编号已用于其他内容，请刷新后重试。');
  }
  if (code === '22023') {
    throw new Error('请核对快捷词条的短标签（限 6 字节或单个 Emoji）、填入文本及点击行为。');
  }
  throw new Error(
    action === 'load'
      ? '暂时无法读取团队商品名快捷词条，请稍后重试。'
      : '暂时无法保存团队商品名快捷词条，请稍后重试。',
  );
}

export async function loadTeamProductQuickPresets(
  scope: TeamProductQuickPresetsScope,
  signal?: AbortSignal,
): Promise<TeamProductQuickPresetsSnapshot> {
  signal?.throwIfAborted();
  if (!UUID_RE.test(scope.teamId) || !UUID_RE.test(scope.userId)) {
    throw new Error('团队或账号编号无效。');
  }
  if (scope.eventId !== undefined && !UUID_RE.test(scope.eventId)) {
    throw new Error('活动编号无效。');
  }
  const lifetime = signal ?? new AbortController().signal;
  const run = async (deadline: AbortSignal): Promise<TeamProductQuickPresetsSnapshot> => {
    const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
    const request = scope.client
      .rpc('list_team_product_quick_presets', {
        p_team_id: scope.teamId,
        ...(scope.eventId ? { p_event_id: scope.eventId } : {}),
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    const { data, error } = await request;
    deadline.throwIfAborted();
    await mapRequestBearer(scope.client, scope.userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        return {
          teamId: scope.teamId,
          revision: 0,
          canManage: false,
          presets: DEFAULT_PRODUCT_QUICK_PRESETS.map(item => ({ ...item })),
          unsupported: true,
        };
      }
      mapPresetRpcError(error, 'load');
    }
    return decodeTeamPresetsSnapshot(data, scope.teamId);
  };
  return withFieldRequestDeadline(lifetime, run);
}

export async function saveTeamProductQuickPresets(
  scope: TeamProductQuickPresetsScope,
  input: {
    expectedRevision: number;
    presets: readonly ProductQuickPresetDraft[];
    operationId?: string;
  },
  signal?: AbortSignal,
): Promise<TeamProductQuickPresetsSnapshot> {
  signal?.throwIfAborted();
  if (!UUID_RE.test(scope.teamId) || !UUID_RE.test(scope.userId)) {
    throw new Error('团队或账号编号无效。');
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
    throw new Error('词条版本号无效，请刷新后重试。');
  }
  if (!Array.isArray(input.presets) || input.presets.length > PRODUCT_QUICK_PRESET_MAX_COUNT) {
    throw new Error(`最多可设置 ${PRODUCT_QUICK_PRESET_MAX_COUNT} 条商品名快捷词条。`);
  }
  const opId = input.operationId ?? operationId();
  if (!UUID_RE.test(opId)) {
    throw new Error('操作编号无效，请重试。');
  }
  const payload = input.presets.map((item, idx) => {
    const checked = validateProductQuickPresetDraft(item);
    if (!checked.ok) {
      throw new Error(`第 ${idx + 1} 条：${checked.error}`);
    }
    return {
      ...(item.id && UUID_RE.test(item.id) && item.id !== DEFAULT_FALLBACK_PRESET_ID ? { id: item.id } : {}),
      shortLabel: checked.shortLabel,
      fillText: checked.fillText,
      applyMode: checked.applyMode,
    };
  });

  const lifetime = signal ?? new AbortController().signal;
  const run = async (deadline: AbortSignal): Promise<TeamProductQuickPresetsSnapshot> => {
    const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
    const request = scope.client
      .rpc('save_team_product_quick_presets', {
        p_team_id: scope.teamId,
        p_operation_id: opId,
        p_expected_revision: input.expectedRevision,
        p_presets: payload,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    const { data, error } = await request;
    deadline.throwIfAborted();
    await mapRequestBearer(scope.client, scope.userId, deadline);
    if (error) {
      if (isRpcNotDeployedError(error)) {
        throw new Error('当前数据库尚未升级团队商品名快捷词条功能，请待迁移应用后再试。');
      }
      mapPresetRpcError(error, 'save');
    }
    return decodeTeamPresetsSnapshot(data, scope.teamId);
  };
  return withFieldRequestDeadline(lifetime, run);
}
