import { decodeEventPriorityMode, decodeResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import {
  isCustomerPortalIntakeChildExpiryMode, decodeIntakeDefaults, decodeCustomerIdentity, decodeScopeEventDays, decodeScopeHallIds,
  type CustomerPortalIntakeStatus, type CustomerPortalIntakeVerificationMode, type CustomerPortalIntakeChildExpiryMode,
} from '../customer-portal-intake-model.ts';
import type {
  CustomerPortalProfile, CustomerPortalAccessMode, CustomerPortalChatRoomOption, CustomerPortalChatRoomKind,
  CustomerPortalLinkSummary, CustomerPortalLinkStatus, CustomerPortalTypedIntakeLinkSummary, CustomerPortalLinksResponse,
  CustomerPortalEventStatus, CustomerPortalCustomerRow, CustomerPortalAuditEvent, CustomerPortalProfileScopeKind,
  CustomerPortalEventHallOption,
} from './types.ts';
import { isCustomerPortalProfileScopeKind, isCustomerPortalProfileExpiryMode, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, sameCustomerPortalFieldPolicy } from './field-policy.ts';
import { asRecord, decodeNotice, isUuid, ACCESS_MODES, isPortalCounter, isTimestamp, expiryDays, isOffsetDays, profileName, portalText, decodeChatPermissionGrants, decodeFieldPolicy, CHAT_ROOM_KINDS, isCalendarDay, LINK_STATUSES, TOKEN_HINT_RE, isValidCustomerPortalToken, decodeActiveNotice, sameCustomerPortalNotice, isNonNegativeSafeInt, EVENT_STATUSES, AUDIT_EVENT_KINDS, ACTOR_KINDS, isRecord, defaultEventSettings, decodeEventSettings } from './codec.ts';

export function decodeProfile(value: unknown, message: string): CustomerPortalProfile {
  const row = asRecord(value, message);
  const notice = decodeNotice(row.notice, message);
  const allowRealtimeImport = row.allowRealtimeImport === undefined ? true : row.allowRealtimeImport;
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (!isUuid(row.profileId) || typeof row.isDefault !== 'boolean' || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || typeof allowRealtimeImport !== 'boolean' || typeof cutoffLocked !== 'boolean'
    || typeof showProductQuickPresets !== 'boolean'
    || !isPortalCounter(row.revision) || row.revision < 1 || !isTimestamp(row.updatedAt)
    || notice.version > row.revision) throw new Error(message);
  const decodedDefaultExpiryDays = expiryDays(row.defaultExpiryDays, message);

  if (row.sourceEventId !== undefined && !isUuid(row.sourceEventId)) throw new Error(message);
  if (row.sourceEventName !== undefined && typeof row.sourceEventName !== 'string') throw new Error(message);
  if (row.scopeKind !== undefined && !isCustomerPortalProfileScopeKind(row.scopeKind)) throw new Error(message);
  if (row.expiryMode !== undefined && !isCustomerPortalProfileExpiryMode(row.expiryMode)) throw new Error(message);
  if (row.expiryExactAt !== undefined && row.expiryExactAt !== null && !isTimestamp(row.expiryExactAt)) throw new Error(message);
  if (row.expiryMode !== undefined) {
    if ((row.expiryMode === 'days') !== (decodedDefaultExpiryDays !== null)) throw new Error(message);
    if ((row.expiryMode === 'exact_datetime') !== (row.expiryExactAt !== null && row.expiryExactAt !== undefined)) throw new Error(message);
  }
  if (row.intakeChildExpiryMode !== undefined && !isCustomerPortalIntakeChildExpiryMode(row.intakeChildExpiryMode)) {
    throw new Error(message);
  }
  if (row.intakeChildExpiryOffsetDays !== undefined && !isOffsetDays(row.intakeChildExpiryOffsetDays)) {
    throw new Error(message);
  }
  const decodedIntakeChildDays = row.intakeChildExpiryDays === undefined
    ? undefined
    : expiryDays(row.intakeChildExpiryDays, message);
  if (row.intakeChildExpiryExactAt !== undefined && row.intakeChildExpiryExactAt !== null && !isTimestamp(row.intakeChildExpiryExactAt)) {
    throw new Error(message);
  }
  if (row.intakeChildExpiryMode !== undefined) {
    const childMode = row.intakeChildExpiryMode;
    const childDays = decodedIntakeChildDays ?? null;
    const childExact = (row.intakeChildExpiryExactAt as string | null | undefined) ?? null;
    const childOffset = (row.intakeChildExpiryOffsetDays as number | undefined) ?? 0;
    if (childDays !== null && childExact !== null) throw new Error(message);
    if (childMode === 'days' && childDays === null) throw new Error(message);
    if (childMode !== 'days' && childMode !== 'custom' && (childDays !== null || childExact !== null)) throw new Error(message);
    if (childMode !== 'follow_mother' && childMode !== 'inherit' && childOffset !== 0) throw new Error(message);
  }
  if (row.intakeShowTeamName !== undefined && typeof row.intakeShowTeamName !== 'boolean') throw new Error(message);
  if (row.intakeShowEventName !== undefined && typeof row.intakeShowEventName !== 'boolean') throw new Error(message);

  return {
    profileId: row.profileId,
    ...(row.sourceEventId === undefined ? {} : { sourceEventId: row.sourceEventId }),
    ...(row.sourceEventName === undefined ? {} : { sourceEventName: row.sourceEventName }),
    ...(row.scopeKind === undefined ? {} : { scopeKind: row.scopeKind }),
    name: profileName(row.name, message), description: portalText(row.description, 300, true, false, message),
    isDefault: row.isDefault, accessMode: row.accessMode as CustomerPortalAccessMode, defaultExpiryDays: decodedDefaultExpiryDays,
    ...(row.expiryMode === undefined ? {} : { expiryMode: row.expiryMode }),
    ...(row.expiryExactAt === undefined ? {} : { expiryExactAt: row.expiryExactAt as string | null }),
    ...(row.intakeChildExpiryMode === undefined ? {} : { intakeChildExpiryMode: row.intakeChildExpiryMode }),
    ...(row.intakeChildExpiryOffsetDays === undefined ? {} : { intakeChildExpiryOffsetDays: row.intakeChildExpiryOffsetDays }),
    ...(decodedIntakeChildDays === undefined ? {} : { intakeChildExpiryDays: decodedIntakeChildDays }),
    ...(row.intakeChildExpiryExactAt === undefined ? {} : { intakeChildExpiryExactAt: row.intakeChildExpiryExactAt as string | null }),
    ...(row.intakeShowTeamName === undefined ? {} : { intakeShowTeamName: row.intakeShowTeamName }),
    ...(row.intakeShowEventName === undefined ? {} : { intakeShowEventName: row.intakeShowEventName }),
    ...(row.intakeAllowedEventDays === undefined ? {} : { intakeAllowedEventDays: decodeScopeEventDays(row.intakeAllowedEventDays, message) }),
    ...(row.intakeAllowedHallIds === undefined ? {} : { intakeAllowedHallIds: decodeScopeHallIds(row.intakeAllowedHallIds, message) }),
    allowRealtimeImport, cutoffLocked, showProductQuickPresets,
    ...(row.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: decodeChatPermissionGrants(row.defaultChatPermissions, message, 200) }),
    ...(row.intakeDefaults === undefined ? {} : { intakeDefaults: decodeIntakeDefaults(row.intakeDefaults, message) }),
    fieldPolicy: decodeFieldPolicy(row.fieldPolicy, message), notice, revision: row.revision, updatedAt: row.updatedAt,
  };
}

