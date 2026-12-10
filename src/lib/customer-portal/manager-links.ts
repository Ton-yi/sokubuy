import { isConflictCode } from '../conflict-code.ts';
import { withFieldRequestDeadline } from '../field-operations.ts';
import { mapRequestBearer } from '../map-request-auth.ts';
import type { TaskManagementScope } from '../task-management.ts';
import type { CustomerPortalLinksResponse, CustomerPortalCreateLinkInput, CustomerPortalCreateLinkResult, CustomerPortalUpdateLinkInput, CustomerPortalLinkSummary, CustomerPortalRevokeLinkInput, CustomerPortalSetLinkControlsInput, CustomerPortalOverrideMode, CustomerPortalSetChatPermissionsInput, EventCustomerRenameInput, EventCustomerRenamePreview, EventCustomerRenameResult } from './types.ts';
import { mapManagerPortalError, CustomerPortalAccessError, CustomerPortalLockedError, CustomerPortalConflictError } from './errors.ts';
import { validateManagerScope, isUuid, ACCESS_MODES, TEXT_CONTROLS_RE, isTimestamp, decodeFieldPolicy, noticeInput, asRecord, isValidCustomerPortalToken, chatPermissionInput, LOWER_HEX_TOKEN_RE, isPortalCounter } from './codec.ts';
import { decodeLinksResponse, decodeLinkSummary } from './decode-links.ts';

export async function loadCustomerPortalLinks(
  scope: TaskManagementScope,
  signal: AbortSignal,
): Promise<CustomerPortalLinksResponse> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const { client, teamId, eventId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('list_customer_portal_links', {
      p_team_id: teamId,
      p_event_id: eventId,
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'list');
    return decodeLinksResponse(data, eventId);
  });
}

export async function createCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalCreateLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalCreateLinkResult> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!ACCESS_MODES.has(input.accessMode)) throw new Error('请选择有效的分享链接权限模式。');

  const customerId = input.customerId ?? null;
  const customerName = input.customerName ?? null;
  if (customerId !== null && !isUuid(customerId)) throw new Error('客户编号无效。');
  if (customerName !== null && (typeof customerName !== 'string' || !customerName.trim() || [...customerName].length > 200 || TEXT_CONTROLS_RE.test(customerName))) {
    throw new Error('请填写 1–200 个字符的客户名称，且不要包含控制字符。');
  }
  if (customerId === null && customerName === null) {
    throw new Error('请选择已有客户或输入新客户名称。');
  }
  const expiresAt = input.expiresAt ?? null;
  if (expiresAt !== null && !isTimestamp(expiresAt)) {
    throw new Error('请填写有效的链接过期时间。');
  }
  const expectedLinkId = input.expectedLinkId ?? null;
  const expectedRevision = input.expectedRevision ?? null;
  if (expectedLinkId !== null && !isUuid(expectedLinkId)) {
    throw new Error('待轮换的分享链接编号无效，请刷新后重试。');
  }
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw new Error('待轮换的分享链接版本号无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_customer_id: customerId,
    p_customer_name: customerName,
    p_access_mode: input.accessMode,
    p_expires_at: expiresAt,
    p_rotate: Boolean(input.rotate),
    ...(input.policyMode == null ? {} : { p_policy_mode: input.policyMode }),
    ...(input.noticeMode == null ? {} : { p_notice_mode: input.noticeMode }),
    ...linkChatControlParams(input),
    p_expected_link_id: expectedLinkId,
    p_expected_revision: expectedRevision,
    ...(input.fieldPolicyOverride == null ? {} : { p_field_policy_override: decodeFieldPolicy(input.fieldPolicyOverride, '字段策略无效。') }),
    ...(input.noticeOverride == null ? {} : { p_notice_override: noticeInput(input.noticeOverride, '公告内容无效。') }),
    ...(input.showProductQuickPresets == null ? {} : { p_show_product_quick_presets: input.showProductQuickPresets }),
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('create_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'create');

    const message = '分享链接生成结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    if (typeof row.duplicate !== 'boolean') throw new Error(message);
    const link = decodeLinkSummary(row.link, message);
    if (customerId !== null && link.customerId !== customerId) throw new Error(message);
    if (row.duplicate) {
      if (row.token !== null) throw new Error(message);
      return { link, token: null, duplicate: true };
    }
    if (typeof row.token !== 'string' || !isValidCustomerPortalToken(row.token)
      || row.token.slice(-4) !== link.tokenHint || (link.token !== null && link.token !== row.token)) {
      throw new Error(message);
    }
    return { link, token: row.token, duplicate: false };
  });
}

