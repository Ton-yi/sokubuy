import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { CustomerPortalAccessMode, CustomerPortalFieldPolicy, CustomerPortalNoticeInput, CustomerPortalTypedIntakeLinkSummary, CustomerPortalProfile, CustomerPortalChatRoomOption, CustomerPortalEventHallOption, CustomerPortalEventSettings } from '../../lib/customer-portal.ts';
import type { CustomerPortalIntakeLinkPayloadInput } from '../../lib/customer-portal-intake.ts';
import { resolveProfileExactDateTimeForEvent, sanitizeCrossEventNoticeImages } from '../../lib/customer-portal-settings.ts';
import { type ChildLinkExpiryValue, isValidIsoDateTime, fromChildExpiryDbFields, DEFAULT_CHILD_LINK_EXPIRY, toChildExpiryDbFields } from '../../lib/frosted-datetime-model.ts';
import { type CustomerPortalIntakeDefaults, normalizeIntakeDefaults, sameCustomerPortalIntakeDefaults, validateIntakeDefaultsInput } from '../../lib/customer-portal-intake-model.ts';
import { type OverrideChoice, cloneFieldPolicy, toNoticeInput, DAY_MS, normalizeNoticeInput, validateNoticeInput } from './model.ts';
import { policyForSubmit } from './FieldPolicyEditor.tsx';
import { type Grant, type RuleContext, activeGrants } from './rule-model.tsx';
import { type ProfileScopeFilterResult, filterProfileScopeForEvent, normalizeScopeValues } from './intake-scope.ts';

export {
  normalizeScopeValues,
  sameScopeValues,
  computeIntakeScopeSummary,
  filterProfileScopeForEvent,
  formatIntakeScopeDayChip,
  resolveScopeHallsDisplay,
  hasActiveIntakeScope,
} from './intake-scope.ts';
export type { IntakeScopeSummary, ProfileScopeFilterResult } from './intake-scope.ts';

/* --------------------------------------------------------------------------
   Shared Intake Form helpers (pure, for reuse by GenerateDialog & EditIntakeDialog)
   -------------------------------------------------------------------------- */

export type IntakeFormRules = {
  label: string;
  expiresAtIso: string | null;
  intakeDefaults: CustomerPortalIntakeDefaults;
  accessMode: CustomerPortalAccessMode;
  childExpiry: ChildLinkExpiryValue;
  /**
   * Legacy `until_event_end` child expiry carried over from the edited link or an applied profile.
   * While set it wins over `childExpiry` on submit; any interaction with the child-expiry tabs clears it.
   */
  preservedChildExpiryMode: 'until_event_end' | null;
  showTeamName: boolean;
  showEventName: boolean;
  realtime: boolean | null;
  cutoff: boolean;
  policyMode: OverrideChoice;
  policy: CustomerPortalFieldPolicy;
  showProductQuickPresets: boolean;
  noticeMode: OverrideChoice;
  notice: CustomerPortalNoticeInput;
  chatMode: OverrideChoice;
  grants: Grant[];
  /** Whether the link only accepts the days / halls below; an empty list leaves that dimension open. */
  scopeRestricted: boolean;
  allowedEventDays: string[];
  allowedHallIds: string[];
};

export function parseIntakeChildExpiryDays(raw: string): number | 'invalid' {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 'invalid';
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(n) || n < 1 || n > 365) return 'invalid';
  return n;
}