export function decodeChatRoomOptions(value: unknown, message: string): CustomerPortalChatRoomOption[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(message);
  const seen = new Set<string>();
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (!isUuid(item.id) || seen.has(item.id)
      || !CHAT_ROOM_KINDS.has(item.kind as CustomerPortalChatRoomKind)
      || (item.eventDay !== null && !isCalendarDay(item.eventDay))
      || (item.venueId !== null && !isUuid(item.venueId))
      || (item.hallId !== undefined && item.hallId !== null && !isUuid(item.hallId))
      || (item.hallName !== undefined && item.hallName !== null && typeof item.hallName !== 'string')
      || (item.sortOrder !== undefined && !isNonNegativeSafeInt(item.sortOrder))
      || typeof item.label !== 'string'
      || typeof item.defaultLabel !== 'string'
      || (item.customName !== null && typeof item.customName !== 'string')) {
      throw new Error(message);
    }
    const kind = item.kind as CustomerPortalChatRoomKind;
    if (kind === 'venue' ? (item.venueId === null || item.eventDay === null)
      : (item.venueId !== null || (kind === 'main' && item.eventDay !== null))) {
      throw new Error(message);
    }
    seen.add(item.id);
    return {
      id: item.id,
      kind,
      eventDay: item.eventDay as string | null,
      venueId: item.venueId as string | null,
      ...(item.hallId !== undefined ? { hallId: item.hallId as string | null } : {}),
      ...(item.hallName !== undefined ? { hallName: item.hallName as string | null } : {}),
      ...(item.sortOrder !== undefined ? { sortOrder: item.sortOrder } : {}),
      label: item.label,
      defaultLabel: item.defaultLabel,
      customName: item.customName as string | null,
    };
  });
}