export function linkChatControlParams(input: CustomerPortalCreateLinkInput | CustomerPortalUpdateLinkInput) {
  const { realtimeMode = 'keep', allowRealtimeImportOverride, cutoffLocked, chatPermissionsMode = 'keep', chatPermissions } = input;
  const modes = ['keep', 'inherit', 'custom'];
  if (!modes.includes(realtimeMode) || !modes.includes(chatPermissionsMode)
    || (realtimeMode === 'custom') !== (allowRealtimeImportOverride != null)
    || (allowRealtimeImportOverride != null && typeof allowRealtimeImportOverride !== 'boolean')
    || (chatPermissionsMode === 'custom') !== (chatPermissions != null)
    || (cutoffLocked != null && typeof cutoffLocked !== 'boolean')) throw new Error('请核对链接的即时直通、截单与聊天室授权设置。');
  return {
    ...(realtimeMode === 'keep' ? {} : { p_realtime_mode: realtimeMode }),
    ...(allowRealtimeImportOverride == null ? {} : { p_allow_realtime_import_override: allowRealtimeImportOverride }),
    ...(cutoffLocked == null ? {} : { p_cutoff_locked: cutoffLocked }),
    ...(chatPermissionsMode === 'keep' ? {} : { p_chat_permissions_mode: chatPermissionsMode }),
    ...(chatPermissions == null ? {} : { p_chat_permissions: chatPermissionInput(chatPermissions) }),
  };
}

export function linkOverrideParams(input: CustomerPortalUpdateLinkInput): Record<string, unknown> {
  const { policyMode = 'keep', noticeMode = 'keep', fieldPolicyOverride, noticeOverride } = input;
  const modes = ['keep', 'inherit', 'custom'];
  if (!modes.includes(policyMode) || !modes.includes(noticeMode)
    || (policyMode === 'custom') !== (fieldPolicyOverride != null) || (noticeMode === 'custom') !== (noticeOverride != null)) {
    throw new Error('请核对链接覆盖模式与对应的字段策略或公告。');
  }
  if (policyMode === 'keep' && noticeMode === 'keep') return {};
  return {
    p_policy_mode: policyMode,
    p_field_policy_override: fieldPolicyOverride == null ? null : decodeFieldPolicy(fieldPolicyOverride, '字段策略无效。'),
    p_notice_mode: noticeMode,
    p_notice_override: noticeOverride == null ? null : noticeInput(noticeOverride, '公告内容无效。'),
  };
}

