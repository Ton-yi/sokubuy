import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskManagementScope } from './task-management.ts';
import {
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  decodeCustomerPortalIntakeLinkSummary,
  getCustomerPortalAnonClient,
  isValidCustomerPortalToken,
  type CustomerPortalAccessMode,
  type CustomerPortalChatPermission,
  type CustomerPortalFieldPolicy,
  type CustomerPortalNoticeInput,
  type CustomerPortalTypedIntakeLinkSummary,
} from './customer-portal.ts';
import {
  decodeCustomerIdentity,
  decodeIntakeSnapshot,
  isCustomerPortalIntakeChildExpiryMode,
  isValidCustomerSuffix,
  isValidSixDigitPin,
  normalizeScopeEventDays,
  normalizeScopeHallIds,
  validateIntakeDefaultsInput,
  type CustomerPortalCustomerIdentity,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeClaimResult,
  type CustomerPortalIntakeRecoverResult,
  type CustomerPortalIntakeSnapshot,
  type CustomerPortalIntakeVerificationMode,
} from './customer-portal-intake-model.ts';

export * from './customer-portal-intake-model.ts';

export type CustomerPortalIntakeLinkPayloadInput = {
  allowedEventDays?: string[] | null;
  allowedHallIds?: string[] | null;
  label?: string;
  expiresAt?: string | null;
  maxClaims: number;
  maxVisits: number;
  verificationMode: CustomerPortalIntakeVerificationMode;
  verificationQuestion?: string;
  passcode?: string;
  answers?: string[];
  accessMode: CustomerPortalAccessMode;
  childExpiryMode: CustomerPortalIntakeChildExpiryMode;
  childExpiryDays?: number | null;
  childExpiryOffsetDays?: number;
  childExpiryExactAt?: string | null;
  showTeamName?: boolean;
  showEventName?: boolean;
  allowRealtimeImportOverride?: boolean | null;
  cutoffLocked?: boolean;
  showProductQuickPresets?: boolean | null;
  fieldPolicyOverride?: CustomerPortalFieldPolicy | null;
  noticeOverride?: CustomerPortalNoticeInput | null;
  chatPermissionsOverride?: boolean;
  chatPermissions?: readonly { roomId: string; permission: CustomerPortalChatPermission }[];
};

export type CustomerPortalIntakeBulkRevokeResult = {
  intakeId: string;
  revokedCount: number;
  affectedRecordedCount: number;
};