export function decodeLinkSummary(value: unknown, message: string): CustomerPortalLinkSummary {
  const row = asRecord(value, message);
  const rawToken = row.token === undefined ? null : row.token;
  if (!isUuid(row.linkId) || !isUuid(row.customerId)
    || typeof row.customerName !== 'string'
    || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || !LINK_STATUSES.has(row.status as CustomerPortalLinkStatus)
    || typeof row.tokenHint !== 'string' || !TOKEN_HINT_RE.test(row.tokenHint)
    || (rawToken !== null && (typeof rawToken !== 'string' || !isValidCustomerPortalToken(rawToken)
      || rawToken.slice(-4) !== row.tokenHint || row.status === 'revoked'))
    || (row.expiresAt !== null && !isTimestamp(row.expiresAt))
    || (row.revokedAt !== null && !isTimestamp(row.revokedAt))
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
    || (row.lastAccessedAt !== null && !isTimestamp(row.lastAccessedAt))
    || (row.lastEditedAt !== null && !isTimestamp(row.lastEditedAt))
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1) {
    throw new Error(message);
  }
  const status = row.status as CustomerPortalLinkStatus;
  if ((status === 'revoked') !== (row.revokedAt !== null)) {
    throw new Error(message);
  }
  const fieldPolicyOverride = row.fieldPolicyOverride == null ? null : decodeFieldPolicy(row.fieldPolicyOverride, message);
  const effectiveFieldPolicy = row.effectiveFieldPolicy === undefined ? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY : decodeFieldPolicy(row.effectiveFieldPolicy, message);
  const noticeOverride = row.noticeOverride == null ? null : decodeNotice(row.noticeOverride, message);
  const effectiveNotice = decodeActiveNotice(row.effectiveNotice, message);
  if (fieldPolicyOverride && row.effectiveFieldPolicy !== undefined && !sameCustomerPortalFieldPolicy(fieldPolicyOverride, effectiveFieldPolicy)) {
    throw new Error(message);
  }
  if (noticeOverride && row.effectiveNotice !== undefined && (noticeOverride.enabled !== (effectiveNotice !== null)
    || (effectiveNotice && (noticeOverride.version !== effectiveNotice.version || noticeOverride.title !== effectiveNotice.title
      || !sameCustomerPortalNotice(noticeOverride, { ...effectiveNotice, enabled: true }))))) throw new Error(message);
  const allowRealtimeImportOverride = row.allowRealtimeImportOverride === undefined ? null : row.allowRealtimeImportOverride;
  if (allowRealtimeImportOverride !== null && typeof allowRealtimeImportOverride !== 'boolean') throw new Error(message);
  const effectiveAllowRealtimeImport = row.effectiveAllowRealtimeImport === undefined
    ? (allowRealtimeImportOverride ?? true)
    : row.effectiveAllowRealtimeImport;
  if (typeof effectiveAllowRealtimeImport !== 'boolean') throw new Error(message);
  if (allowRealtimeImportOverride !== null && row.effectiveAllowRealtimeImport !== undefined
    && allowRealtimeImportOverride !== effectiveAllowRealtimeImport) throw new Error(message);
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  if (typeof cutoffLocked !== 'boolean') throw new Error(message);
  const effectiveCutoffLocked = row.effectiveCutoffLocked === undefined ? cutoffLocked : row.effectiveCutoffLocked;
  if (typeof effectiveCutoffLocked !== 'boolean') throw new Error(message);
  if (cutoffLocked && !effectiveCutoffLocked) throw new Error(message);
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof showProductQuickPresets !== 'boolean') throw new Error(message);
  const effectiveShowProductQuickPresets = row.effectiveShowProductQuickPresets === undefined
    ? showProductQuickPresets
    : row.effectiveShowProductQuickPresets;
  if (typeof effectiveShowProductQuickPresets !== 'boolean') throw new Error(message);
  if (row.chatPermissionsOverride !== undefined && typeof row.chatPermissionsOverride !== 'boolean') throw new Error(message);
  const chatPermissions = decodeChatPermissionGrants(row.chatPermissions, message);
  const sourceIntakeId = row.sourceIntakeId === undefined ? undefined : row.sourceIntakeId;
  if (sourceIntakeId !== undefined && sourceIntakeId !== null && !isUuid(sourceIntakeId)) throw new Error(message);
  const sourceIntakeLabel = row.sourceIntakeLabel === undefined ? undefined : row.sourceIntakeLabel;
  if (sourceIntakeLabel !== undefined && sourceIntakeLabel !== null && typeof sourceIntakeLabel !== 'string') throw new Error(message);
  if (row.hasRecoveryPin !== undefined && typeof row.hasRecoveryPin !== 'boolean') throw new Error(message);
  if (row.recoveryPinLocked !== undefined && typeof row.recoveryPinLocked !== 'boolean') throw new Error(message);
  const customerIdentity = row.customerIdentity === undefined ? undefined : decodeCustomerIdentity(row.customerIdentity, message);
  return {
    fieldPolicyOverride, effectiveFieldPolicy, noticeOverride, effectiveNotice,
    allowRealtimeImportOverride, effectiveAllowRealtimeImport, cutoffLocked, effectiveCutoffLocked,
    showProductQuickPresets, effectiveShowProductQuickPresets, chatPermissions,
    ...(row.chatPermissionsOverride === undefined ? {} : { chatPermissionsOverride: row.chatPermissionsOverride }),
    ...(sourceIntakeId === undefined ? {} : { sourceIntakeId: sourceIntakeId as string | null }),
    ...(sourceIntakeLabel === undefined ? {} : { sourceIntakeLabel: sourceIntakeLabel as string | null }),
    ...(row.hasRecoveryPin === undefined ? {} : { hasRecoveryPin: row.hasRecoveryPin }),
    ...(row.recoveryPinLocked === undefined ? {} : { recoveryPinLocked: row.recoveryPinLocked }),
    ...(customerIdentity === undefined ? {} : { customerIdentity }),
    linkId: row.linkId,
    customerId: row.customerId,
    customerName: row.customerName,
    accessMode: row.accessMode as CustomerPortalAccessMode,
    status,
    token: rawToken,
    tokenHint: row.tokenHint,
    expiresAt: row.expiresAt as string | null,
    revokedAt: row.revokedAt as string | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastAccessedAt: row.lastAccessedAt as string | null,
    lastEditedAt: row.lastEditedAt as string | null,
    revision: row.revision,
  };
}

