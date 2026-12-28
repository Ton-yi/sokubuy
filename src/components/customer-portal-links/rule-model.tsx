import type { EventPriorityMode } from '../../domain/priority.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator, useTasksMessages } from '../../i18n/tasks.ts';
import { useRef } from 'react';
import { type CustomerPortalChatPermissionGrant, type CustomerPortalEventSettings, type CustomerPortalChatRoomOption, type CustomerPortalProfile, type CustomerPortalChatPermission, type CustomerPortalAccessMode, type CustomerPortalLinkSummary, type CustomerPortalEventHallOption, updateCustomerPortalLink, setCustomerPortalLinkControls, setCustomerPortalChatPermissions } from '../../lib/customer-portal.ts';
import { defaultExpiryDaysToLinkExpiryState, type PreservedLinkPresetExpiry } from '../../lib/customer-portal-settings.ts';
import type { ProfileChange } from '../PortalPolicyPresetBar.tsx';
import { operationId } from '../../lib/id.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { type OverrideChoice, getChatRoomKindLabels, type EditExpiry, cloneFieldPolicy, toNoticeInput, normalizeNoticeInput, resolveExpiry } from './model.ts';
import { policyForSubmit } from './FieldPolicyEditor.tsx';

/* --------------------------------------------------------------------------
   Generate Share Link Dialog (Crisp Modal)
   -------------------------------------------------------------------------- */
export type GroupId = 'access' | 'realtime' | 'fields' | 'notice' | 'chat';
export type Grant = CustomerPortalChatPermissionGrant;
export type RuleContext = {
  eventSettings: CustomerPortalEventSettings;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  supportsStage8fControls: boolean;
  supportsStage8mControls: boolean;
  supportsPriorityControls: boolean;
  supportsProductQuickPresets: boolean;
  supportsPublicIntake: boolean;
  teamProfiles: readonly CustomerPortalProfile[];
  eventStartsAt: string | null;
  eventEndsAt: string | null;
  eventDays: readonly string[];
  eventStartDate: string | null;
  eventEndDate: string | null;
  supportsPortalV050Controls: boolean;
  supportsIntakeUntilEventEnd: boolean;
  eventClosed: boolean;
  eventPriorityMode: EventPriorityMode;
  eventHalls?: readonly CustomerPortalEventHallOption[];
  supportsIntakeScope?: boolean;
};

export function getGroupTitles(locale: SupportedLocale = 'zh-CN'): Record<GroupId, string> {
  const t = getTasksTranslator(locale);
  return {
    access: t('cprSecAccessExpiry'),
    realtime: t('cprSecRealtimeCutoff'),
    fields: t('cprSecFieldPolicy'),
    notice: t('cprSecNotice'),
    chat: t('cprSecChat'),
  };
}

export const groupTitles: Record<GroupId, string> = getGroupTitles('zh-CN');

export function ModeControl({ label, value, onChange, customLabel, disabled }: {
  label: string; value: OverrideChoice; onChange: (value: OverrideChoice) => void;
  customLabel: string; disabled: boolean;
}) {
  const { t } = useTasksMessages();
  return <SegmentedControl<OverrideChoice> aria-label={label} value={value} onValueChange={onChange}
    size="sm" scene="crisp" disabled={disabled}>
    <SegmentedControlItem value="inherit">{t('cprFollowEventDefault')}</SegmentedControlItem>
    <SegmentedControlItem value="custom">{customLabel}</SegmentedControlItem>
  </SegmentedControl>;
}

export function activeGrants(grants: readonly Grant[] | undefined, rooms: RuleContext['chatRooms']) {
  const ids = new Set(rooms.map(room => room.id));
  return (grants ?? []).filter(grant => ids.has(grant.roomId));
}