export function initialIntakeFormRules(
  context: Pick<RuleContext, 'eventSettings' | 'chatRooms'> & { eventEndsAt?: string | null },
  editing?: CustomerPortalTypedIntakeLinkSummary,
  nowMs: number = Date.now(),
): IntakeFormRules {
  const { eventSettings, chatRooms } = context;
  if (editing) {
    return {
      label: editing.label,
      expiresAtIso: isValidIsoDateTime(editing.expiresAt) ? editing.expiresAt : null,
      intakeDefaults: normalizeIntakeDefaults({
        maxClaims: editing.maxClaims,
        maxVisits: editing.maxVisits,
        verificationMode: editing.verificationMode,
        verificationQuestion: editing.verificationQuestion,
        passcode: editing.passcode,
        answers: editing.answers.length > 0 ? [...editing.answers] : [],
      }),
      accessMode: editing.accessMode,
      childExpiry: fromChildExpiryDbFields({
        childExpiryMode: editing.childExpiryMode,
        childExpiryOffsetDays: editing.childExpiryOffsetDays,
        childExpiryDays: editing.childExpiryDays,
        childExpiryExactAt: editing.childExpiryExactAt,
      }),
      preservedChildExpiryMode: editing.childExpiryMode === 'until_event_end' ? 'until_event_end' : null,
      showTeamName: editing.showTeamName ?? false,
      showEventName: editing.showEventName ?? true,
      realtime: editing.allowRealtimeImportOverride,
      cutoff: editing.cutoffLocked,
      policyMode: editing.fieldPolicyOverride ? 'custom' : 'inherit',
      policy: cloneFieldPolicy(editing.fieldPolicyOverride ?? editing.effectiveFieldPolicy),
      showProductQuickPresets: editing.fieldPolicyOverride
        ? editing.showProductQuickPresets
        : eventSettings.showProductQuickPresets,
      noticeMode: editing.noticeOverride ? 'custom' : 'inherit',
      notice: toNoticeInput(editing.noticeOverride ?? eventSettings.notice),
      chatMode: editing.chatPermissionsOverride ? 'custom' : 'inherit',
      grants: activeGrants(
        editing.chatPermissionsOverride ? editing.chatPermissions : editing.effectiveChatPermissions,
        chatRooms,
      ),
      scopeRestricted: editing.allowedEventDays != null || editing.allowedHallIds != null,
      allowedEventDays: normalizeScopeValues(editing.allowedEventDays),
      allowedHallIds: normalizeScopeValues(editing.allowedHallIds),
    };
  }
  const eventEndsAt = context.eventEndsAt;
  const defaultExpiresAtIso = isValidIsoDateTime(eventEndsAt) && Date.parse(eventEndsAt) > nowMs ? eventEndsAt : null;
  return {
    label: '',
    expiresAtIso: defaultExpiresAtIso,
    intakeDefaults: normalizeIntakeDefaults(eventSettings.intakeDefaults),
    accessMode: eventSettings.configured ? eventSettings.defaultAccessMode : 'editable',
    childExpiry: { ...DEFAULT_CHILD_LINK_EXPIRY },
    preservedChildExpiryMode: null,
    showTeamName: false,
    showEventName: true,
    realtime: null,
    cutoff: false,
    policyMode: 'inherit',
    policy: cloneFieldPolicy(eventSettings.fieldPolicy),
    showProductQuickPresets: eventSettings.showProductQuickPresets,
    noticeMode: 'inherit',
    notice: toNoticeInput(eventSettings.notice),
    chatMode: 'inherit',
    grants: activeGrants(eventSettings.defaultChatPermissions, chatRooms),
    scopeRestricted: false,
    allowedEventDays: [],
    allowedHallIds: [],
  };
}