export const INTAKE_STATUSES = new Set<CustomerPortalIntakeStatus>([
  'active', 'full', 'visit_limit_reached', 'expired', 'revoked',
]);
export const INTAKE_VERIFICATION_MODES = new Set<CustomerPortalIntakeVerificationMode>(['none', 'passcode', 'qa']);
export const INTAKE_CHILD_EXPIRY_MODES = new Set<CustomerPortalIntakeChildExpiryMode>([
  'inherit', 'follow_mother', 'until_event_end', 'days', 'never', 'custom',
]);

export function decodeCustomerPortalIntakeLinkSummary(
  value: unknown,
  message = '公开招单链接资料无法识别，请刷新重试。',
): CustomerPortalTypedIntakeLinkSummary {
  const row = asRecord(value, message);
  const rawToken = row.token === undefined ? null : row.token;
  const childExpiryOffsetDays = row.childExpiryOffsetDays === undefined ? 0 : row.childExpiryOffsetDays;
  const childExpiryExactAt = row.childExpiryExactAt === undefined ? null : row.childExpiryExactAt;
  const showTeamName = row.showTeamName === undefined ? false : row.showTeamName;
  const showEventName = row.showEventName === undefined ? true : row.showEventName;
  if (
    !isUuid(row.intakeId)
    || typeof row.label !== 'string'
    || !INTAKE_STATUSES.has(row.status as CustomerPortalIntakeStatus)
    || typeof row.tokenHint !== 'string' || !TOKEN_HINT_RE.test(row.tokenHint)
    || (rawToken !== null && (typeof rawToken !== 'string' || !isValidCustomerPortalToken(rawToken)
      || rawToken.slice(-4) !== row.tokenHint || row.status === 'revoked'))
    || (row.expiresAt !== null && !isTimestamp(row.expiresAt))
    || (row.revokedAt !== null && !isTimestamp(row.revokedAt))
    || !isNonNegativeSafeInt(row.maxClaims) || !isNonNegativeSafeInt(row.claimCount)
    || !isNonNegativeSafeInt(row.maxVisits) || !isNonNegativeSafeInt(row.visitCount)
    || !isNonNegativeSafeInt(row.activeSpawnedCount) || !isNonNegativeSafeInt(row.spawnedWithRecordedCount)
    || !INTAKE_VERIFICATION_MODES.has(row.verificationMode as CustomerPortalIntakeVerificationMode)
    || typeof row.verificationQuestion !== 'string'
    || typeof row.passcode !== 'string'
    || !Array.isArray(row.answers) || !row.answers.every(a => typeof a === 'string')
    || !ACCESS_MODES.has(row.accessMode as CustomerPortalAccessMode)
    || !INTAKE_CHILD_EXPIRY_MODES.has(row.childExpiryMode as CustomerPortalIntakeChildExpiryMode)
    || (row.childExpiryDays !== null && (!isNonNegativeSafeInt(row.childExpiryDays) || row.childExpiryDays < 1 || row.childExpiryDays > 365))
    || !isOffsetDays(childExpiryOffsetDays)
    || (childExpiryExactAt !== null && !isTimestamp(childExpiryExactAt))
    || typeof showTeamName !== 'boolean'
    || typeof showEventName !== 'boolean'
    || (row.allowRealtimeImportOverride !== null && typeof row.allowRealtimeImportOverride !== 'boolean')
    || typeof row.cutoffLocked !== 'boolean'
    || typeof row.chatPermissionsOverride !== 'boolean'
    || (row.lastClaimedAt !== null && !isTimestamp(row.lastClaimedAt))
    || (row.lastVisitedAt !== null && !isTimestamp(row.lastVisitedAt))
    || !isTimestamp(row.createdAt)
    || !isTimestamp(row.updatedAt)
    || !isPortalCounter(row.revision) || row.revision < 1
  ) {
    throw new Error(message);
  }
  const childExpiryMode = row.childExpiryMode as CustomerPortalIntakeChildExpiryMode;
  const childExpiryDays = row.childExpiryDays as number | null;
  if (childExpiryMode === 'days') {
    if (childExpiryDays === null || childExpiryExactAt !== null || childExpiryOffsetDays !== 0) throw new Error(message);
  } else if (childExpiryMode === 'custom') {
    if ((childExpiryDays !== null && childExpiryExactAt !== null) || childExpiryOffsetDays !== 0) throw new Error(message);
  } else if (childExpiryMode === 'follow_mother' || childExpiryMode === 'inherit') {
    if (childExpiryDays !== null || childExpiryExactAt !== null) throw new Error(message);
  } else {
    if (childExpiryDays !== null || childExpiryExactAt !== null || childExpiryOffsetDays !== 0) throw new Error(message);
  }
  const fieldPolicyOverride = row.fieldPolicyOverride == null ? null : decodeFieldPolicy(row.fieldPolicyOverride, message);
  const effectiveFieldPolicy = decodeFieldPolicy(row.effectiveFieldPolicy, message);
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof showProductQuickPresets !== 'boolean') throw new Error(message);
  const effectiveShowProductQuickPresets = row.effectiveShowProductQuickPresets === undefined
    ? showProductQuickPresets
    : row.effectiveShowProductQuickPresets;
  if (typeof effectiveShowProductQuickPresets !== 'boolean') throw new Error(message);
  const noticeOverride = row.noticeOverride == null ? null : decodeNotice(row.noticeOverride, message);
  const effectiveNotice = decodeActiveNotice(row.effectiveNotice, message);
  const chatPermissions = decodeChatPermissionGrants(row.chatPermissions, message, 200);
  const effectiveChatPermissions = decodeChatPermissionGrants(row.effectiveChatPermissions, message, 200);
  return {
    intakeId: row.intakeId,
    ...(row.allowedEventDays === undefined ? {} : { allowedEventDays: decodeScopeEventDays(row.allowedEventDays, message) }),
    ...(row.allowedHallIds === undefined ? {} : { allowedHallIds: decodeScopeHallIds(row.allowedHallIds, message) }),
    label: row.label,
    status: row.status as CustomerPortalIntakeStatus,
    token: rawToken,
    tokenHint: row.tokenHint,
    expiresAt: row.expiresAt as string | null,
    revokedAt: row.revokedAt as string | null,
    maxClaims: row.maxClaims,
    claimCount: row.claimCount,
    maxVisits: row.maxVisits,
    visitCount: row.visitCount,
    activeSpawnedCount: row.activeSpawnedCount,
    spawnedWithRecordedCount: row.spawnedWithRecordedCount,
    verificationMode: row.verificationMode as CustomerPortalIntakeVerificationMode,
    verificationQuestion: row.verificationQuestion,
    passcode: row.passcode,
    answers: [...row.answers],
    accessMode: row.accessMode as CustomerPortalAccessMode,
    childExpiryMode,
    childExpiryDays,
    childExpiryOffsetDays,
    childExpiryExactAt: childExpiryExactAt as string | null,
    showTeamName,
    showEventName,
    allowRealtimeImportOverride: row.allowRealtimeImportOverride as boolean | null,
    cutoffLocked: row.cutoffLocked,
    showProductQuickPresets,
    effectiveShowProductQuickPresets,
    fieldPolicyOverride,
    effectiveFieldPolicy,
    noticeOverride,
    effectiveNotice,
    chatPermissionsOverride: row.chatPermissionsOverride,
    chatPermissions,
    effectiveChatPermissions,
    lastClaimedAt: row.lastClaimedAt as string | null,
    lastVisitedAt: row.lastVisitedAt as string | null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revision: row.revision,
  };
}