export type CustomerPortalPinUpdateResult = {
  enabled: boolean;
  updatedAt: string | null;
  locked: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

function asObj(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function mapIntakeRpcError(error: { code?: string; message?: string }, fallback: string): never {
  const code = error.code ?? '';
  const msg = (error.message ?? '').trim();
  const lower = msg.toLowerCase();
  if (isConflictCode(code)) {
    throw new CustomerPortalConflictError('公开招单链接已被其他成员更新，请刷新列表后重试。');
  }
  if (code === '42501') {
    if (lower.includes('invalid, expired, or has been revoked') || lower.includes('invalid') || lower.includes('revoked')) {
      throw new CustomerPortalAccessError('此链接无效、已过期或已被主办团队停用。');
    }
    if (lower.includes('activity manager is required')) {
      throw new CustomerPortalAccessError('需要活动管理员权限才能管理公开招单链接。');
    }
    throw new CustomerPortalAccessError(msg || '暂无权限执行此操作。');
  }
  if (code === '23505') {
    if (msg.includes('尾码')) throw new Error(msg);
    if (lower.includes('suffix') || lower.includes('duplicate')) {
      throw new Error('此尾码已被同名客户使用，请更换其他尾码。');
    }
    throw new Error(msg || '存在重复记录，请核对后重试。');
  }
  if (code === '23514' || code === '55000') {
    if (lower.includes('closed') || lower.includes('archived') || lower.includes('finalized')) {
      throw new CustomerPortalLockedError('活动已结束或已完成最终结算，无法继续操作。');
    }
    if (lower.includes('claim') || lower.includes('limit') || lower.includes('full')) {
      throw new CustomerPortalLockedError('此公开招单链接已达名额上限，无法继续领取。');
    }
    if (lower.includes('visit')) {
      throw new CustomerPortalLockedError('此公开招单链接已达访问人数上限。');
    }
    throw new CustomerPortalLockedError(msg || fallback);
  }
  if (code === '22023') {
    throw new Error(msg || fallback);
  }
  throw new Error(msg || fallback);
}

export function serializeIntakePayload(input: CustomerPortalIntakeLinkPayloadInput): Record<string, unknown> {
  const label = (input.label ?? '').trim();
  if ([...label].length > 120 || TEXT_CONTROLS_RE.test(label)) {
    throw new Error('母链接名称最多 120 个字符，且不要包含控制字符。');
  }
  const checked = validateIntakeDefaultsInput({
    maxClaims: input.maxClaims,
    maxVisits: input.maxVisits,
    verificationMode: input.verificationMode,
    verificationQuestion: input.verificationQuestion ?? '',
    passcode: input.passcode ?? '',
    answers: input.answers ?? [],
  });
  if (!checked.ok) throw new Error(checked.error);
  if (!isCustomerPortalIntakeChildExpiryMode(input.childExpiryMode)) {
    throw new Error('派生子链接有效期模式无效。');
  }
  let serializedChildExpiryDays: number | null = null;
  let serializedChildExpiryOffsetDays: number | undefined;
  let serializedChildExpiryExactAt: string | null | undefined;

  if (input.childExpiryMode === 'days') {
    const days = input.childExpiryDays;
    if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1 || days > 365) {
      throw new Error('子链接有效期须为 1 至 365 天。');
    }
    serializedChildExpiryDays = days;
    if (input.childExpiryOffsetDays !== undefined) {
      if (typeof input.childExpiryOffsetDays !== 'number' || !Number.isSafeInteger(input.childExpiryOffsetDays) || input.childExpiryOffsetDays !== 0) {
        throw new Error('当前子链接有效期模式不支持偏移天数。');
      }
      serializedChildExpiryOffsetDays = 0;
    }
    if (input.childExpiryExactAt !== undefined) {
      if (input.childExpiryExactAt !== null) {
        throw new Error('当前子链接有效期模式不支持指定具体截止时间。');
      }
      serializedChildExpiryExactAt = null;
    }
  } else if (input.childExpiryMode === 'follow_mother' || input.childExpiryMode === 'inherit') {
    if (input.childExpiryOffsetDays !== undefined) {
      const offset = input.childExpiryOffsetDays;
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < -365 || offset > 365) {
        throw new Error('子链接相对母链接偏移天数须为 -365 至 365 之间的整数。');
      }
      serializedChildExpiryOffsetDays = offset;
    }
    if (input.childExpiryExactAt !== undefined) {
      if (input.childExpiryExactAt !== null) {
        throw new Error('跟随母链接模式不支持指定具体截止时间。');
      }
      serializedChildExpiryExactAt = null;
    }
  } else if (input.childExpiryMode === 'custom') {
    if (input.childExpiryOffsetDays !== undefined) {
      if (typeof input.childExpiryOffsetDays !== 'number' || !Number.isSafeInteger(input.childExpiryOffsetDays) || input.childExpiryOffsetDays !== 0) {
        throw new Error('自定义子链接有效期模式不支持偏移天数。');
      }
      serializedChildExpiryOffsetDays = 0;
    }
    const rawExactAt = input.childExpiryExactAt ?? null;
    const rawDays = input.childExpiryDays ?? null;
    if (rawExactAt !== null && rawDays !== null && rawDays !== 0) {
      throw new Error('自定义子链接有效期不能同时指定天数与具体截止时间。');
    }
    if (rawExactAt !== null) {
      if (typeof rawExactAt !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[Tt ]|$)/.test(rawExactAt) || Number.isNaN(Date.parse(rawExactAt))) {
        throw new Error('请填写有效的自定义子链接截止时间。');
      }
      serializedChildExpiryExactAt = rawExactAt;
      serializedChildExpiryDays = null;
    } else {
      serializedChildExpiryExactAt = null;
      if (rawDays !== null) {
        if (typeof rawDays !== 'number' || !Number.isSafeInteger(rawDays) || rawDays < 0 || rawDays > 365) {
          throw new Error('自定义子链接有效期天数须为 0 至 365 之间的整数（0 表示长期有效）。');
        }
        serializedChildExpiryDays = rawDays === 0 ? null : rawDays;
      } else {
        serializedChildExpiryDays = null;
      }
    }
  } else {
    if (input.childExpiryOffsetDays !== undefined) {
      if (typeof input.childExpiryOffsetDays !== 'number' || !Number.isSafeInteger(input.childExpiryOffsetDays) || input.childExpiryOffsetDays !== 0) {
        throw new Error('当前子链接有效期模式不支持偏移天数。');
      }
      serializedChildExpiryOffsetDays = 0;
    }
    if (input.childExpiryExactAt !== undefined) {
      if (input.childExpiryExactAt !== null) {
        throw new Error('当前子链接有效期模式不支持指定具体截止时间。');
      }
      serializedChildExpiryExactAt = null;
    }
  }

  if (input.showTeamName !== undefined && typeof input.showTeamName !== 'boolean') {
    throw new Error('团队名称显示开关无效。');
  }
  if (input.showEventName !== undefined && typeof input.showEventName !== 'boolean') {
    throw new Error('活动名称显示开关无效。');
  }

  const payload: Record<string, unknown> = {
    label,
    expiresAt: input.expiresAt ?? null,
    maxClaims: checked.value.maxClaims,
    maxVisits: checked.value.maxVisits,
    verificationMode: checked.value.verificationMode,
    accessMode: input.accessMode,
    childExpiryMode: input.childExpiryMode,
    childExpiryDays: serializedChildExpiryDays,
    ...(serializedChildExpiryOffsetDays === undefined ? {} : { childExpiryOffsetDays: serializedChildExpiryOffsetDays }),
    ...(serializedChildExpiryExactAt === undefined ? {} : { childExpiryExactAt: serializedChildExpiryExactAt }),
    ...(input.showTeamName === undefined ? {} : { showTeamName: input.showTeamName }),
    ...(input.showEventName === undefined ? {} : { showEventName: input.showEventName }),
    allowRealtimeImportOverride: input.allowRealtimeImportOverride ?? null,
    cutoffLocked: Boolean(input.cutoffLocked),
    ...(input.showProductQuickPresets === undefined ? {} : { showProductQuickPresets: input.showProductQuickPresets }),
    fieldPolicyOverride: input.fieldPolicyOverride ?? null,
    noticeOverride: input.noticeOverride
      ? {
          enabled: input.noticeOverride.enabled,
          title: input.noticeOverride.title,
          body: input.noticeOverride.body,
          images: [...(input.noticeOverride.images ?? [])],
        }
      : null,
    chatPermissionsOverride: Boolean(input.chatPermissionsOverride),
    chatPermissions: input.chatPermissionsOverride
      ? (input.chatPermissions ?? [])
          .filter(g => g.permission === 'read' || g.permission === 'write')
          .map(g => ({ roomId: g.roomId, permission: g.permission }))
      : [],
  };
  if (input.allowedEventDays !== undefined) payload.allowedEventDays = normalizeScopeEventDays(input.allowedEventDays);
  if (input.allowedHallIds !== undefined) payload.allowedHallIds = normalizeScopeHallIds(input.allowedHallIds);
  if (checked.value.verificationMode === 'passcode') {
    payload.passcode = checked.value.passcode;
  } else if (checked.value.verificationMode === 'qa') {
    payload.verificationQuestion = checked.value.verificationQuestion;
    payload.answers = checked.value.answers;
  }
  return payload;
}