export function applyProfileToIntakeFormRules(
  current: IntakeFormRules,
  profile: CustomerPortalProfile,
  chatRooms: readonly CustomerPortalChatRoomOption[],
  options?: {
    currentEventId?: string;
    eventEndsAt?: string | null;
    nowMs?: number;
    /** Called with `true` when an expired cross-event exact datetime was snapped to this event's end. */
    onAdapted?: (adapted: boolean) => void;
    eventDays?: readonly string[];
    eventHalls?: readonly CustomerPortalEventHallOption[];
    /** Called when some of the profile's days / halls do not exist in this event and were dropped. */
    onScopeFiltered?: (info: Pick<ProfileScopeFilterResult, 'droppedDays' | 'droppedHalls' | 'fellBackToAll'>) => void;
  },
): IntakeFormRules {
  const currentEventId = options?.currentEventId ?? '';
  const eventEndsAt = options?.eventEndsAt ?? null;
  const resolveExact = (exactAt: string | null | undefined) => {
    const res = resolveProfileExactDateTimeForEvent({
      exactAt,
      profileEventId: profile.sourceEventId,
      currentEventId,
      currentEventEndsAt: eventEndsAt,
      nowMs: options?.nowMs,
    });
    if (res.adaptedToEventEnd) options?.onAdapted?.(true);
    return res.resolvedAt;
  };

  let expiresAtIso = current.expiresAtIso;
  if (profile.expiryMode === 'never') {
    expiresAtIso = null;
  } else if (profile.expiryMode === 'until_event_end') {
    expiresAtIso = isValidIsoDateTime(eventEndsAt) ? eventEndsAt : null;
  } else if (profile.expiryMode === 'exact_datetime') {
    expiresAtIso = resolveExact(profile.expiryExactAt);
  }

  let childExpiry: ChildLinkExpiryValue;
  if (profile.intakeChildExpiryMode !== undefined) {
    if (profile.intakeChildExpiryMode === 'custom' && isValidIsoDateTime(profile.intakeChildExpiryExactAt)) {
      childExpiry = { mode: 'custom', days: 0, exactAt: resolveExact(profile.intakeChildExpiryExactAt) };
    } else {
      childExpiry = fromChildExpiryDbFields({
        childExpiryMode: profile.intakeChildExpiryMode,
        childExpiryOffsetDays: profile.intakeChildExpiryOffsetDays,
        childExpiryDays: profile.intakeChildExpiryDays,
        childExpiryExactAt: profile.intakeChildExpiryExactAt,
      });
    }
  } else {
    childExpiry = profile.defaultExpiryDays == null
      ? { mode: 'custom', days: 0, exactAt: null }
      : { mode: 'custom', days: profile.defaultExpiryDays, exactAt: null };
  }

  const { scopeRestricted, allowedEventDays, allowedHallIds, droppedDays, droppedHalls, fellBackToAll } =
    filterProfileScopeForEvent({
      profileDays: profile.intakeAllowedEventDays,
      profileHallIds: profile.intakeAllowedHallIds,
      eventDays: options?.eventDays,
      eventHalls: options?.eventHalls,
    });
  if (droppedDays > 0 || droppedHalls > 0 || fellBackToAll) {
    options?.onScopeFiltered?.({ droppedDays, droppedHalls, fellBackToAll });
  }

  const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, currentEventId);
  return {
    ...current,
    expiresAtIso,
    intakeDefaults: normalizeIntakeDefaults(profile.intakeDefaults),
    accessMode: profile.accessMode,
    childExpiry,
    preservedChildExpiryMode: profile.intakeChildExpiryMode === 'until_event_end' ? 'until_event_end' : null,
    showTeamName: profile.intakeShowTeamName ?? false,
    showEventName: profile.intakeShowEventName ?? true,
    realtime: profile.allowRealtimeImport,
    cutoff: profile.cutoffLocked,
    policyMode: 'custom',
    policy: cloneFieldPolicy(profile.fieldPolicy),
    showProductQuickPresets: profile.showProductQuickPresets,
    noticeMode: 'custom',
    notice: { ...toNoticeInput(profile.notice), images: safeImages },
    chatMode: 'custom',
    grants: activeGrants(profile.defaultChatPermissions, chatRooms),
    scopeRestricted,
    allowedEventDays,
    allowedHallIds,
  };
}

export function isIntakeFormPureInherit(
  rules: IntakeFormRules,
  defaults: CustomerPortalEventSettings,
): boolean {
  return (
    rules.policyMode === 'inherit'
    && rules.noticeMode === 'inherit'
    && rules.chatMode === 'inherit'
    && rules.realtime === null
    && !rules.cutoff
    && rules.childExpiry.mode === 'follow_mother'
    && rules.childExpiry.offsetDays === 0
    && rules.preservedChildExpiryMode === null
    && !rules.showTeamName
    && rules.showEventName
    && !rules.scopeRestricted
    && rules.accessMode === (defaults.configured ? defaults.defaultAccessMode : 'editable')
    && sameCustomerPortalIntakeDefaults(rules.intakeDefaults, defaults.intakeDefaults)
  );
}

