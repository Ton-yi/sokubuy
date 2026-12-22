import type { EventPriorityMode } from '../../domain/priority.ts';
import { Lock, MessageSquare } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalLinkSummary, type CustomerPortalChatRoomOption, summarizePortalFieldPolicy, summarizePortalChatPermissions, type CustomerPortalAccessMode } from '../../lib/customer-portal.ts';
import { type ExpiryDaysChoice, tryResolveExpiryDays } from '../../lib/customer-portal-settings.ts';
import { FrostedDateTimePicker } from '../FrostedDateTimePicker.tsx';
import { isValidIsoDateTime } from '../../lib/frosted-datetime-model.ts';
import { summarizePortalAiPolicyTags } from '../../lib/portal-ai-policy-editor.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { getChatPermissionLabels, type EditExpiry, getExpiryLabels, type Expiry, getExpiryDaysLabels, getAccessLabels, getAccessDescriptions } from './model.ts';

export function LinkOverrideBadges({
  link,
  chatRooms,
  supportsStage8fControls,
  eventPriorityMode,
}: {
  link: CustomerPortalLinkSummary;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  supportsStage8fControls: boolean;
  eventPriorityMode: EventPriorityMode;
}) {
  const { locale, t } = useTasksMessages();
  const chatPermissionLabels = getChatPermissionLabels(locale);
  const hasFieldOverride = link.fieldPolicyOverride != null;
  const hideQuickPresets = link.effectiveShowProductQuickPresets === false;
  const fieldOverrideSummary = hasFieldOverride
    ? summarizePortalFieldPolicy(link.fieldPolicyOverride!, eventPriorityMode, {
        showProductQuickPresets: link.effectiveShowProductQuickPresets,
      })
    : '';
  const aiOverrideTags = hasFieldOverride
    ? summarizePortalAiPolicyTags(link.fieldPolicyOverride!, { onlyRestrictions: true })
    : [];
  const noticeOverride = link.noticeOverride ?? null;
  const chatPerms = link.chatPermissions ?? [];
  const showCutoff = supportsStage8fControls && Boolean(link.effectiveCutoffLocked);
  const showRealtimeBlocked = supportsStage8fControls && link.effectiveAllowRealtimeImport === false;
  const showChatCount = chatRooms.length > 0 || chatPerms.length > 0;
  const fromIntake = Boolean(link.sourceIntakeId);
  const hasCollision = Boolean(link.customerIdentity?.hasCollision);
  const hasPin = Boolean(link.hasRecoveryPin);
  const pinLocked = Boolean(link.recoveryPinLocked);
  if (!hasFieldOverride && !hideQuickPresets && !noticeOverride && !showCutoff && !showRealtimeBlocked && !showChatCount
    && !fromIntake && !hasCollision && !hasPin && !pinLocked) return null;

  const roomLabelById = new Map(chatRooms.map(room => [room.id, room.label] as const));
  const chatTitle = chatPerms
    .map(grant => t('cprRoomGrantLabel', {
      room: roomLabelById.get(grant.roomId) ?? t('cprRoomFallback'),
      perm: chatPermissionLabels[grant.permission],
    }))
    .join('、');

  return (
    <>
      {fromIntake && (
        <span
          className="portal-page__badge"
          data-tone="info"
          title={link.sourceIntakeLabel
            ? t('cprFromIntakeWithLabel', { label: link.sourceIntakeLabel })
            : t('cprFromIntakeGeneric')}
        >
          {t('cprIntakeShortBadge')}{link.sourceIntakeLabel ? ` · ${link.sourceIntakeLabel}` : ''}
        </span>
      )}
      {hasCollision && (
        <span
          className="portal-page__badge"
          data-tone="warn"
          title={t('cprDuplicateSuffixTitle', { suffix: link.customerIdentity?.nameSuffix ?? '' })}
        >
          {t('cprDuplicateSuffixBadge', { suffix: link.customerIdentity?.nameSuffix ?? '' })}
        </span>
      )}
      {pinLocked ? (
        <span className="portal-page__badge" data-tone="warn" title={t('cprPinLockedTitle')}>
          {t('cprPinLockedBadge')}
        </span>
      ) : hasPin ? (
        <span className="portal-page__badge" data-tone="neutral" title={t('cprPinSetTitle')}>
          {t('cprPinSetBadge')}
        </span>
      ) : null}
      {showCutoff && (
        <span className="portal-page__badge" data-tone="warn" title={link.cutoffLocked ? t('cprCutoffLinkTitle') : t('cprCutoffEventTitle')}>
          <Lock size={10} aria-hidden="true" />
          {t('cprCutoffBadge')}
        </span>
      )}
      {showRealtimeBlocked && (
        <span className="portal-page__badge" data-tone="neutral" title={t('cprNoRealtimeTitle')}>
          {t('cprNoRealtimeBadge')}
        </span>
      )}
      {showChatCount && (
        <span className="portal-page__badge ui-num" data-tone="info" title={chatTitle}>
          <MessageSquare size={10} aria-hidden="true" />
          {(link.chatPermissionsOverride ?? chatPerms.length > 0) ? t('cprCustomShort') : t('cprFollowEventDefault')} · {summarizePortalChatPermissions(chatPerms, chatRooms)}
        </span>
      )}
      {hasFieldOverride && (
        <span className="portal-page__badge" data-tone="override" title={fieldOverrideSummary}>
          {t('cprCustomFieldsBadge')}
        </span>
      )}
      {hideQuickPresets && (
        <span className="portal-page__badge" data-tone="neutral" title={t('cpiHideQuickPresetsTitle')}>
          {t('cpiHideQuickPresetsTag')}
        </span>
      )}
      {aiOverrideTags.map(tag => (
        <span key={tag} className="portal-page__badge" data-tone="neutral" title={fieldOverrideSummary}>
          {tag}
        </span>
      ))}
      {noticeOverride && (
        <span
          className="portal-page__badge"
          data-tone={noticeOverride.enabled ? 'override' : 'neutral'}
          title={noticeOverride.enabled ? noticeOverride.title : t('cprNoticeClosedLinkTitle')}
        >
          {noticeOverride.enabled ? t('cpiCustomNoticeTag') : t('cpiDisabledNoticeTag')}
        </span>
      )}
    </>
  );
}