/* --------------------------------------------------------------------------
   Anonymous (`anon`) Public Intake & Personal Portal RPCs
   -------------------------------------------------------------------------- */

export async function loadCustomerPortalIntakeSnapshot(
  token: string,
  visitorKey: string | null,
  signal: AbortSignal,
  clientOverride?: SupabaseClient,
): Promise<CustomerPortalIntakeSnapshot> {
  signal.throwIfAborted();
  if (!isValidCustomerPortalToken(token)) {
    throw new CustomerPortalAccessError('公开招单链接格式无效。');
  }
  const client = getCustomerPortalAnonClient(clientOverride);
  if (!client) throw new Error('云端服务尚未配置，无法打开公开招单链接。');

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_intake_snapshot', {
      p_token: token,
      p_visitor_key: visitorKey,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapIntakeRpcError(error, '加载公开招单链接失败，请刷新重试。');
    return decodeIntakeSnapshot(data);
  });
}

export async function claimCustomerPortalIntakeLink(
  token: string,
  operationId: string,
  input: {
    customerName: string;
    verificationInput?: string | null;
    visitorKey?: string | null;
  },
  signal: AbortSignal,
  clientOverride?: SupabaseClient,
): Promise<CustomerPortalIntakeClaimResult> {
  signal.throwIfAborted();
  if (!isValidCustomerPortalToken(token)) {
    throw new CustomerPortalAccessError('公开招单链接格式无效。');
  }
  if (!UUID_RE.test(operationId)) throw new Error('操作编号无效，请重试。');
  const customerName = input.customerName.trim();
  if (!customerName || [...customerName].length > 200 || TEXT_CONTROLS_RE.test(customerName)) {
    throw new Error('请输入 1 至 200 个字符的客户名称。');
  }
  const client = getCustomerPortalAnonClient(clientOverride);
  if (!client) throw new Error('云端服务尚未配置，无法领取专属链接。');

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_intake_claim', {
      p_token: token,
      p_operation_id: operationId,
      p_customer_name: customerName,
      p_verification_input: input.verificationInput ?? null,
      p_visitor_key: input.visitorKey ?? null,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapIntakeRpcError(error, '领取专属链接失败，请稍后重试。');

    const msg = '领取结果无法确认，请刷新重试。';
    const row = asObj(data, msg);
    if (row.ok === false) {
      const reason = row.reason;
      if (reason !== 'verification_failed' && reason !== 'rate_limited') throw new Error(msg);
      const retryAfterSeconds = typeof row.retryAfterSeconds === 'number' && Number.isFinite(row.retryAfterSeconds)
        ? Math.max(1, Math.ceil(row.retryAfterSeconds))
        : undefined;
      return { ok: false, reason, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) };
    }
    if (
      row.ok !== true
      || typeof row.token !== 'string' || !isValidCustomerPortalToken(row.token)
      || typeof row.linkId !== 'string' || !UUID_RE.test(row.linkId)
      || typeof row.customerName !== 'string'
      || typeof row.baseName !== 'string'
      || typeof row.nameSuffix !== 'string'
      || typeof row.hasCollision !== 'boolean'
      || (row.expiresAt !== null && typeof row.expiresAt !== 'string')
    ) {
      throw new Error(msg);
    }
    return {
      ok: true,
      token: row.token,
      linkId: row.linkId,
      customerName: row.customerName,
      baseName: row.baseName,
      nameSuffix: row.nameSuffix,
      hasCollision: row.hasCollision,
      expiresAt: row.expiresAt as string | null,
    };
  });
}