export function buildIntakeSubmitPayload(
  rules: IntakeFormRules,
  context: Pick<RuleContext, 'chatRooms' | 'supportsStage8fControls' | 'supportsPriorityControls'> & {
    supportsProductQuickPresets?: boolean;
    supportsPortalV050Controls?: boolean;
    supportsIntakeScope?: boolean;
    eventDays?: readonly string[];
    eventHalls?: readonly CustomerPortalEventHallOption[];
  },
  nowMs: number = Date.now(),
  locale: SupportedLocale = 'zh-CN',
): { ok: true; payload: CustomerPortalIntakeLinkPayloadInput } | { ok: false; error: string } {
  const t = getTasksTranslator(locale);
  const label = rules.label.trim();
  if ([...label].length > 120) return { ok: false, error: t('cpinLabelMaxLenError') };

  const checked = validateIntakeDefaultsInput(rules.intakeDefaults);
  if (!checked.ok) return { ok: false, error: checked.error };

  let expiresAt: string | null = null;
  if (rules.expiresAtIso !== null) {
    if (!isValidIsoDateTime(rules.expiresAtIso) || Date.parse(rules.expiresAtIso) <= nowMs) {
      return { ok: false, error: t('cpinMotherExpiryPastError') };
    }
    expiresAt = new Date(rules.expiresAtIso).toISOString();
  }

  const supportsV050 = context.supportsPortalV050Controls !== false;
  const preservesUntilEventEnd = rules.preservedChildExpiryMode === 'until_event_end';
  const childDb = toChildExpiryDbFields(rules.childExpiry);
  if (!preservesUntilEventEnd) {
    if (childDb.childExpiryExactAt !== null && Date.parse(childDb.childExpiryExactAt) <= nowMs) {
      return { ok: false, error: t('cpinChildExpiryPastError') };
    }
    if (childDb.childExpiryMode === 'follow_mother' && expiresAt !== null
      && Date.parse(expiresAt) + childDb.childExpiryOffsetDays * DAY_MS <= nowMs) {
      return { ok: false, error: t('cpinChildOffsetPastError') };
    }
  }
  if (!supportsV050) {
    // Pre-v0.5.0 databases cannot store these options; reject instead of silently downgrading them.
    if (!preservesUntilEventEnd && childDb.childExpiryMode === 'follow_mother' && childDb.childExpiryOffsetDays !== 0) {
      return { ok: false, error: t('cpinDbNoOffsetError') };
    }
    if (!preservesUntilEventEnd && childDb.childExpiryMode === 'custom' && childDb.childExpiryExactAt !== null) {
      return { ok: false, error: t('cpinDbNoExactError') };
    }
    if (rules.showTeamName || !rules.showEventName) {
      return { ok: false, error: t('cpinDbNoNameToggleError') };
    }
  }
  type ChildExpiryFields = Pick<CustomerPortalIntakeLinkPayloadInput,
    'childExpiryMode' | 'childExpiryDays' | 'childExpiryOffsetDays' | 'childExpiryExactAt' | 'showTeamName' | 'showEventName'>;
  let childExpiryFields: ChildExpiryFields;
  if (supportsV050) {
    const displayFields = { showTeamName: rules.showTeamName, showEventName: rules.showEventName };
    childExpiryFields = preservesUntilEventEnd
      ? {
          childExpiryMode: 'until_event_end',
          childExpiryOffsetDays: 0,
          childExpiryDays: null,
          childExpiryExactAt: null,
          ...displayFields,
        }
      : {
          childExpiryMode: childDb.childExpiryMode,
          childExpiryOffsetDays: childDb.childExpiryOffsetDays,
          childExpiryDays: childDb.childExpiryDays,
          childExpiryExactAt: childDb.childExpiryExactAt,
          ...displayFields,
        };
  } else if (preservesUntilEventEnd) {
    childExpiryFields = { childExpiryMode: 'until_event_end', childExpiryDays: null };
  } else if (childDb.childExpiryMode === 'follow_mother') {
    childExpiryFields = { childExpiryMode: 'inherit', childExpiryDays: null };
  } else if (childDb.childExpiryDays !== null) {
    childExpiryFields = { childExpiryMode: 'days', childExpiryDays: childDb.childExpiryDays };
  } else {
    childExpiryFields = { childExpiryMode: 'never', childExpiryDays: null };
  }

  let scopeFields: Pick<CustomerPortalIntakeLinkPayloadInput, 'allowedEventDays' | 'allowedHallIds'> = {};
  if (rules.scopeRestricted) {
    if (context.supportsIntakeScope === false) return { ok: false, error: t('cpinDbNoScopeError') };
    const rawDays = normalizeScopeValues(rules.allowedEventDays);
    const rawHallIds = normalizeScopeValues(rules.allowedHallIds);
    let days = rawDays;
    let hallIds = rawHallIds;
    // An empty event list means "not loaded", so it must not wipe the user's selection.
    if (context.eventDays && context.eventDays.length > 0) {
      const knownDays = new Set(context.eventDays);
      days = rawDays.filter(day => knownDays.has(day));
    }
    if (context.eventHalls && context.eventHalls.length > 0) {
      const knownHallIds = new Set(context.eventHalls.map(hall => hall.id));
      hallIds = rawHallIds.filter(id => knownHallIds.has(id));
    }
    // Never silently broaden a restricted dimension to null ("all") when all of its
    // selected days or halls disappeared from the event.
    if ((rawDays.length > 0 && days.length === 0) || (rawHallIds.length > 0 && hallIds.length === 0)) {
      return { ok: false, error: t('cpinScopeEmptyError') };
    }
    if (days.length === 0 && hallIds.length === 0) return { ok: false, error: t('cpinScopeEmptyError') };
    scopeFields = {
      allowedEventDays: days.length > 0 ? days : null,
      allowedHallIds: hallIds.length > 0 ? hallIds : null,
    };
  } else if (context.supportsIntakeScope === true) {
    // Explicit nulls let an edit clear a previously saved restriction.
    scopeFields = { allowedEventDays: null, allowedHallIds: null };
  }

  const normalizedNotice = rules.noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : rules.notice;
  if (rules.noticeMode === 'custom') {
    const noticeErr = validateNoticeInput(normalizedNotice, locale);
    if (noticeErr) return { ok: false, error: noticeErr };
  }

  const payload: CustomerPortalIntakeLinkPayloadInput = {
    label,
    expiresAt,
    maxClaims: checked.value.maxClaims,
    maxVisits: checked.value.maxVisits,
    verificationMode: checked.value.verificationMode,
    verificationQuestion: checked.value.verificationQuestion,
    passcode: checked.value.passcode,
    answers: checked.value.answers,
    accessMode: rules.accessMode,
    ...childExpiryFields,
    allowRealtimeImportOverride: context.supportsStage8fControls ? rules.realtime : null,
    cutoffLocked: context.supportsStage8fControls ? rules.cutoff : false,
    fieldPolicyOverride:
      rules.policyMode === 'custom'
        ? policyForSubmit(rules.policy, context.supportsPriorityControls)
        : null,
    ...(context.supportsProductQuickPresets
      ? { showProductQuickPresets: rules.policyMode === 'custom' ? rules.showProductQuickPresets : null }
      : {}),
    noticeOverride: rules.noticeMode === 'custom' ? normalizedNotice : null,
    chatPermissionsOverride: context.supportsStage8fControls && rules.chatMode === 'custom',
    chatPermissions:
      context.supportsStage8fControls && rules.chatMode === 'custom'
        ? activeGrants(rules.grants, context.chatRooms)
        : [],
    ...scopeFields,
  };
  return { ok: true, payload };
}
