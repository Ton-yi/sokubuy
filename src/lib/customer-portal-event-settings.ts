import { isConflictCode } from './conflict-code.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskManagementScope } from './task-management.ts';
import { validateIntakeDefaultsInput } from './customer-portal-intake-model.ts';
import type { CustomerPortalUpdateEventSettingsInput, CustomerPortalEventSettings } from './customer-portal/types.ts';
import { CustomerPortalAccessError, CustomerPortalConflictError } from './customer-portal/errors.ts';
import { validateManagerScope, isUuid, asRecord, isPortalCounter, ACCESS_MODES, expiryDays, chatPermissionInput, decodeFieldPolicy, noticeInput, decodeEventSettings } from './customer-portal/codec.ts';

export type SettingsRpc = 'save_customer_portal_profile' | 'delete_customer_portal_profile' | 'update_customer_portal_event_settings';

export async function portalSettingsRequest(scope: TaskManagementScope, rpc: SettingsRpc, params: Record<string, unknown>,
  operationId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  validateManagerScope(scope);
  if (!isUuid(operationId)) throw new Error('团队、账号或操作编号无效。');
  const { client, teamId, userId } = scope;
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc(rpc, { p_team_id: teamId, p_event_id: scope.eventId, p_operation_id: operationId, ...params })
      .setHeader('Authorization', bearer).abortSignal(deadline);
    deadline.throwIfAborted();
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      if (error.code === '42501') throw new CustomerPortalAccessError('当前账号无权管理所选的活动设置或活动设定档。');
      if (isConflictCode(error.code)) throw new CustomerPortalConflictError('设置已更新，请刷新后重试。');
      if (error.code === '23514' && rpc === 'save_customer_portal_profile') throw new Error('每个活动最多可保存 30 个设定档。');
      if (error.code === '23505' && error.message?.trim() === 'A portal profile with this name already exists.') throw new Error('已有同名活动设定档。');
      if (error.code === '23505') throw new Error('此操作编号已保存过其他内容，请刷新后核对。');
      throw new Error('暂时无法保存更改，请核对设置后重试。');
    }
    return asRecord(data, '保存结果无法确认，请刷新核对。');
  });
}

export async function updateCustomerPortalEventSettings(scope: TaskManagementScope, input: CustomerPortalUpdateEventSettingsInput,
  operationId: string, signal: AbortSignal): Promise<CustomerPortalEventSettings> {
  validateManagerScope(scope);
  const message = '活动分享设置无效。';
  if (!isPortalCounter(input.expectedRevision) || !ACCESS_MODES.has(input.defaultAccessMode)
    || (input.allowRealtimeImport !== undefined && typeof input.allowRealtimeImport !== 'boolean')
    || (input.cutoffLocked !== undefined && typeof input.cutoffLocked !== 'boolean')
    || (input.showProductQuickPresets !== undefined && typeof input.showProductQuickPresets !== 'boolean')
    || (input.sourceProfileId != null && !isUuid(input.sourceProfileId))) throw new Error(message);
  const validatedIntakeDefaults = input.intakeDefaults === undefined ? undefined : validateIntakeDefaultsInput(input.intakeDefaults);
  if (validatedIntakeDefaults && !validatedIntakeDefaults.ok) throw new Error(validatedIntakeDefaults.error);
  const row = await portalSettingsRequest(scope, 'update_customer_portal_event_settings', {
    p_expected_revision: input.expectedRevision,
    p_settings: {
      defaultAccessMode: input.defaultAccessMode, defaultExpiryDays: expiryDays(input.defaultExpiryDays, message),
      ...(input.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: chatPermissionInput(input.defaultChatPermissions) }),
      ...(input.allowRealtimeImport === undefined ? {} : { allowRealtimeImport: input.allowRealtimeImport }),
      ...(input.cutoffLocked === undefined ? {} : { cutoffLocked: input.cutoffLocked }),
      ...(input.showProductQuickPresets === undefined ? {} : { showProductQuickPresets: input.showProductQuickPresets }),
      ...(validatedIntakeDefaults ? { intakeDefaults: validatedIntakeDefaults.value } : {}),
      fieldPolicy: decodeFieldPolicy(input.fieldPolicy, message), notice: noticeInput(input.notice, message),
      ...(input.sourceProfileId === undefined ? {} : { sourceProfileId: input.sourceProfileId }),
    },
  }, operationId, signal);
  const settings = decodeEventSettings(row.eventSettings, message);
  if (!settings.configured || settings.revision !== input.expectedRevision + 1) throw new Error(message);
  return settings;
}