export async function recoverCustomerPortalIntakeLink(
  token: string,
  input: {
    customerName: string;
    pin: string;
    verificationInput?: string | null;
    visitorKey?: string | null;
  },
  signal: AbortSignal,
  clientOverride?: SupabaseClient,
): Promise<CustomerPortalIntakeRecoverResult> {
  signal.throwIfAborted();
  if (!isValidCustomerPortalToken(token)) {
    throw new CustomerPortalAccessError('公开招单链接格式无效。');
  }
  const customerName = input.customerName.trim();
  if (!customerName || [...customerName].length > 220 || TEXT_CONTROLS_RE.test(customerName)) {
    throw new Error('请输入有效的客户名称。');
  }
  if (!isValidSixDigitPin(input.pin)) {
    throw new Error('请输入 6 位数字找回码。');
  }
  const client = getCustomerPortalAnonClient(clientOverride);
  if (!client) throw new Error('云端服务尚未配置，无法找回专属链接。');

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_intake_recover_link', {
      p_token: token,
      p_customer_name: customerName,
      p_pin: input.pin,
      p_verification_input: input.verificationInput ?? null,
      p_visitor_key: input.visitorKey ?? null,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapIntakeRpcError(error, '找回专属链接失败，请稍后重试。');

    const msg = '找回结果无法确认，请稍后重试。';
    const row = asObj(data, msg);
    if (row.ok === false) {
      const reason = row.reason;
      if (reason !== 'invalid_credentials' && reason !== 'rate_limited' && reason !== 'ambiguous_name') {
        throw new Error(msg);
      }
      const retryAfterSeconds = typeof row.retryAfterSeconds === 'number' && Number.isFinite(row.retryAfterSeconds)
        ? Math.max(1, Math.ceil(row.retryAfterSeconds))
        : undefined;
      return { ok: false, reason, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) };
    }
    if (
      row.ok !== true
      || typeof row.token !== 'string' || !isValidCustomerPortalToken(row.token)
      || typeof row.linkId !== 'string' || !UUID_RE.test(row.linkId)
      || typeof row.customerName !== 'string'
      || typeof row.baseName !== 'string'
      || (row.nameSuffix !== null && typeof row.nameSuffix !== 'string')
      || typeof row.hasCollision !== 'boolean'
    ) {
      throw new Error(msg);
    }
    return {
      ok: true,
      token: row.token,
      linkId: row.linkId,
      customerName: row.customerName,
      baseName: row.baseName,
      nameSuffix: row.nameSuffix as string | null,
      hasCollision: row.hasCollision,
    };
  });
}