/* --------------------------------------------------------------------------
   Rule editor grouping: "advanced / override" header with a custom-count chip.
   Shared by LinkRuleEditor and IntakeRuleEditor so both dialogs read the same.
   -------------------------------------------------------------------------- */
export function OverrideGroupHead({ id, customCount }: { id: string; customCount: number }) {
  const { t } = useTasksMessages();
  return (
    <div className="portal-page__rule-group-head">
      <div className="portal-page__rule-group-lead">
        <strong id={id} className="portal-page__rule-group-title">{t('cprAdvancedHeading')}</strong>
        <small className="portal-page__rule-group-hint">{t('cprAdvancedHint')}</small>
      </div>
      <span className="portal-page__rule-group-count ui-num" data-tone={customCount > 0 ? 'custom' : 'inherit'}>
        <i className="portal-page__status-dot" aria-hidden="true" />
        {customCount > 0 ? t('cprCustomizedCountBadge', { count: customCount }) : t('cprAllFollowDefaultBadge')}
      </span>
    </div>
  );
}

/* --------------------------------------------------------------------------
   Shared Form Controls: Expiry, DefaultExpiryDays, Access, FieldPolicy, Notice
   -------------------------------------------------------------------------- */
export function ExpiryControl({
  value,
  onChange,
  custom,
  onCustomChange,
  includeKeep, disabled = false,
  keepLabel,
  keepHint,
  idPrefix,
  defaultAnchorIso,
  eventStartDate,
  eventEndDate,
}: {
  value: EditExpiry;
  onChange: (value: EditExpiry) => void;
  custom: string;
  onCustomChange: (value: string) => void;
  includeKeep?: boolean;
  disabled?: boolean;
  keepLabel?: string;
  keepHint?: string;
  idPrefix: string;
  defaultAnchorIso?: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
}) {
  const { locale, t } = useTasksMessages();
  const expiryLabels = getExpiryLabels(locale);
  // `custom` may hold a full ISO string or a legacy local `YYYY-MM-DDTHH:mm`; hand the picker a real ISO instant.
  const customIso = isValidIsoDateTime(custom) ? new Date(custom).toISOString() : null;
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
        <span id={`${idPrefix}-expiry`}>{t('cprExpiryHeading')}</span>
        <div className="portal-page__segmented-scroll">
          <SegmentedControl<EditExpiry>
            disabled={disabled}
            aria-labelledby={`${idPrefix}-expiry`}
            size="sm"
            scene="crisp"
            value={value}
            onValueChange={onChange}
          >
            {includeKeep && <SegmentedControlItem value="keep">{keepLabel ?? t('cprKeepUnchanged')}</SegmentedControlItem>}
            {(Object.keys(expiryLabels) as Expiry[]).map(key => (
              <SegmentedControlItem key={key} value={key}>
                {expiryLabels[key]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>
      {value === 'custom' && (
        <div className="portal-page__field">
          <span id={`${idPrefix}-expiry-custom-label`}>{t('dtpExpiryTimeLabel')}</span>
          <FrostedDateTimePicker
            id={`${idPrefix}-expiry-custom`}
            value={customIso}
            onChange={nextIso => onCustomChange(nextIso ?? '')}
            defaultAnchorIso={defaultAnchorIso}
            eventStartDate={eventStartDate}
            eventEndDate={eventEndDate}
            placeholder={t('cprChooseDeadlineAria')}
            ariaLabel={t('dtpExpiryTimeLabel')}
            disabled={disabled}
          />
        </div>
      )}
      {value === 'keep' && keepHint && (
        <small className="portal-page__hint">{keepHint}</small>
      )}
      {value === 'none' && (
        <small className="portal-page__hint">{t('cprExpiryEventEndHint')}</small>
      )}
    </div>
  );
}

export function DefaultExpiryDaysControl({
  value,
  onChange,
  customDays,
  onCustomDaysChange,
  idPrefix,
  label,
  disabled = false,
}: {
  value: ExpiryDaysChoice;
  onChange: (value: ExpiryDaysChoice) => void;
  customDays: string;
  onCustomDaysChange: (value: string) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  const { locale, t } = useTasksMessages();
  const expiryDaysLabels = getExpiryDaysLabels(locale);
  const resolvedLabel = label ?? t('cprDefaultExpiryAria');
  const invalidDays = tryResolveExpiryDays(value, customDays) === 'invalid';
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
        <span id={`${idPrefix}-default-expiry`}>{resolvedLabel}</span>
        <div className="portal-page__segmented-scroll">
          <SegmentedControl<ExpiryDaysChoice>
            aria-labelledby={`${idPrefix}-default-expiry`}
            size="sm"
            scene="crisp"
            disabled={disabled}
            value={value}
            onValueChange={onChange}
          >
            {(Object.keys(expiryDaysLabels) as ExpiryDaysChoice[]).map(key => (
              <SegmentedControlItem key={key} value={key}>
                {expiryDaysLabels[key]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>
      {value === 'custom' && (
        <div className="portal-page__days-input-row">
          <input
            id={`${idPrefix}-custom-days`}
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            step={1}
            disabled={disabled}
            value={customDays}
            aria-label={t('cprCustomDefaultDaysAria')}
            aria-invalid={invalidDays || undefined}
            aria-describedby={invalidDays ? `${idPrefix}-days-error` : undefined}
            onChange={event => onCustomDaysChange(event.currentTarget.value)}
          />
          <span className="portal-page__days-suffix">{t('cprDaysRangeUnit')}</span>
        </div>
      )}
      {invalidDays && <small id={`${idPrefix}-days-error`} className="portal-page__error">{t('cprDaysRangeError')}</small>}
      {value === 'none' && (
        <small className="portal-page__hint">{t('cprExpiryEventEndHint')}</small>
      )}
    </div>
  );
}

export function AccessControl({
  value,
  onChange,
  idPrefix,
  label,
  disabled = false,
}: {
  value: CustomerPortalAccessMode;
  onChange: (value: CustomerPortalAccessMode) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  const { locale, t } = useTasksMessages();
  const accessLabels = getAccessLabels(locale);
  const accessDescriptions = getAccessDescriptions(locale);
  const resolvedLabel = label ?? t('cprAccessModeAria');
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-access`}>{resolvedLabel}</span>
      <SegmentedControl<CustomerPortalAccessMode>
        aria-labelledby={`${idPrefix}-access`}
        size="sm"
        scene="crisp"
        fullWidth
        disabled={disabled}
        value={value}
        onValueChange={onChange}
      >
        <SegmentedControlItem value="read_only">{accessLabels.read_only}</SegmentedControlItem>
        <SegmentedControlItem value="editable">{accessLabels.editable}</SegmentedControlItem>
      </SegmentedControl>
      <small className="portal-page__hint">{accessDescriptions[value]}</small>
    </div>
  );
}
