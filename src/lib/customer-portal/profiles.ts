import type { TaskManagementScope } from '../task-management.ts';
import {
  isCustomerPortalIntakeChildExpiryMode, normalizeScopeEventDays, normalizeScopeHallIds, validateIntakeDefaultsInput,
} from '../customer-portal-intake-model.ts';
import type { CustomerPortalSaveProfileInput, CustomerPortalProfile, CustomerPortalDeleteProfileInput } from './types.ts';
import { isCustomerPortalProfileScopeKind, isCustomerPortalProfileExpiryMode } from './field-policy.ts';
import { isUuid, isPortalCounter, ACCESS_MODES, isTimestamp, isOffsetDays, expiryDays, profileName, portalText, chatPermissionInput, decodeFieldPolicy, noticeInput } from './codec.ts';
import { portalSettingsRequest } from '../customer-portal-event-settings.ts';
import { decodeProfile } from './decode-links.ts';

export async function saveCustomerPortalProfile(scope: TaskManagementScope, input: CustomerPortalSaveProfileInput,
  operationId: string, signal: AbortSignal): Promise<CustomerPortalProfile> {
  const message = '活动设定档资料无效。';
  if ('label' in input && (input as Record<string, unknown>).label !== undefined) throw new Error(message);
  const { profileId = null, expectedRevision = null } = input;
  if (profileId === null ? expectedRevision !== null
    : !isUuid(profileId) || !isPortalCounter(expectedRevision) || expectedRevision < 1) throw new Error(message);
  const { isDefault = false, accessMode = 'editable', defaultExpiryDays = null } = input;
  if (typeof isDefault !== 'boolean' || !ACCESS_MODES.has(accessMode)
    || (input.scopeKind !== undefined && !isCustomerPortalProfileScopeKind(input.scopeKind))
    || (input.expiryMode !== undefined && !isCustomerPortalProfileExpiryMode(input.expiryMode))
    || (input.expiryExactAt !== undefined && input.expiryExactAt !== null && !isTimestamp(input.expiryExactAt))
    || (input.intakeChildExpiryMode !== undefined && !isCustomerPortalIntakeChildExpiryMode(input.intakeChildExpiryMode))
    || (input.intakeChildExpiryOffsetDays !== undefined && !isOffsetDays(input.intakeChildExpiryOffsetDays))
    || (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null && !isTimestamp(input.intakeChildExpiryExactAt))
    || (input.intakeShowTeamName !== undefined && typeof input.intakeShowTeamName !== 'boolean')
    || (input.intakeShowEventName !== undefined && typeof input.intakeShowEventName !== 'boolean')
    || (input.allowRealtimeImport !== undefined && typeof input.allowRealtimeImport !== 'boolean')
    || (input.cutoffLocked !== undefined && typeof input.cutoffLocked !== 'boolean')
    || (input.showProductQuickPresets !== undefined && typeof input.showProductQuickPresets !== 'boolean')) throw new Error(message);

  let resolvedDefaultExpiryDays: number | null;
  let resolvedExpiryExactAt: string | null | undefined = input.expiryExactAt;
  if (input.expiryMode !== undefined) {
    if (input.expiryMode === 'days') {
      resolvedDefaultExpiryDays = expiryDays(defaultExpiryDays, message);
      if (resolvedDefaultExpiryDays === null) throw new Error(message);
      if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
      resolvedExpiryExactAt = null;
    } else if (input.expiryMode === 'exact_datetime') {
      if (typeof input.expiryExactAt !== 'string' || !isTimestamp(input.expiryExactAt)) throw new Error(message);
      resolvedDefaultExpiryDays = null;
      resolvedExpiryExactAt = input.expiryExactAt;
    } else {
      if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
      resolvedDefaultExpiryDays = null;
      resolvedExpiryExactAt = null;
    }
  } else {
    if (input.expiryExactAt !== undefined && input.expiryExactAt !== null) throw new Error(message);
    resolvedDefaultExpiryDays = expiryDays(defaultExpiryDays, message);
  }

  let resolvedIntakeChildDays: number | null | undefined;
  let resolvedIntakeChildOffsetDays: number | undefined;
  let resolvedIntakeChildExactAt: string | null | undefined;
  if (input.intakeChildExpiryMode !== undefined) {
    const childMode = input.intakeChildExpiryMode;
    if (childMode === 'days') {
      const days = expiryDays(input.intakeChildExpiryDays ?? null, message);
      if (days === null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = days;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = 0;
    } else if (childMode === 'custom') {
      const exactAt = input.intakeChildExpiryExactAt ?? null;
      const rawDays = input.intakeChildExpiryDays ?? null;
      if (exactAt !== null && rawDays !== null && rawDays !== 0) throw new Error(message);
      if (exactAt !== null) {
        resolvedIntakeChildExactAt = exactAt;
        resolvedIntakeChildDays = null;
      } else {
        resolvedIntakeChildExactAt = null;
        if (rawDays === null || rawDays === 0) {
          resolvedIntakeChildDays = null;
        } else {
          resolvedIntakeChildDays = expiryDays(rawDays, message);
        }
      }
      resolvedIntakeChildOffsetDays = 0;
    } else if (childMode === 'follow_mother' || childMode === 'inherit') {
      if (input.intakeChildExpiryDays !== undefined && input.intakeChildExpiryDays !== null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = null;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = input.intakeChildExpiryOffsetDays ?? 0;
    } else {
      if (input.intakeChildExpiryDays !== undefined && input.intakeChildExpiryDays !== null) throw new Error(message);
      if (input.intakeChildExpiryExactAt !== undefined && input.intakeChildExpiryExactAt !== null) throw new Error(message);
      resolvedIntakeChildDays = null;
      resolvedIntakeChildExactAt = null;
      resolvedIntakeChildOffsetDays = 0;
    }
  } else {
    if (input.intakeChildExpiryOffsetDays !== undefined) resolvedIntakeChildOffsetDays = input.intakeChildExpiryOffsetDays;
    if (input.intakeChildExpiryDays !== undefined) {
      resolvedIntakeChildDays = input.intakeChildExpiryDays === 0 ? null : expiryDays(input.intakeChildExpiryDays, message);
    }
    if (input.intakeChildExpiryExactAt !== undefined) resolvedIntakeChildExactAt = input.intakeChildExpiryExactAt;
  }

  const validatedIntakeDefaults = input.intakeDefaults === undefined ? undefined : validateIntakeDefaultsInput(input.intakeDefaults);
  if (validatedIntakeDefaults && !validatedIntakeDefaults.ok) throw new Error(validatedIntakeDefaults.error);
  const row = await portalSettingsRequest(scope, 'save_customer_portal_profile', {
    p_profile_id: profileId, p_expected_revision: expectedRevision,
    p_payload: {
      ...(input.scopeKind === undefined ? {} : { scopeKind: input.scopeKind }),
      name: profileName(input.name, message, true), description: portalText(input.description ?? '', 300, true, false, message),
      isDefault, accessMode, defaultExpiryDays: resolvedDefaultExpiryDays,
      ...(input.expiryMode === undefined ? {} : { expiryMode: input.expiryMode }),
      ...(resolvedExpiryExactAt === undefined ? {} : { expiryExactAt: resolvedExpiryExactAt }),
      ...(input.intakeChildExpiryMode === undefined ? {} : { intakeChildExpiryMode: input.intakeChildExpiryMode }),
      ...(resolvedIntakeChildOffsetDays === undefined ? {} : { intakeChildExpiryOffsetDays: resolvedIntakeChildOffsetDays }),
      ...(resolvedIntakeChildDays === undefined ? {} : { intakeChildExpiryDays: resolvedIntakeChildDays }),
      ...(resolvedIntakeChildExactAt === undefined ? {} : { intakeChildExpiryExactAt: resolvedIntakeChildExactAt }),
      ...(input.intakeShowTeamName === undefined ? {} : { intakeShowTeamName: input.intakeShowTeamName }),
      ...(input.intakeShowEventName === undefined ? {} : { intakeShowEventName: input.intakeShowEventName }),
      ...(input.intakeAllowedEventDays === undefined ? {} : { intakeAllowedEventDays: normalizeScopeEventDays(input.intakeAllowedEventDays) }),
      ...(input.intakeAllowedHallIds === undefined ? {} : { intakeAllowedHallIds: normalizeScopeHallIds(input.intakeAllowedHallIds) }),
      ...(input.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: chatPermissionInput(input.defaultChatPermissions) }),
      ...(input.allowRealtimeImport === undefined ? {} : { allowRealtimeImport: input.allowRealtimeImport }),
      ...(input.cutoffLocked === undefined ? {} : { cutoffLocked: input.cutoffLocked }),
      ...(input.showProductQuickPresets === undefined ? {} : { showProductQuickPresets: input.showProductQuickPresets }),
      ...(validatedIntakeDefaults ? { intakeDefaults: validatedIntakeDefaults.value } : {}),
      fieldPolicy: decodeFieldPolicy(input.fieldPolicy, message), notice: noticeInput(input.notice, message),
    },
  }, operationId, signal);
  const profile = decodeProfile(row.profile, message);
  if ((profileId !== null && profile.profileId.toLowerCase() !== profileId.toLowerCase())
    || profile.revision !== (expectedRevision ?? 0) + 1) throw new Error(message);
  return profile;
}

export async function deleteCustomerPortalProfile(scope: TaskManagementScope, input: CustomerPortalDeleteProfileInput,
  operationId: string, signal: AbortSignal): Promise<{ profileId: string; archivedAt: string }> {
  const message = '活动设定档编号或版本无效。';
  if (!isUuid(input.profileId) || !isPortalCounter(input.expectedRevision) || input.expectedRevision < 1) throw new Error(message);
  const row = await portalSettingsRequest(scope, 'delete_customer_portal_profile', {
    p_profile_id: input.profileId, p_expected_revision: input.expectedRevision,
  }, operationId, signal);
  if (!isUuid(row.profileId) || row.profileId.toLowerCase() !== input.profileId.toLowerCase() || !isTimestamp(row.archivedAt)) {
    throw new Error('删除结果无法确认，请刷新核对。');
  }
  return { profileId: row.profileId, archivedAt: row.archivedAt };
}
