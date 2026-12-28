import { useEffect, useId, useRef, useState } from 'react';
import type { SupportedLocale } from '../i18n/index.ts';
import { getTasksTranslator, useTasksMessages } from '../i18n/tasks.ts';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Link2,
  Lock,
  MapPin,
  Pencil,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  type CustomerPortalChatRoomOption,
  type CustomerPortalEventHallOption,
  type CustomerPortalTypedIntakeLinkSummary,
  summarizePortalChatPermissions,
  summarizePortalFieldPolicy,
} from '../lib/customer-portal.ts';
import { summarizePortalAiPolicyTags } from '../lib/portal-ai-policy-editor.ts';
import {
  buildCustomerPortalIntakeUrl,
  getIntakeQuotaProgress,
  revokeCustomerPortalIntakeLink,
  revokeIntakeSpawnedPortalLinks,
  summarizeIntakeVerification,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeDefaults,
  type CustomerPortalIntakeVerificationMode,
} from '../lib/customer-portal-intake.ts';
import { formatFrostedDateTimeLabel } from '../lib/frosted-datetime-model.ts';
import { operationId } from '../lib/id.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SegmentedControl,
  SegmentedControlItem,
} from '../ui/index.ts';
import {
  formatIntakeScopeDayChip,
  hasActiveIntakeScope,
  normalizeScopeValues,
  resolveScopeHallsDisplay,
} from './customer-portal-links/intake-scope.ts';

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const dateTimeFormatJa = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const dateTimeFormatEn = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatTimestamp(iso: string | null | undefined, locale: SupportedLocale = 'zh-CN'): string {
  if (!iso) return getTasksTranslator(locale)('cpiUnset');
  const parsed = Date.parse(iso);
  const formatter = locale === 'ja' ? dateTimeFormatJa : locale === 'en' ? dateTimeFormatEn : dateTimeFormat;
  return Number.isNaN(parsed) ? iso : `${formatter.format(new Date(parsed))} JST`;
}

export type IntakeChildExpiryModeOption = CustomerPortalIntakeChildExpiryMode;

export function summarizeIntakeChildExpiry(
  mode: IntakeChildExpiryModeOption,
  days: number | null,
  _eventEndsAt?: string | null,
  offsetDays?: number,
  exactAt?: string | null,
  motherExpiresAt?: string | null,
  locale: SupportedLocale = 'zh-CN',
): string {
  const t = getTasksTranslator(locale);
  if (mode === 'follow_mother' || (mode === 'inherit' && (offsetDays ?? 0) !== 0)) {
    const offset = offsetDays ?? 0;
    if (motherExpiresAt === null && offset !== 0) return t('cpiChildForeverByMother');
    if (offset < 0) return t('cpiChildBeforeMother', { days: Math.abs(offset) });
    if (offset > 0) return t('cpiChildAfterMother', { days: offset });
    return t('cpiChildFollowMother');
  }
  if (mode === 'custom') {
    if (exactAt) return t('cpiChildExactUntil', { time: formatFrostedDateTimeLabel(exactAt, t('cpiUnset')) });
    if (days && days > 0) return t('cpiChildDaysAfterClaim', { days });
    return t('cpiChildForever');
  }
  if (mode === 'until_event_end') return t('cpiChildUntilEventEnd');
  if (mode === 'days') return t('cpiChildDaysFallback', { days: days ?? 30 });
  if (mode === 'never') return t('cpiChildForever');
  return t('cpiChildFollowMother');
}

export function describeUntilEventEndHint(
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
  locale: SupportedLocale = 'zh-CN',
): { tone: 'info' | 'warn'; text: string } {
  const t = getTasksTranslator(locale);
  if (!eventEndsAt || Number.isNaN(Date.parse(eventEndsAt))) {
    return {
      tone: 'info',
      text: t('cpiEventEndUnsetHint'),
    };
  }
  const timestamp = Date.parse(eventEndsAt);
  if (timestamp <= nowMs) {
    return {
      tone: 'warn',
      text: t('cpiEventEndPassedHint', { time: formatTimestamp(eventEndsAt, locale) }),
    };
  }
  return { tone: 'info', text: t('cpiEventEndSyncHint', { time: formatTimestamp(eventEndsAt, locale) }) };
}