export async function updateCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalUpdateLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId) || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !ACCESS_MODES.has(input.accessMode)) {
    throw new Error('分享链接更新参数无效，请刷新后重试。');
  }
  const expiresAt = input.expiresAt ?? null;
  if (expiresAt !== null && !isTimestamp(expiresAt)) {
    throw new Error('请填写有效的链接过期时间。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    ...linkOverrideParams(input),
    ...linkChatControlParams(input),
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_access_mode: input.accessMode,
    p_expires_at: expiresAt,
    ...(input.showProductQuickPresets == null ? {} : { p_show_product_quick_presets: input.showProductQuickPresets }),
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('update_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '分享链接更新结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

export async function revokeCustomerPortalLink(
  scope: TaskManagementScope,
  input: CustomerPortalRevokeLinkInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId) || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new Error('分享链接撤销参数无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('revoke_customer_portal_link', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'revoke');

    const message = '分享链接撤销结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId || link.status !== 'revoked') throw new Error(message);
    return link;
  });
}

export async function setCustomerPortalLinkControls(
  scope: TaskManagementScope,
  input: CustomerPortalSetLinkControlsInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const realtimeMode: CustomerPortalOverrideMode = input.realtimeMode ?? 'keep';
  const allowRealtimeImportOverride = input.allowRealtimeImportOverride ?? null;
  const cutoffLocked = input.cutoffLocked ?? null;
  if (
    !isUuid(operationId)
    || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !['keep', 'inherit', 'custom'].includes(realtimeMode)
    || (realtimeMode === 'custom' ? typeof allowRealtimeImportOverride !== 'boolean' : allowRealtimeImportOverride !== null)
    || (cutoffLocked !== null && typeof cutoffLocked !== 'boolean')
  ) {
    throw new Error('分享链接控制参数无效，请刷新后重试。');
  }
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_realtime_mode: realtimeMode,
    p_allow_realtime_import_override: allowRealtimeImportOverride,
    p_cutoff_locked: cutoffLocked,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('set_customer_portal_link_controls', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '分享链接控制设置结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

export async function setCustomerPortalChatPermissions(
  scope: TaskManagementScope,
  input: CustomerPortalSetChatPermissionsInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalLinkSummary> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (
    !isUuid(operationId)
    || !isUuid(input.linkId)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
    || !Array.isArray(input.permissions) || input.permissions.length > 50
  ) {
    throw new Error('聊天室授权参数无效，请刷新后重试。');
  }
  const permissions = chatPermissionInput(input.permissions);
  const params = {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_operation_id: operationId,
    p_link_id: input.linkId,
    p_expected_revision: input.expectedRevision,
    p_permissions: permissions,
  };
  const { client, userId } = scope;

  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('set_customer_portal_chat_permissions', params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) mapManagerPortalError(error, 'update');

    const message = '聊天室授权结果无法核对，请刷新列表确认。';
    const row = asRecord(data, message);
    const link = decodeLinkSummary(row.link, message);
    if (link.linkId !== input.linkId) throw new Error(message);
    return link;
  });
}

export async function renameCustomerRequest(scope: TaskManagementScope, input: EventCustomerRenameInput, signal: AbortSignal,
  command?: { operationId: string; allowMerge: boolean; previewKey: string }) {
  signal.throwIfAborted();
  validateManagerScope(scope);
  const targetName = input.targetName.trim();
  if (!isUuid(input.sourceCustomerId) || !targetName || [...targetName].length > 200 || TEXT_CONTROLS_RE.test(input.targetName)) {
    throw new Error('请填写 1–200 个字符的客户名称，且不要包含控制字符。');
  }
  if (command && (!isUuid(command.operationId) || !LOWER_HEX_TOKEN_RE.test(command.previewKey))) throw new Error('请重新预览后再提交。');
  const row = await withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
    const { data, error } = await scope.client.rpc(command ? 'execute_event_customer_rename_merge' : 'preview_event_customer_rename_merge', {
      p_team_id: scope.teamId, p_event_id: scope.eventId, p_source_customer_id: input.sourceCustomerId, p_target_name: targetName,
      ...(command && { p_operation_id: command.operationId, p_allow_merge: command.allowMerge, p_expected_preview_key: command.previewKey }),
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(scope.client, scope.userId, deadline);
    if (error) {
      if (error.code === '42501') throw new CustomerPortalAccessError('当前账号无法修改本活动中的该客户。');
      if (error.code === '23514') throw new CustomerPortalLockedError(error.message);
      if (isConflictCode(error.code) || error.message === 'TARGET_EXISTS_REQUIRES_MERGE_CONFIRM') {
        throw new CustomerPortalConflictError('客户资料已变更，请核对最新预览后再确认。');
      }
      if (error.code === '22023') throw new Error(error.message);
      throw new Error('暂时无法确认客户名修改结果，请重试。');
    }
    return asRecord(data, '客户名修改结果无效，请刷新核对。');
  });
  if (row.sourceCustomerId !== input.sourceCustomerId || typeof row.targetName !== 'string' || row.targetName.trim() !== targetName
    || (row.targetCustomerId !== null && !isUuid(row.targetCustomerId)) || !isPortalCounter(row.sourceTaskCount)
    || !isPortalCounter(row.targetTaskCount) || typeof row.previewKey !== 'string' || !LOWER_HEX_TOKEN_RE.test(row.previewKey)
    || (row.linkAction !== 'none' && row.linkAction !== 'transfer' && row.linkAction !== 'revoke'
      && row.linkAction !== 'replace_expired' && row.linkAction !== 'keep' && row.linkAction !== 'unavailable')
    || (row.mode !== 'noop' && row.mode !== 'rename' && row.mode !== 'merge')
    || (row.mode === 'noop' && row.targetCustomerId !== input.sourceCustomerId)
    || (row.mode === 'merge' && (!row.targetCustomerId || row.targetCustomerId === input.sourceCustomerId))
    || (command && row.previewKey !== command.previewKey)) throw new Error('客户名修改结果无效，请刷新核对。');
  const preview: EventCustomerRenamePreview = { sourceCustomerId: input.sourceCustomerId, targetCustomerId: row.targetCustomerId,
    targetName: row.targetName, sourceTaskCount: row.sourceTaskCount, targetTaskCount: row.targetTaskCount,
    previewKey: row.previewKey, mode: row.mode, linkAction: row.linkAction };
  return { preview, changedTaskCount: row.changedTaskCount };
}

export async function previewEventCustomerRenameMerge(scope: TaskManagementScope, input: EventCustomerRenameInput,
  signal: AbortSignal): Promise<EventCustomerRenamePreview> {
  return (await renameCustomerRequest(scope, input, signal)).preview;
}

export async function executeEventCustomerRenameMerge(scope: TaskManagementScope,
  input: EventCustomerRenameInput & { allowMerge: boolean; previewKey: string }, operationId: string,
  signal: AbortSignal): Promise<EventCustomerRenameResult> {
  const { preview, changedTaskCount } = await renameCustomerRequest(scope, input, signal,
    { operationId, allowMerge: input.allowMerge, previewKey: input.previewKey });
  if (!preview.targetCustomerId || !isPortalCounter(changedTaskCount)) throw new Error('客户名修改结果无效，请刷新核对。');
  return { ...preview, targetCustomerId: preview.targetCustomerId, changedTaskCount };
}