export function ChatRoomEditor({ chatRooms, grants, onChange, disabled }: {
  chatRooms: RuleContext['chatRooms']; grants: readonly Grant[]; onChange: (grants: Grant[]) => void; disabled: boolean;
}) {
  const { locale, t } = useTasksMessages();
  const chatRoomKindLabels = getChatRoomKindLabels(locale);
  if (!chatRooms.length) return <p className="portal-page__hint">{t('cprNoChatRooms')}</p>;
  return <div className="portal-page__chat-groups">{(['main', 'day', 'venue', 'custom'] as const).map(kind => {
    const rooms = chatRooms.filter(room => room.kind === kind);
    if (!rooms.length) return null;
    return <section key={kind} className="portal-page__chat-group">
      <h3 className="portal-page__chat-group-title">{chatRoomKindLabels[kind]}</h3>
      <div className="portal-page__policy-rows">{rooms.map(room => {
        const value = grants.find(grant => grant.roomId === room.id)?.permission ?? 'none';
        const subtitle = room.kind === 'custom'
          ? [room.hallName && room.hallName !== room.label ? room.hallName : null, room.eventDay ?? t('cprAllEventShared')].filter(Boolean).join(' · ')
          : room.eventDay;
        return <div key={room.id} className="portal-page__policy-row" data-perm={value}>
          <div className="portal-page__policy-row-text"><strong>{room.label}</strong><small>{subtitle}</small></div>
          <SegmentedControl<CustomerPortalChatPermission> aria-label={room.label + t('cprGrantSuffix')} size="sm" scene="crisp"
            className="portal-page__chat-perm-seg" disabled={disabled} value={value} onValueChange={permission => {
              const next = grants.filter(grant => grant.roomId !== room.id);
              if (permission !== 'none') next.push({ roomId: room.id, permission });
              onChange(next);
            }}>
            <SegmentedControlItem value="none" data-perm="none">{t('cprPermNone')}</SegmentedControlItem>
            <SegmentedControlItem value="read" data-perm="read">{t('cprPermRead')}</SegmentedControlItem>
            <SegmentedControlItem value="write" data-perm="write">{t('cprPermWrite')}</SegmentedControlItem>
          </SegmentedControl>
        </div>;
      })}</div>
    </section>;
  })}</div>;
}

export function accessSummary(mode: CustomerPortalAccessMode, locale: SupportedLocale = 'zh-CN') {
  const t = getTasksTranslator(locale);
  return mode === 'editable' ? t('cprSummaryEditable') : t('cprSummaryReadonly');
}
export function daysSummary(days: number | null, locale: SupportedLocale = 'zh-CN') {
  const t = getTasksTranslator(locale);
  return days === null ? t('cprSummaryNeverExpire') : t('cprSummaryDays', { days });
}
export function realtimeSummary(allow: boolean, locked: boolean, locale: SupportedLocale = 'zh-CN') {
  const t = getTasksTranslator(locale);
  return (allow ? t('cpinAllowRealtimeOpt') : t('cpinPauseRealtimeOpt'))
    + (locked ? t('cprSummaryCutoffOn') : t('cprSummaryCutoffOff'));
}

export function initialRules({ eventSettings: defaults, chatRooms }: RuleContext, link?: CustomerPortalLinkSummary) {
  const mapped = defaultExpiryDaysToLinkExpiryState(defaults.defaultExpiryDays);
  const chatCustom = link?.chatPermissionsOverride ?? Boolean(link?.chatPermissions.length);
  return {
    accessMode: link?.accessMode ?? defaults.defaultAccessMode,
    expiry: (link ? 'keep' : mapped.expiry) as EditExpiry,
    customExpiry: mapped.custom,
    preservedPresetExpiry: (link ? null : mapped.preservedPresetExpiry) as PreservedLinkPresetExpiry | null,
    realtime: link?.allowRealtimeImportOverride ?? null,
    cutoff: link?.cutoffLocked ?? false,
    policyMode: (link?.fieldPolicyOverride ? 'custom' : 'inherit') as OverrideChoice,
    policy: cloneFieldPolicy(link?.fieldPolicyOverride ?? defaults.fieldPolicy),
    showProductQuickPresets: link?.fieldPolicyOverride
      ? link.showProductQuickPresets
      : defaults.showProductQuickPresets,
    noticeMode: (link?.noticeOverride ? 'custom' : 'inherit') as OverrideChoice,
    notice: toNoticeInput(link?.noticeOverride ?? defaults.notice),
    chatMode: (chatCustom ? 'custom' : 'inherit') as OverrideChoice,
    grants: activeGrants(chatCustom ? link?.chatPermissions : defaults.defaultChatPermissions, chatRooms),
  };
}
export type Rules = ReturnType<typeof initialRules>;