export async function setCustomerPortalRecoveryPin(
  token: string,
  operationId: string,
  pin: string | null,
  signal: AbortSignal,
  clientOverride?: SupabaseClient,
): Promise<CustomerPortalPinUpdateResult> {
  signal.throwIfAborted();
  if (!isValidCustomerPortalToken(token)) throw new CustomerPortalAccessError('分享链接格式无效。');
  if (!UUID_RE.test(operationId)) throw new Error('操作编号无效，请重试。');
  const normalizedPin = pin === null || pin === '' ? null : pin;
  if (normalizedPin !== null && !isValidSixDigitPin(normalizedPin)) {
    throw new Error('请输入 6 位数字找回码。');
  }
  const client = getCustomerPortalAnonClient(clientOverride);
  if (!client) throw new Error('云端服务尚未配置。');

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_set_recovery_pin', {
      p_token: token,
      p_operation_id: operationId,
      p_pin: normalizedPin,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapIntakeRpcError(error, '保存 6 位找回码失败，请重试。');
    const msg = '找回码保存结果无法确认，请刷新页面核对。';
    const row = asObj(data, msg);
    if (typeof row.enabled !== 'boolean' || (row.updatedAt !== null && typeof row.updatedAt !== 'string') || typeof row.locked !== 'boolean') {
      throw new Error(msg);
    }
    return { enabled: row.enabled, updatedAt: row.updatedAt as string | null, locked: row.locked };
  });
}

export async function updateCustomerPortalIdentity(
  token: string,
  operationId: string,
  input: { baseName: string; nameSuffix?: string | null },
  signal: AbortSignal,
  clientOverride?: SupabaseClient,
): Promise<CustomerPortalCustomerIdentity> {
  signal.throwIfAborted();
  if (!isValidCustomerPortalToken(token)) throw new CustomerPortalAccessError('分享链接格式无效。');
  if (!UUID_RE.test(operationId)) throw new Error('操作编号无效，请重试。');
  const baseName = input.baseName.trim();
  if (!baseName || [...baseName].length > 200 || TEXT_CONTROLS_RE.test(baseName)) {
    throw new Error('请输入 1 至 200 个字符的客户名称。');
  }
  const suffix = input.nameSuffix?.trim() || null;
  if (suffix !== null && !isValidCustomerSuffix(suffix)) {
    throw new Error('尾码须为 1 至 16 个字符，且不可包含空格、# 或控制字符。');
  }
  const client = getCustomerPortalAnonClient(clientOverride);
  if (!client) throw new Error('云端服务尚未配置。');

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_update_identity', {
      p_token: token,
      p_operation_id: operationId,
      p_base_name: baseName,
      p_name_suffix: suffix,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapIntakeRpcError(error, '更新客户名称或尾码失败，请重试。');
    const decoded = decodeCustomerIdentity(data, '身份更新结果无法确认，请刷新页面核对。');
    if (!decoded) throw new Error('身份更新结果无法确认，请刷新页面核对。');
    return decoded;
  });
}

/* --------------------------------------------------------------------------
   Manager (`authenticated`) Public Intake RPCs
   -------------------------------------------------------------------------- */

export async function createCustomerPortalIntakeLink(
  scope: TaskManagementScope,
  input: CustomerPortalIntakeLinkPayloadInput,
  operationId: string,
  signal: AbortSignal,
): Promise<{ intakeLink: CustomerPortalTypedIntakeLinkSummary; token: string }> {
  signal.throwIfAborted();
  if (!UUID_RE.test(operationId)) throw new Error('操作编号无效，请重试。');
  const payload = serializeIntakePayload(input);
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('create_customer_portal_intake_link', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: operationId,
      p_payload: payload,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapIntakeRpcError(error, '创建公开招单母链接失败，请重试。');
    const msg = '创建结果无法确认，请刷新列表核对。';
    const row = asObj(data, msg);
    const intakeLink = decodeCustomerPortalIntakeLinkSummary(row.intakeLink, msg);
    const token = typeof row.token === 'string' && isValidCustomerPortalToken(row.token)
      ? row.token
      : intakeLink.token;
    if (!token) throw new Error(msg);
    return { intakeLink, token };
  });
}