/* --------------------------------------------------------------------------
   Reusable Intake Defaults Editor (used in Event Settings, Profiles & intake dialogs)
   -------------------------------------------------------------------------- */

export type IntakeDefaultsEditorProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  compact?: boolean;
};

export type IntakeQuotaFieldProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  idPrefix?: string;
};

export function IntakeQuotaField({
  value,
  onChange,
  disabled = false,
  idPrefix,
}: IntakeQuotaFieldProps) {
  const { t } = useTasksMessages();
  const autoId = useId();
  const prefix = idPrefix ?? autoId;
  const [showAdvancedVisits, setShowAdvancedVisits] = useState(value.maxVisits > 0);

  function update(patch: Partial<CustomerPortalIntakeDefaults>) {
    onChange({ ...value, ...patch });
  }

  return (
    <div className="portal-intake-field">
      <div className="portal-intake-label-row">
        <label className="portal-intake-label" htmlFor={`${prefix}-max-claims`}>
          <Users size={14} aria-hidden="true" />
          <span>{t('cpiMaxClaimsLabel')}</span>
        </label>
        <button
          type="button"
          className="portal-intake-chevron-btn"
          aria-expanded={showAdvancedVisits}
          aria-controls={`${prefix}-max-visits`}
          aria-label={showAdvancedVisits ? t('cpiCollapseVisitLimit') : t('cpiExpandVisitLimit')}
          title={showAdvancedVisits ? t('cpiCollapseVisitLimit') : t('cpiExpandVisitLimit')}
          disabled={disabled}
          onClick={() => setShowAdvancedVisits(v => !v)}
        >
          {!showAdvancedVisits && value.maxVisits > 0 && (
            <span className="portal-intake-chevron-tag">{t('cpiVisitLimitChip', { count: value.maxVisits })}</span>
          )}
          {showAdvancedVisits
            ? <ChevronUp size={14} aria-hidden="true" />
            : <ChevronDown size={14} aria-hidden="true" />}
        </button>
      </div>
      <div className="portal-intake-number-row">
        <input
          id={`${prefix}-max-claims`}
          type="number"
          inputMode="numeric"
          min={0}
          max={10000}
          step={1}
          disabled={disabled}
          placeholder={t('cpiBlankOrZeroUnlimited')}
          className="portal-intake-input portal-intake-input--num"
          value={value.maxClaims > 0 ? value.maxClaims : ''}
          onChange={e => {
            const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(10000, Math.floor(Number(e.target.value) || 0)));
            update({ maxClaims: raw });
          }}
        />
        <button
          type="button"
          className="portal-intake-step-btn"
          disabled={disabled}
          title={t('cpiAdd10Title')}
          aria-label={t('cpiAdd10Title')}
          onClick={() => update({ maxClaims: Math.min(10000, Math.max(0, value.maxClaims) + 10) })}
        >
          {t('cpiAdd10Btn')}
        </button>
      </div>
      {showAdvancedVisits && (
        <div className="portal-intake-visits-sub">
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-max-visits`}>
            {t('cpiVisitLimitLabel')}
          </label>
          <input
            id={`${prefix}-max-visits`}
            type="number"
            inputMode="numeric"
            min={0}
            max={1000000}
            step={1}
            disabled={disabled}
            placeholder={t('cpiVisitLimitHint')}
            title={t('cpiVisitLimitHint')}
            className="portal-intake-input portal-intake-input--visits"
            value={value.maxVisits > 0 ? value.maxVisits : ''}
            onChange={e => {
              const raw = e.target.value === '' ? 0 : Math.max(0, Math.min(1000000, Math.floor(Number(e.target.value) || 0)));
              update({ maxVisits: raw });
            }}
          />
        </div>
      )}
    </div>
  );
}

export type IntakeVerificationFieldProps = {
  value: CustomerPortalIntakeDefaults;
  onChange: (next: CustomerPortalIntakeDefaults) => void;
  disabled?: boolean;
  idPrefix?: string;
};

export function IntakeVerificationField({
  value,
  onChange,
  disabled = false,
  idPrefix,
}: IntakeVerificationFieldProps) {
  const { t } = useTasksMessages();
  const autoId = useId();
  const prefix = idPrefix ?? autoId;
  const [showPasscode, setShowPasscode] = useState(false);

  const answers = value.answers.length > 0 ? value.answers : [''];

  function update(patch: Partial<CustomerPortalIntakeDefaults>) {
    onChange({ ...value, ...patch });
  }

  function setVerificationMode(mode: CustomerPortalIntakeVerificationMode) {
    if (mode === 'qa') {
      update({
        verificationMode: 'qa',
        passcode: '',
        answers: value.answers.length > 0 ? value.answers : [''],
      });
    } else if (mode === 'passcode') {
      update({
        verificationMode: 'passcode',
        verificationQuestion: '',
        answers: [],
      });
    } else {
      update({
        verificationMode: 'none',
        verificationQuestion: '',
        passcode: '',
        answers: [],
      });
    }
  }

  function updateAnswer(index: number, text: string) {
    const next = [...answers];
    next[index] = text;
    update({ answers: next });
  }

  function addAnswer() {
    if (answers.length >= 20) return;
    update({ answers: [...answers, ''] });
  }

  function removeAnswer(index: number) {
    if (answers.length <= 1) {
      update({ answers: [''] });
      return;
    }
    update({ answers: answers.filter((_, idx) => idx !== index) });
  }

  return (
    <div className="portal-intake-field">
      <span className="portal-intake-label">
        <KeyRound size={14} aria-hidden="true" />
        <span>{t('cpiVerificationHeading')}</span>
      </span>

      <SegmentedControl
        value={value.verificationMode}
        onValueChange={next => {
          if (next === 'none' || next === 'passcode' || next === 'qa') {
            setVerificationMode(next);
          }
        }}
        disabled={disabled}
        size="sm"
        scene="crisp"
        fullWidth
        className="portal-intake-verify-seg"
      >
        <SegmentedControlItem value="none">{t('cpiVerifyNone')}</SegmentedControlItem>
        <SegmentedControlItem value="passcode">{t('cpiVerifyPasscode')}</SegmentedControlItem>
        <SegmentedControlItem value="qa">{t('cpiVerifyQuestion')}</SegmentedControlItem>
      </SegmentedControl>

      {value.verificationMode === 'passcode' && (
        <div className="portal-intake-subbox">
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-passcode`}>
            {t('cpiPasscodeLabel')}
          </label>
          <div className="portal-intake-secret-row">
            <input
              id={`${prefix}-passcode`}
              type={showPasscode ? 'text' : 'password'}
              maxLength={80}
              disabled={disabled}
              placeholder={t('cpiPasscodePlaceholder')}
              className="portal-intake-input"
              value={value.passcode}
              onChange={e => update({ passcode: e.target.value })}
            />
            <button
              type="button"
              className="portal-intake-icon-btn"
              aria-label={showPasscode ? t('cpiHidePasscode') : t('cpiShowPasscode')}
              onClick={() => setShowPasscode(v => !v)}
            >
              {showPasscode ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
      )}

      {value.verificationMode === 'qa' && (
        <div className="portal-intake-subbox">
          <label className="portal-intake-sublabel" htmlFor={`${prefix}-qa-question`}>
            <HelpCircle size={13} aria-hidden="true" /> {t('cpiQuestionLabel')}
          </label>
          <input
            id={`${prefix}-qa-question`}
            type="text"
            maxLength={300}
            disabled={disabled}
            placeholder={t('cpiQuestionPlaceholder')}
            className="portal-intake-input"
            value={value.verificationQuestion}
            onChange={e => update({ verificationQuestion: e.target.value })}
          />
          <div className="portal-intake-answers">
            <div className="portal-intake-label-row">
              <span className="portal-intake-sublabel">{t('cpiAnswersLabel')}</span>
              <button
                type="button"
                disabled={disabled || answers.length >= 20}
                className="portal-intake-link-toggle"
                onClick={addAnswer}
              >
                <Plus size={13} aria-hidden="true" />
                <span>{t('cpiAddAnswerBtn', { count: answers.length, max: 20 })}</span>
              </button>
            </div>
            <div className="portal-intake-answer-list">
              {answers.map((ans, index) => (
                <div key={index} className="portal-intake-answer-row">
                  <span className="portal-intake-answer-idx">{index + 1}</span>
                  <input
                    type="text"
                    maxLength={120}
                    disabled={disabled}
                    placeholder={t('cpiAnswerPlaceholder', { index: index + 1 })}
                    className="portal-intake-input"
                    value={ans}
                    onChange={e => updateAnswer(index, e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={disabled || answers.length <= 1}
                    className="portal-intake-icon-btn"
                    aria-label={t('cpiRemoveAnswerAria', { index: index + 1 })}
                    onClick={() => removeAnswer(index)}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function IntakeDefaultsEditor({
  value,
  onChange,
  disabled = false,
  compact = false,
}: IntakeDefaultsEditorProps) {
  return (
    <div className={compact ? 'portal-intake-fields portal-intake-fields--compact' : 'portal-intake-fields'}>
      <IntakeQuotaField value={value} onChange={onChange} disabled={disabled} />
      <IntakeVerificationField value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/* --------------------------------------------------------------------------
   Public Intake Mother Links Section (Slimmed: dialogs are now owned by parent)
   -------------------------------------------------------------------------- */

export type CustomerPortalIntakeManagerProps = {
  scope: TaskManagementScope;
  eventPriorityMode: EventPriorityMode;
  eventStatus: string;
  eventEndsAt?: string | null;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  intakeLinks: readonly CustomerPortalTypedIntakeLinkSummary[];
  onCreateIntake: () => void;
  onEditIntake: (link: CustomerPortalTypedIntakeLinkSummary) => void;
  onChanged: (banner?: { tone: 'ok' | 'warn'; text: string }) => void;
  eventDays?: readonly string[];
  eventHalls?: readonly CustomerPortalEventHallOption[];
};

/** Display text for a restricted link; an empty string means that dimension is open. `null` means no restriction. */
export function describeIntakeScope(
  link: { allowedEventDays?: readonly string[] | null; allowedHallIds?: readonly string[] | null },
  eventDays: readonly string[] = [],
  eventHalls: readonly CustomerPortalEventHallOption[] = [],
  locale: SupportedLocale = 'zh-CN',
): { days: string; halls: string } | null {
  if (!hasActiveIntakeScope(link)) return null;
  const separator = locale === 'en' ? ', ' : '、';
  const { matched, unmatchedCount } = resolveScopeHallsDisplay(link.allowedHallIds, eventHalls);
  const hallLabels = matched.map(hall => {
    // Same hall name at two venues: the venue is the only way to tell them apart.
    const ambiguous = eventHalls.some(other => other.id !== hall.id && other.name === hall.name);
    return ambiguous && hall.venueName ? `${hall.venueName} · ${hall.name}` : hall.name;
  });
  if (unmatchedCount > 0) {
    hallLabels.push(getTasksTranslator(locale)('cpinScopeCardHallFallback', { count: unmatchedCount }));
  }
  return {
    days: normalizeScopeValues(link.allowedEventDays)
      .map(day => formatIntakeScopeDayChip(day, eventDays, locale))
      .join(separator),
    halls: hallLabels.join(separator),
  };
}

export function isIntakeStoppedByEventEnd(
  link: Pick<CustomerPortalTypedIntakeLinkSummary, 'status' | 'childExpiryMode'>,
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (link.status !== 'active' || link.childExpiryMode !== 'until_event_end' || !eventEndsAt) return false;
  const t = Date.parse(eventEndsAt);
  return !Number.isNaN(t) && t <= nowMs;
}

export function resolveIntakeCardStatus(
  link: Pick<CustomerPortalTypedIntakeLinkSummary, 'status' | 'childExpiryMode'>,
  eventEndsAt: string | null | undefined,
  nowMs: number = Date.now(),
  locale: SupportedLocale = 'zh-CN',
): { label: string; tone: string; eventEnded: boolean } {
  const t = getTasksTranslator(locale);
  if (isIntakeStoppedByEventEnd(link, eventEndsAt, nowMs)) {
    return { label: t('cpiStatusEventEnded'), tone: 'muted', eventEnded: true };
  }
  switch (link.status) {
    case 'active': return { label: t('cpiStatusOpen'), tone: 'ok', eventEnded: false };
    case 'full': return { label: t('cpiStatusClaimCapped'), tone: 'warn', eventEnded: false };
    case 'visit_limit_reached': return { label: t('cpiStatusVisitCapped'), tone: 'warn', eventEnded: false };
    case 'expired': return { label: t('cplExpiredBadge'), tone: 'muted', eventEnded: false };
    case 'revoked': return { label: t('cpiStatusDisabled'), tone: 'danger', eventEnded: false };
  }
}

export function CustomerPortalIntakeManager({
  scope,
  eventPriorityMode,
  eventStatus,
  eventEndsAt,
  chatRooms,
  intakeLinks,
  onCreateIntake,
  onEditIntake,
  onChanged,
  eventDays,
  eventHalls,
}: CustomerPortalIntakeManagerProps) {
  const { locale, t } = useTasksMessages();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkRevokeTarget, setBulkRevokeTarget] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [bulkConfirmChecked, setBulkConfirmChecked] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [showRevoked, setShowRevoked] = useState(false);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => { requestRef.current?.abort(); }, []);

  const eventClosed = eventStatus === 'closed' || eventStatus === 'archived';
  const activeLinks = intakeLinks.filter(l => l.status !== 'revoked');
  const revokedLinks = intakeLinks.filter(l => l.status === 'revoked');
  const visibleLinks = showRevoked ? intakeLinks : activeLinks;
  const reachedLimitLinks = activeLinks.filter(l => l.status === 'full' || l.status === 'visit_limit_reached');

  async function copyUrl(link: CustomerPortalTypedIntakeLinkSummary) {
    if (!link.token) return;
    try {
      const url = buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token);
      await navigator.clipboard.writeText(url);
      setCopiedId(link.intakeId);
      window.setTimeout(() => setCopiedId(prev => (prev === link.intakeId ? null : prev)), 2200);
    } catch {
      // Fallback: ignore clipboard error silently
    }
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget || actionBusy) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setActionBusy(true);
    setActionError('');
    try {
      await revokeCustomerPortalIntakeLink(
        scope,
        { intakeId: revokeTarget.intakeId, expectedRevision: revokeTarget.revision },
        operationId(),
        controller.signal,
      );
      setRevokeTarget(null);
      onChanged({ tone: 'ok', text: t('cpiDisableSuccess') });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setActionError(cause instanceof Error ? cause.message : t('cpiDisableError'));
      }
    } finally {
      if (!controller.signal.aborted) setActionBusy(false);
    }
  }

  async function handleConfirmBulkRevoke() {
    if (!bulkRevokeTarget || actionBusy || !bulkConfirmChecked) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setActionBusy(true);
    setActionError('');
    try {
      const res = await revokeIntakeSpawnedPortalLinks(scope, bulkRevokeTarget.intakeId, operationId(), controller.signal);
      setBulkRevokeTarget(null);
      setBulkConfirmChecked(false);
      onChanged({
        tone: 'warn',
        text: t('cpiBulkRevokeSuccess', {
          count: res.revokedCount,
          recordedNote: res.affectedRecordedCount > 0
            ? t('cpiBulkRevokeRecordedNote', { count: res.affectedRecordedCount })
            : '',
        }),
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setActionError(cause instanceof Error ? cause.message : t('cpiBulkRevokeError'));
      }
    } finally {
      if (!controller.signal.aborted) setActionBusy(false);
    }
  }

  return (
    <section className="portal-intake-section" aria-label={t('cpiManagerAria')}>
      <div className="portal-intake-section__head">
        <div>
          <h3 className="portal-intake-section__title">{t('cpiManagerTitle')}</h3>
          <p className="portal-intake-section__desc">
            {t('cpiManagerDesc')}
          </p>
        </div>
        <div className="portal-intake-section__actions">
          {revokedLinks.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setShowRevoked(v => !v)}>
              {showRevoked ? t('cpiHideDisabled') : t('cpiShowDisabled', { count: revokedLinks.length })}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={eventClosed}
            onClick={onCreateIntake}
          >
            <Plus size={15} aria-hidden="true" />
            <span>{t('cpiNewMotherLinkBtn')}</span>
          </Button>
        </div>
      </div>

      {reachedLimitLinks.length > 0 && (
        <div className="portal-intake-limit-banner" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            {t('cpiCappedBanner', { count: reachedLimitLinks.length })}
          </span>
        </div>
      )}

      {visibleLinks.length === 0 ? (
        <div className="portal-intake-empty">
          <Link2 size={22} aria-hidden="true" />
          <p>{t('cpiEmptyHint')}</p>
        </div>
      ) : (
        <div className="portal-intake-card-grid">
          {visibleLinks.map(link => {
            const meta = resolveIntakeCardStatus(link, eventEndsAt, undefined, locale);
            const progress = getIntakeQuotaProgress(link.claimCount, link.maxClaims);
            const url = link.token ? buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token) : null;
            const fieldPolicySummary = summarizePortalFieldPolicy(link.effectiveFieldPolicy, eventPriorityMode, {
              showProductQuickPresets: link.effectiveShowProductQuickPresets,
            });
            const aiPolicyTags = summarizePortalAiPolicyTags(link.effectiveFieldPolicy, {
              accessMode: link.accessMode,
            });
            const scopeText = describeIntakeScope(link, eventDays, eventHalls, locale);
            return (
              <article key={link.intakeId} className={`portal-intake-card portal-intake-card--${meta.tone}`}>
                <header className="portal-intake-card__head">
                  <div className="portal-intake-card__title-group">
                    <span className={`portal-intake-badge portal-intake-badge--${meta.tone}`}>{meta.label}</span>
                    <h4 className="portal-intake-card__title">{link.label || t('cplIntakeDefaultLabel', { hint: link.tokenHint })}</h4>
                  </div>
                  <div className="portal-intake-card__tools">
                    {url && (
                      <>
                        <Button variant="secondary" size="sm" onClick={() => copyUrl(link)}>
                          {copiedId === link.intakeId ? <Check size={14} /> : <Copy size={14} />}
                          <span>{copiedId === link.intakeId ? t('commonCopied') : t('cplCopyMotherLink')}</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                          aria-label={t('cpiPreviewIntakeTitle')}
                        >
                          <ExternalLink size={14} />
                        </Button>
                      </>
                    )}
                    {link.status !== 'revoked' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onEditIntake(link)}
                      >
                        <Pencil size={14} />
                        <span>{t('commonEdit')}</span>
                      </Button>
                    )}
                  </div>
                </header>

                {/* Visual Quota Progress Bar */}
                <div className="portal-intake-progress-block">
                  <div className="portal-intake-progress-meta">
                    <span className="portal-intake-progress-label">
                      <Users size={13} aria-hidden="true" />
                      {progress.unlimited
                        ? t('cpiClaimedUnlimited', { count: link.claimCount })
                        : t('cpiClaimedWithCap', { count: link.claimCount, max: link.maxClaims, pct: progress.percent })}
                    </span>
                    <span className="portal-intake-progress-sub">
                      {t('cpiActiveChildrenAndVisits', { children: link.activeSpawnedCount, visits: link.visitCount })}{link.maxVisits > 0 ? ` / ${link.maxVisits}` : ''}
                    </span>
                  </div>
                  {!progress.unlimited && (
                    <div
                      className="portal-intake-progress-track"
                      role="progressbar"
                      aria-valuenow={link.claimCount}
                      aria-valuemin={0}
                      aria-valuemax={link.maxClaims}
                    >
                      <div
                        className={`portal-intake-progress-fill portal-intake-progress-fill--${progress.tone}`}
                        style={{ width: `${progress.percent}%` }}
                      />
                    </div>
                  )}
                  {progress.tone === 'full' && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> {t('cpiWarnClaimCapped')}
                    </p>
                  )}
                  {link.status === 'visit_limit_reached' && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> {t('cpiWarnVisitCapped', { count: `${link.visitCount}/${link.maxVisits}` })}
                    </p>
                  )}
                  {meta.eventEnded && (
                    <p className="portal-intake-progress-alert">
                      <AlertTriangle size={13} aria-hidden="true" /> {t('cpiWarnEventEnded', { time: formatTimestamp(eventEndsAt, locale) })}
                    </p>
                  )}
                </div>

                {/* Rule & Verification Summary Pills */}
                <div className="portal-intake-meta-row">
                  {scopeText?.days && (
                    <span className="portal-intake-chip portal-intake-chip--scope">
                      <Calendar size={12} aria-hidden="true" />
                      {t('cpinScopeCardDaysPrefix')}{scopeText.days}
                    </span>
                  )}
                  {scopeText?.halls && (
                    <span className="portal-intake-chip portal-intake-chip--scope">
                      <MapPin size={12} aria-hidden="true" />
                      {t('cpinScopeCardHallsPrefix')}{scopeText.halls}
                    </span>
                  )}
                  <span className="portal-intake-chip">
                    <KeyRound size={12} aria-hidden="true" />
                    {summarizeIntakeVerification({ verificationMode: link.verificationMode, answers: link.answers })}
                  </span>
                  <span className="portal-intake-chip">
                    {link.accessMode === 'editable' ? t('cpiChildEditableTag') : t('cpiChildReadonlyTag')}
                  </span>
                  <span className="portal-intake-chip">
                    {link.expiresAt ? t('cpiMotherExpiresUntil', { time: formatTimestamp(link.expiresAt, locale) }) : t('cpiMotherForever')}
                  </span>
                  <span className="portal-intake-chip">
                    {summarizeIntakeChildExpiry(
                      link.childExpiryMode,
                      link.childExpiryDays,
                      eventEndsAt,
                      link.childExpiryOffsetDays,
                      link.childExpiryExactAt,
                      link.expiresAt,
                      locale,
                    )}
                  </span>
                  {link.showTeamName === true && (
                    <span className="portal-intake-chip">{t('cpiShowTeamNameTag')}</span>
                  )}
                  {link.showEventName === false && (
                    <span className="portal-intake-chip">{t('cpiHideEventNameTag')}</span>
                  )}
                  <span className="portal-intake-chip" title={fieldPolicySummary}>
                    {link.fieldPolicyOverride ? t('cpiCustomFieldPolicyTag') : t('cpiInheritDefaultPolicyTag')}
                  </span>
                  {!link.effectiveShowProductQuickPresets && (
                    <span className="portal-intake-chip" title={t('cpiHideQuickPresetsTitle')}>
                      {t('cpiHideQuickPresetsTag')}
                    </span>
                  )}
                  {aiPolicyTags.map(tag => (
                    <span key={tag} className="portal-intake-chip" title={fieldPolicySummary}>
                      {tag.includes('AI') && <Sparkles size={12} aria-hidden="true" />}
                      {tag}
                    </span>
                  ))}
                  {link.noticeOverride && (
                    <span className="portal-intake-chip">
                      {link.noticeOverride.enabled ? t('cpiCustomNoticeTag') : t('cpiDisabledNoticeTag')}
                    </span>
                  )}
                  {link.cutoffLocked && (
                    <span className="portal-intake-chip">{t('cpiChildDefaultCutoffTag')}</span>
                  )}
                  {link.effectiveChatPermissions.length > 0 && (
                    <span className="portal-intake-chip">
                      {t('cpiChatGrantPrefix')}{summarizePortalChatPermissions(link.effectiveChatPermissions, chatRooms)}
                    </span>
                  )}
                </div>

                {/* Footer Danger Controls */}
                <footer className="portal-intake-card__foot">
                  <span className="portal-intake-card__stamp">
                    {link.lastClaimedAt
                      ? t('cpiLastClaimed', { time: formatTimestamp(link.lastClaimedAt, locale) })
                      : t('cpiCreatedAt', { time: formatTimestamp(link.createdAt, locale) })}
                  </span>
                  <div className="portal-intake-card__danger-actions">
                    {link.activeSpawnedCount > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="portal-intake-danger-btn"
                        onClick={() => {
                          setActionError('');
                          setBulkConfirmChecked(false);
                          setBulkRevokeTarget(link);
                        }}
                      >
                        <ShieldAlert size={14} aria-hidden="true" />
                        <span>{t('cpiBulkRevokeBtn', { count: link.activeSpawnedCount })}</span>
                      </Button>
                    )}
                    {link.status !== 'revoked' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setActionError('');
                          setRevokeTarget(link);
                        }}
                      >
                        <Lock size={14} aria-hidden="true" />
                        <span>{t('cpiDisableMotherBtn')}</span>
                      </Button>
                    )}
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {/* Revoke Mother Link Only Dialog */}
      <Dialog open={revokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setRevokeTarget(null); }}>
        <DialogContent size="sm" scene="crisp" className="portal-page__dialog-content">
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{t('cpiDisableDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('cpiDisableDialogDesc', { count: revokeTarget?.activeSpawnedCount ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          {actionError && (
            <DialogBody className="portal-page__dialog-body">
              <p className="portal-intake-error" role="alert">{actionError}</p>
            </DialogBody>
          )}
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" disabled={actionBusy} onClick={() => setRevokeTarget(null)}>{t('commonCancel')}</Button>
            <Button variant="danger" disabled={actionBusy} onClick={handleConfirmRevoke}>
              {actionBusy ? t('cpiDisablingBtn') : t('cpiConfirmDisableBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Emergency Bulk Revoke Spawned Child Links Dialog */}
      <Dialog open={bulkRevokeTarget !== null} onOpenChange={open => { if (!open && !actionBusy) setBulkRevokeTarget(null); }}>
        <DialogContent size="sm" scene="crisp" className="portal-page__dialog-content">
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{t('cpiBulkRevokeDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('cpiBulkRevokeDialogDesc', {
                label: bulkRevokeTarget?.label || t('cplIntakeDefaultLabel', { hint: bulkRevokeTarget?.tokenHint ?? '' }),
                count: bulkRevokeTarget?.activeSpawnedCount ?? 0,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body portal-intake-dialog-body">
            {(bulkRevokeTarget?.spawnedWithRecordedCount ?? 0) > 0 && (
              <div className="portal-intake-limit-banner" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  {t('cpiBulkRevokeRecordedWarn', { count: bulkRevokeTarget?.spawnedWithRecordedCount ?? 0 })}
                </span>
              </div>
            )}
            <label
              className="portal-page__switch-inline portal-page__switch-inline--danger"
              data-checked={bulkConfirmChecked || undefined}
            >
              <span className="portal-page__switch-text">
                <strong>{t('cpiBulkRevokeCheckTitle')}</strong>
                <small>{t('cpiBulkRevokeCheckDesc')}</small>
              </span>
              <span className="portal-page__toggle">
                <input
                  type="checkbox"
                  disabled={actionBusy}
                  checked={bulkConfirmChecked}
                  onChange={e => setBulkConfirmChecked(e.target.checked)}
                />
                <span className="portal-page__toggle-track" aria-hidden="true" />
              </span>
            </label>
            {actionError && <p className="portal-intake-error" role="alert">{actionError}</p>}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" disabled={actionBusy} onClick={() => setBulkRevokeTarget(null)}>{t('commonCancel')}</Button>
            <Button variant="danger" disabled={actionBusy || !bulkConfirmChecked} onClick={handleConfirmBulkRevoke}>
              <Trash2 size={14} aria-hidden="true" />
              <span>{actionBusy ? t('cpiRevokingBtn') : t('cpiConfirmBulkRevokeBtn')}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