function decodeEventHalls(value: unknown, message: string): CustomerPortalEventHallOption[] {
  if (!Array.isArray(value)) throw new Error(message);
  const seen = new Set<string>();
  return Array.from(value, item => {
    const hall = asRecord(item, message);
    if (!isUuid(hall.id) || seen.has(hall.id.toLowerCase()) || typeof hall.name !== 'string'
      || !isUuid(hall.venueId) || typeof hall.venueName !== 'string' || !isNonNegativeSafeInt(hall.sortOrder)
      || !Array.isArray(hall.mappedDays)) throw new Error(message);
    const mappedDays = [...hall.mappedDays];
    if (!mappedDays.every(isCalendarDay) || new Set(mappedDays).size !== mappedDays.length) throw new Error(message);
    seen.add(hall.id.toLowerCase());
    return {
      id: hall.id.toLowerCase(), name: hall.name, venueId: hall.venueId.toLowerCase(), venueName: hall.venueName,
      sortOrder: hall.sortOrder, mappedDays,
    };
  });
}

export function decodeLinksResponse(value: unknown, expectedEventId: string): CustomerPortalLinksResponse {
  const message = '分享链接列表资料无法识别，请刷新重试。';
  const row = asRecord(value, message);
  const supportsIntakeUntilEventEnd = row.eventEndsAt !== undefined && Array.isArray(row.extendedIntakeLinks);
  if (row.eventId !== expectedEventId
    || (row.teamName !== undefined && typeof row.teamName !== 'string')
    || (row.eventStartsAt !== undefined && row.eventStartsAt !== null && !isTimestamp(row.eventStartsAt))
    || (row.eventEndsAt !== undefined && row.eventEndsAt !== null && !isTimestamp(row.eventEndsAt))
    || (row.eventDays !== undefined && (!Array.isArray(row.eventDays) || !row.eventDays.every(isCalendarDay)))
    || (row.teamProfiles !== undefined && !Array.isArray(row.teamProfiles))
    || (row.extendedIntakeLinks !== undefined && !Array.isArray(row.extendedIntakeLinks))
    || (row.v050IntakeLinks !== undefined && !Array.isArray(row.v050IntakeLinks))
    || typeof row.eventName !== 'string' || !row.eventName.trim()
    || !EVENT_STATUSES.has(row.eventStatus as CustomerPortalEventStatus)
    || !Array.isArray(row.customers)
    || !Array.isArray(row.links)
    || !Array.isArray(row.recentEvents)) {
    throw new Error(message);
  }

  const seenCustomers = new Set<string>();
  const customers: CustomerPortalCustomerRow[] = row.customers.map(entry => {
    const item = asRecord(entry, message);
    if (!isUuid(item.customerId) || seenCustomers.has(item.customerId)
      || typeof item.customerName !== 'string'
      || typeof item.sourceSystem !== 'string'
      || !isNonNegativeSafeInt(item.taskCount)
      || !isNonNegativeSafeInt(item.recordedCount)
      || item.recordedCount > item.taskCount) {
      throw new Error(message);
    }
    seenCustomers.add(item.customerId);
    const activeLink = item.activeLink === null ? null : decodeLinkSummary(item.activeLink, message);
    if (activeLink && activeLink.customerId !== item.customerId) {
      throw new Error(message);
    }
    const customerIdentity = item.customerIdentity === undefined ? undefined : decodeCustomerIdentity(item.customerIdentity, message);
    return {
      customerId: item.customerId,
      customerName: item.customerName,
      ...(customerIdentity === undefined ? {} : { customerIdentity }),
      sourceSystem: item.sourceSystem,
      taskCount: item.taskCount,
      recordedCount: item.recordedCount,
      activeLink,
    };
  });

  const seenLinks = new Set<string>();
  const links: CustomerPortalLinkSummary[] = row.links.map(entry => {
    const summary = decodeLinkSummary(entry, message);
    if (seenLinks.has(summary.linkId)) throw new Error(message);
    seenLinks.add(summary.linkId);
    return summary;
  });

  const decodeAuditEvents = (entries: readonly unknown[]): CustomerPortalAuditEvent[] => {
    const seenEvents = new Set<string>();
    return entries.map(entry => {
      const item = asRecord(entry, message);
      if (!isUuid(item.id) || seenEvents.has(item.id)
        || (item.linkId !== null && !isUuid(item.linkId)) || !isUuid(item.customerId)
        || typeof item.customerName !== 'string'
        || !AUDIT_EVENT_KINDS.has(item.eventKind as CustomerPortalAuditEvent['eventKind'])
        || !ACTOR_KINDS.has(item.actorKind as CustomerPortalAuditEvent['actorKind'])
        || typeof item.actorName !== 'string'
        || !isRecord(item.details)
        || !isTimestamp(item.occurredAt)) {
        throw new Error(message);
      }
      seenEvents.add(item.id);
      return {
        id: item.id,
        linkId: item.linkId as string | null,
        customerId: item.customerId,
        customerName: item.customerName,
        eventKind: item.eventKind as CustomerPortalAuditEvent['eventKind'],
        actorKind: item.actorKind as CustomerPortalAuditEvent['actorKind'],
        actorName: item.actorName,
        details: { ...item.details },
        occurredAt: item.occurredAt,
      };
    });
  };

  if (row.extendedRecentEvents !== undefined && !Array.isArray(row.extendedRecentEvents)) {
    throw new Error(message);
  }
  if (row.intakeRecentEvents !== undefined && !Array.isArray(row.intakeRecentEvents)) {
    throw new Error(message);
  }
  if (row.boothMetadataRecentEvents !== undefined && !Array.isArray(row.boothMetadataRecentEvents)) {
    throw new Error(message);
  }
  const baseAuditEvents = decodeAuditEvents(
    Array.isArray(row.extendedRecentEvents) ? row.extendedRecentEvents : row.recentEvents,
  );
  const intakeAuditEvents = Array.isArray(row.intakeRecentEvents)
    ? decodeAuditEvents(row.intakeRecentEvents)
    : [];
  const boothMetadataAuditEvents = Array.isArray(row.boothMetadataRecentEvents)
    ? decodeAuditEvents(row.boothMetadataRecentEvents)
    : [];
  const recentEvents = intakeAuditEvents.length === 0 && boothMetadataAuditEvents.length === 0
    ? baseAuditEvents
    : (() => {
        const mergedEventsMap = new Map<string, CustomerPortalAuditEvent>();
        for (const event of baseAuditEvents) mergedEventsMap.set(event.id, event);
        for (const event of intakeAuditEvents) mergedEventsMap.set(event.id, event);
        for (const event of boothMetadataAuditEvents) mergedEventsMap.set(event.id, event);
        return [...mergedEventsMap.values()]
          .sort((a, b) => (Date.parse(b.occurredAt) - Date.parse(a.occurredAt)) || a.id.localeCompare(b.id))
          .slice(0, 50);
      })();

  const { isTeamMember = false, profiles: rawProfiles = [] } = row;
  if (typeof isTeamMember !== 'boolean' || !Array.isArray(rawProfiles) || rawProfiles.length > 90) throw new Error(message);
  const profiles = rawProfiles.map(profile => decodeProfile(profile, message));
  if (new Set(profiles.map(profile => profile.profileId)).size !== profiles.length) throw new Error(message);
  const scopeCounts = new Map<CustomerPortalProfileScopeKind, number>();
  const scopeDefaults = new Map<CustomerPortalProfileScopeKind, number>();
  for (const profile of profiles) {
    const scope = profile.scopeKind ?? 'existing_customer';
    const nextCount = (scopeCounts.get(scope) ?? 0) + 1;
    if (nextCount > 30) throw new Error(message);
    scopeCounts.set(scope, nextCount);
    if (profile.isDefault) {
      const nextDefaults = (scopeDefaults.get(scope) ?? 0) + 1;
      if (nextDefaults > 1) throw new Error(message);
      scopeDefaults.set(scope, nextDefaults);
    }
  }
  const teamProfiles = row.teamProfiles === undefined
    ? undefined
    : (() => {
        const decoded = (row.teamProfiles as unknown[]).map(profile => decodeProfile(profile, message));
        if (new Set(decoded.map(profile => profile.profileId)).size !== decoded.length) throw new Error(message);
        const eventScopeDefaults = new Map<string, number>();
        for (const profile of decoded) {
          if (profile.isDefault) {
            const key = `${(profile.sourceEventId ?? expectedEventId).toLowerCase()}:${profile.scopeKind ?? 'existing_customer'}`;
            const nextDefaults = (eventScopeDefaults.get(key) ?? 0) + 1;
            if (nextDefaults > 1) throw new Error(message);
            eventScopeDefaults.set(key, nextDefaults);
          }
        }
        return decoded;
      })();
  const chatRooms = decodeChatRoomOptions(row.chatRooms, message);
  const eventSettingsRaw = isRecord(row.eventSettings) ? row.eventSettings : null;
  const supportsStage8fControls = Array.isArray(row.chatRooms)
    || typeof eventSettingsRaw?.allowRealtimeImport === 'boolean';
  const rawIntakeLinks = Array.isArray(row.v050IntakeLinks)
    ? row.v050IntakeLinks
    : Array.isArray(row.extendedIntakeLinks)
      ? row.extendedIntakeLinks
      : row.intakeLinks;
  const supportsPublicIntake = Array.isArray(rawIntakeLinks);
  const intakeLinks: CustomerPortalTypedIntakeLinkSummary[] = supportsPublicIntake
    ? rawIntakeLinks.map(entry => decodeCustomerPortalIntakeLinkSummary(entry, message))
    : [];
  const supportsPortalV050Controls = teamProfiles !== undefined
    && Array.isArray(row.v050IntakeLinks)
    && row.teamName !== undefined
    && row.eventStartsAt !== undefined
    && row.eventDays !== undefined;
  return {
    isTeamMember, supportsStage8fControls, supportsStage8mControls: Array.isArray(eventSettingsRaw?.defaultChatPermissions),
    supportsProductQuickPresets: typeof eventSettingsRaw?.showProductQuickPresets === 'boolean',
    supportsPublicIntake, intakeLinks,
    supportsIntakeUntilEventEnd,
    supportsIntakeScope: Array.isArray(row.eventHalls),
    ...(row.eventHalls === undefined ? {} : { eventHalls: decodeEventHalls(row.eventHalls, message) }),
    supportsPortalV050Controls,
    ...(row.teamName !== undefined ? { teamName: row.teamName as string } : {}),
    ...(row.eventStartsAt !== undefined ? { eventStartsAt: row.eventStartsAt as string | null } : {}),
    ...(row.eventEndsAt !== undefined ? { eventEndsAt: row.eventEndsAt as string | null } : {}),
    ...(row.eventDays !== undefined ? { eventDays: [...(row.eventDays as string[])] } : {}),
    profiles,
    ...(teamProfiles !== undefined ? { teamProfiles } : {}),
    chatRooms,
    eventSettings: row.eventSettings === undefined ? defaultEventSettings() : decodeEventSettings(row.eventSettings, message),
    eventId: row.eventId,
    eventName: row.eventName,
    eventPriorityMode: decodeEventPriorityMode(row.eventPriorityMode),
    priorityDisplayStyle: decodeResolvedPriorityDisplayStyle(row.priorityDisplayStyle, message),
    supportsPriorityControls: row.eventPriorityMode !== undefined,
    eventStatus: row.eventStatus as CustomerPortalEventStatus,
    customers,
    links,
    recentEvents,
  };
}