export async function updateCustomerPortalIntakeLink(
  scope: TaskManagementScope,
  input: {
    intakeId: string;
    expectedRevision: number;
    payload: CustomerPortalIntakeLinkPayloadInput;
  },
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalTypedIntakeLinkSummary> {
  signal.throwIfAborted();
  if (!UUID_RE.test(operationId) || !UUID_RE.test(input.intakeId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new Error('更新参数无效，请刷新列表后重试。');
  }
  const payload = serializeIntakePayload(input.payload);
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('update_customer_portal_intake_link', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: operationId,
      p_intake_id: input.intakeId,
      p_expected_revision: input.expectedRevision,
      p_payload: payload,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapIntakeRpcError(error, '更新公开招单母链接失败，请重试。');
    const msg = '更新结果无法确认，请刷新列表核对。';
    const row = asObj(data, msg);
    return decodeCustomerPortalIntakeLinkSummary(row.intakeLink, msg);
  });
}

export async function revokeCustomerPortalIntakeLink(
  scope: TaskManagementScope,
  input: { intakeId: string; expectedRevision: number },
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalTypedIntakeLinkSummary> {
  signal.throwIfAborted();
  if (!UUID_RE.test(operationId) || !UUID_RE.test(input.intakeId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new Error('停用参数无效，请刷新列表后重试。');
  }
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('revoke_customer_portal_intake_link', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: operationId,
      p_intake_id: input.intakeId,
      p_expected_revision: input.expectedRevision,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapIntakeRpcError(error, '停用公开招单母链接失败，请重试。');
    const msg = '停用结果无法确认，请刷新列表核对。';
    const row = asObj(data, msg);
    return decodeCustomerPortalIntakeLinkSummary(row.intakeLink, msg);
  });
}

export async function revokeIntakeSpawnedPortalLinks(
  scope: TaskManagementScope,
  intakeId: string,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalIntakeBulkRevokeResult> {
  signal.throwIfAborted();
  if (!UUID_RE.test(operationId) || !UUID_RE.test(intakeId)) {
    throw new Error('批量撤销参数无效，请刷新列表后重试。');
  }
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('revoke_intake_spawned_portal_links', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: operationId,
      p_intake_id: intakeId,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapIntakeRpcError(error, '批量撤销派生子链接失败，请重试。');
    const msg = '批量撤销结果无法确认，请刷新列表核对。';
    const row = asObj(data, msg);
    if (
      typeof row.intakeId !== 'string'
      || typeof row.revokedCount !== 'number' || !Number.isSafeInteger(row.revokedCount)
      || typeof row.affectedRecordedCount !== 'number' || !Number.isSafeInteger(row.affectedRecordedCount)
    ) {
      throw new Error(msg);
    }
    return {
      intakeId: row.intakeId,
      revokedCount: row.revokedCount,
      affectedRecordedCount: row.affectedRecordedCount,
    };
  });
}

export async function updateEventCustomerIdentity(
  scope: TaskManagementScope,
  input: { customerId: string; baseName: string; nameSuffix?: string | null },
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalCustomerIdentity> {
  signal.throwIfAborted();
  if (!UUID_RE.test(operationId) || !UUID_RE.test(input.customerId)) {
    throw new Error('参数无效，请刷新后重试。');
  }
  const baseName = input.baseName.trim();
  if (!baseName || [...baseName].length > 200 || TEXT_CONTROLS_RE.test(baseName)) {
    throw new Error('请输入 1 至 200 个字符的客户名称。');
  }
  const suffix = input.nameSuffix?.trim() || null;
  if (suffix !== null && !isValidCustomerSuffix(suffix)) {
    throw new Error('尾码须为 1 至 16 个字符，且不可包含空格、# 或控制字符。');
  }
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('update_event_customer_identity', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_operation_id: operationId,
      p_customer_id: input.customerId,
      p_base_name: baseName,
      p_name_suffix: suffix,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapIntakeRpcError(error, '更新客户身份失败，请重试。');
    const decoded = decodeCustomerIdentity(data, '更新结果无法确认，请刷新核对。');
    if (!decoded) throw new Error('更新结果无法确认，请刷新核对。');
    return decoded;
  });
}