export function rulePayload(rules: Rules, context: RuleContext) {
  const policyMode = rules.policyMode;
  const noticeMode = rules.noticeMode;
  const chatPermissionsMode = rules.chatMode;
  const realtime = rules.realtime;
  const realtimeMode: OverrideChoice = realtime === null ? 'inherit' : 'custom';
  return {
    accessMode: rules.accessMode,
    policyMode,
    fieldPolicyOverride: policyMode === 'custom' ? policyForSubmit(rules.policy, context.supportsPriorityControls) : null,
    showProductQuickPresets: context.supportsProductQuickPresets
      ? (policyMode === 'custom' ? rules.showProductQuickPresets : null)
      : undefined,
    noticeMode, noticeOverride: noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : null,
    realtimeMode, allowRealtimeImportOverride: realtime, cutoffLocked: rules.cutoff,
    chatPermissionsMode,
    chatPermissions: chatPermissionsMode === 'custom' ? activeGrants(rules.grants, context.chatRooms) : undefined,
  };
}

export function atomicControls(payload: ReturnType<typeof rulePayload>, context: RuleContext, keepChat = false) {
  if (!context.supportsStage8mControls) return {};
  const { realtimeMode, allowRealtimeImportOverride, cutoffLocked, chatPermissionsMode, chatPermissions } = payload;
  return { ...(context.supportsStage8fControls && { realtimeMode, allowRealtimeImportOverride, cutoffLocked }),
    chatPermissionsMode: keepChat ? 'keep' as const : chatPermissionsMode, ...(!keepChat && chatPermissions && { chatPermissions }) };
}

export type LinkAttempt = {
  key: string; id: string; expiresAt: string | null; controlsId: string; rotationPolicyId: string;
};
export function useLinkAttempt() {
  const attempt = useRef<LinkAttempt>(undefined);
  return (key: string, resolve: () => string | null) => {
    if (attempt.current?.key !== key) attempt.current = {
      key, id: operationId(), expiresAt: resolve(), controlsId: operationId(), rotationPolicyId: operationId(),
    };
    return attempt.current;
  };
}

export function ruleExpiry(rules: Rules, _context: RuleContext, link?: CustomerPortalLinkSummary, locale: SupportedLocale = 'zh-CN') {
  return rules.expiry === 'keep' ? link?.expiresAt ?? null : resolveExpiry(rules.expiry, rules.customExpiry, locale);
}

export async function saveLegacyControls(scope: TaskManagementScope, link: CustomerPortalLinkSummary,
  payload: ReturnType<typeof rulePayload>, context: RuleContext, attempt: LinkAttempt,
  signal: AbortSignal, rotated = false) {
  if (context.supportsStage8mControls) return link;
  // Earlier create RPCs copy the old overrides on rotation when a new override is null.
  if (rotated && ((!payload.fieldPolicyOverride && link.fieldPolicyOverride) || (!payload.noticeOverride && link.noticeOverride))) {
    link = await updateCustomerPortalLink(scope, {
      linkId: link.linkId, expectedRevision: link.revision, accessMode: payload.accessMode, expiresAt: attempt.expiresAt,
      policyMode: payload.policyMode, fieldPolicyOverride: payload.fieldPolicyOverride,
      noticeMode: payload.noticeMode, noticeOverride: payload.noticeOverride,
    }, attempt.rotationPolicyId, signal);
  }
  if (!context.supportsStage8fControls) return link;
  const { realtimeMode, allowRealtimeImportOverride, cutoffLocked } = payload;
  if (allowRealtimeImportOverride !== link.allowRealtimeImportOverride || cutoffLocked !== link.cutoffLocked) {
    link = await setCustomerPortalLinkControls(scope, { linkId: link.linkId, expectedRevision: link.revision,
      realtimeMode, allowRealtimeImportOverride, cutoffLocked }, attempt.controlsId, signal);
  }
  const grants = payload.chatPermissions ?? [];
  const permissions = context.chatRooms.map(room => ({
    roomId: room.id, permission: grants.find(grant => grant.roomId === room.id)?.permission ?? 'none' as const,
  })).filter(next => next.permission !== (link.chatPermissions.find(g => g.roomId === next.roomId)?.permission ?? 'none'));
  // The legacy endpoint takes at most 50 changed rooms and returns the revision for the next batch.
  for (let offset = 0; offset < permissions.length; offset += 50) {
    link = await setCustomerPortalChatPermissions(scope, {
      linkId: link.linkId, expectedRevision: link.revision, permissions: permissions.slice(offset, offset + 50),
    }, operationId(), signal);
  }
  return link;
}

export type LinkEditorProps = RuleContext & {
  scope: TaskManagementScope; profiles: readonly CustomerPortalProfile[]; onProfileChange: ProfileChange; onRefresh: () => void;
};
