import type { EventPriorityMode } from '../../domain/priority.ts';
import { useId, useState, useMemo, useRef, useEffect, useCallback, type FormEvent, type ReactNode } from 'react';
import { ChevronDown, Eye, Save, ShieldCheck, Zap } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalEventSettings, type CustomerPortalProfile, type CustomerPortalAccessMode, type CustomerPortalFieldPolicy, type CustomerPortalNoticeInput, sameCustomerPortalChatPermissions, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice, summarizePortalChatPermissions, summarizePortalFieldPolicy, updateCustomerPortalEventSettings, CustomerPortalConflictError } from '../../lib/customer-portal.ts';
import { expiryDaysToState, type ExpiryDaysChoice, type EventSettingsPreservedPresetExpiry, type EventSettingsPendingExpiryConfirmation, profileExpiryMatchesEventSettings, tryResolveExpiryDays, sanitizeCrossEventNoticeImages, resolveEventSettingsProfileExpiry, eventSettingsExpiryConfirmationError, resolveExpiryDays } from '../../lib/customer-portal-settings.ts';
import { type ProfileChange, PortalPolicyPresetBar } from '../PortalPolicyPresetBar.tsx';
import { IntakeDefaultsEditor } from '../CustomerPortalIntakeManager.tsx';
import { type CustomerPortalIntakeDefaults, normalizeIntakeDefaults, sameCustomerPortalIntakeDefaults, validateIntakeDefaultsInput } from '../../lib/customer-portal-intake-model.ts';
import { operationId } from '../../lib/id.ts';
import { PORTAL_SCENARIO_PRESETS, detectPortalScenarioPreset, resolvePortalScenarioPatch, type PortalScenarioPresetId } from '../../lib/portal-scenario-presets.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { Button } from '../../ui/index.ts';
import { cloneFieldPolicy, toNoticeInput, normalizeNoticeInput, errorMessage, validateNoticeInput, isTerminalManagerRejection, formatTime } from './model.ts';
import { AccessControl, DefaultExpiryDaysControl } from './controls.tsx';
import { policyForSubmit, FieldPolicyEditor } from './FieldPolicyEditor.tsx';
import { useDraftNoticeImages, NoticeEditor } from './NoticeEditor.tsx';
import { type RuleContext, accessSummary, activeGrants, daysSummary, realtimeSummary, ChatRoomEditor } from './rule-model.tsx';

const SCENARIO_ICONS: Record<PortalScenarioPresetId, typeof Eye> = {
  readonly_progress: Eye,
  regular_self_service: Zap,
  public_intake_review: ShieldCheck,
};

const VERIFICATION_LABEL_KEYS = {
  none: 'cpiVerifyNone',
  passcode: 'cpiVerifyPasscode',
  qa: 'cpiVerifyQuestion',
} as const;

type DisclosureKey = 'basic' | 'fields' | 'notice' | 'chat' | 'presets' | 'intake';

const ALL_COLLAPSED: Record<DisclosureKey, boolean> = {
  basic: false,
  fields: false,
  notice: false,
  chat: false,
  presets: false,
  intake: false,
};

function SettingsDisclosure({ id, title, summary, open, onToggle, children }: {
  id: string;
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="portal-page__disclosure" data-open={open ? 'true' : 'false'}>
      <button type="button" className="portal-page__disclosure-trigger" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="portal-page__disclosure-text">
          <strong>{title}</strong>
          <small className="ui-num">{summary}</small>
        </span>
        <ChevronDown size={16} className="portal-page__disclosure-chevron" aria-hidden="true" />
      </button>
      {/* Collapsed rather than unmounted: notice uploads and preset saves keep running, and the height animates both ways. */}
      <div id={id} className="portal-page__disclosure-collapse" aria-hidden={!open} inert={!open}>
        <div className="portal-page__disclosure-inner">
          <div className="portal-page__disclosure-body">{children}</div>
        </div>
      </div>
    </section>
  );
}

export function EventSettingsPanel({
  scope,
  eventSettings,
  profiles,
  supportsPortalV050Controls = false,
  supportsStage8fControls,
  supportsStage8mControls,
  supportsPriorityControls,
  supportsProductQuickPresets,
  supportsPublicIntake,
  chatRooms,
  eventPriorityMode,
  eventEndsAt = null,
  onProfileChange,
  onDirtyChange,
  onSaved,
  onRefresh,
}: {
  scope: TaskManagementScope;
  eventSettings: CustomerPortalEventSettings;
  profiles: readonly CustomerPortalProfile[];
  supportsPortalV050Controls?: boolean;
  supportsStage8fControls: boolean;
  supportsStage8mControls: boolean;
  supportsPriorityControls: boolean;
  supportsProductQuickPresets: boolean;
  supportsPublicIntake: boolean;
  chatRooms: RuleContext['chatRooms'];
  eventPriorityMode: EventPriorityMode;
  eventEndsAt?: string | null;
  onProfileChange: ProfileChange;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (settings: CustomerPortalEventSettings) => void;
  onRefresh: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const id = useId();
  const [openSections, setOpenSections] = useState<Record<DisclosureKey, boolean>>(ALL_COLLAPSED);
  const [baseSettings, setBaseSettings] = useState<CustomerPortalEventSettings>(eventSettings);
  const initialExpiry = expiryDaysToState(eventSettings.defaultExpiryDays);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(eventSettings.defaultAccessMode);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>(initialExpiry.choice);
  const [customDays, setCustomDays] = useState<string>(initialExpiry.customDays);
  const [preservedPresetExpiry, setPreservedPresetExpiry] = useState<EventSettingsPreservedPresetExpiry | null>(null);
  const [pendingExpiryConfirmation, setPendingExpiryConfirmation] = useState<EventSettingsPendingExpiryConfirmation | null>(null);
  const [allowRealtimeImport, setAllowRealtimeImport] = useState<boolean>(eventSettings.allowRealtimeImport);
  const [cutoffLocked, setCutoffLocked] = useState<boolean>(eventSettings.cutoffLocked);
  const [showProductQuickPresets, setShowProductQuickPresets] = useState<boolean>(eventSettings.showProductQuickPresets);
  const [chatGrants, setChatGrants] = useState(() => activeGrants(eventSettings.defaultChatPermissions, chatRooms));
  const defaultChatGrantList = useMemo(() => activeGrants(chatGrants, chatRooms), [chatGrants, chatRooms]);
  const [intakeDefaults, setIntakeDefaults] = useState<CustomerPortalIntakeDefaults>(() =>
    normalizeIntakeDefaults(eventSettings.intakeDefaults),
  );
  const [fieldPolicy, setFieldPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(eventSettings.fieldPolicy),
  );
  const [notice, setNotice] = useState<CustomerPortalNoticeInput>(() => toNoticeInput(eventSettings.notice));
  const [sourceProfileId, setSourceProfileId] = useState<string | null>(
    eventSettings.sourceProfileId,
  );
  const [loadedPreset, setLoadedPreset] = useState<CustomerPortalProfile | null>(() =>
    profiles.find(p => p.profileId === eventSettings.sourceProfileId
      && p.accessMode === eventSettings.defaultAccessMode
      && profileExpiryMatchesEventSettings(p, eventSettings.defaultExpiryDays)
      && (!supportsStage8mControls || sameCustomerPortalChatPermissions(p.defaultChatPermissions, eventSettings.defaultChatPermissions))
      && (!supportsPublicIntake || sameCustomerPortalIntakeDefaults(p.intakeDefaults, eventSettings.intakeDefaults))
      && sameCustomerPortalFieldPolicy(p.fieldPolicy, eventSettings.fieldPolicy)
      && sameCustomerPortalNotice(p.notice, eventSettings.notice)
      && (!supportsStage8fControls || (p.allowRealtimeImport === eventSettings.allowRealtimeImport && p.cutoffLocked === eventSettings.cutoffLocked))
      && (!supportsProductQuickPresets || p.showProductQuickPresets === eventSettings.showProductQuickPresets)) ?? null);
  const [sourceProfileName, setSourceProfileName] = useState<string | null>(
    eventSettings.sourceProfileName,
  );
  const [saving, setSaving] = useState(false);
  const uploads = useDraftNoticeImages(scope);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const busy = saving || uploading || presetBusy;
  const [error, setError] = useState('');

  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string }>(undefined);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const resolvedDays = tryResolveExpiryDays(expiryChoice, customDays);
  const normalizedNotice = useMemo(() => normalizeNoticeInput(notice), [notice]);

  const baseSourceProfileId = baseSettings.sourceProfileId;
  const isDirty = useMemo(() => {
    if (accessMode !== baseSettings.defaultAccessMode) return true;
    if (resolvedDays === 'invalid' || resolvedDays !== baseSettings.defaultExpiryDays) return true;
    if (supportsStage8fControls && allowRealtimeImport !== baseSettings.allowRealtimeImport) return true;
    if (supportsStage8fControls && cutoffLocked !== baseSettings.cutoffLocked) return true;
    if (supportsProductQuickPresets && showProductQuickPresets !== baseSettings.showProductQuickPresets) return true;
    if (!sameCustomerPortalFieldPolicy(fieldPolicy, baseSettings.fieldPolicy)) return true;
    if (!sameCustomerPortalNotice(normalizedNotice, baseSettings.notice)) return true;
    if (supportsStage8mControls && !sameCustomerPortalChatPermissions(defaultChatGrantList, activeGrants(baseSettings.defaultChatPermissions, chatRooms))) return true;
    if (supportsPublicIntake && !sameCustomerPortalIntakeDefaults(intakeDefaults, baseSettings.intakeDefaults)) return true;
    if (sourceProfileId !== baseSourceProfileId) return true;
    return false;
  }, [
    accessMode,
    resolvedDays,
    supportsStage8fControls,
    allowRealtimeImport,
    cutoffLocked,
    supportsProductQuickPresets,
    showProductQuickPresets,
    fieldPolicy,
    normalizedNotice,
    sourceProfileId,
    baseSourceProfileId, defaultChatGrantList, chatRooms, supportsStage8mControls,
    supportsPublicIntake, intakeDefaults,
    baseSettings,
  ]);

  const serverDrifted =
    eventSettings.configured !== baseSettings.configured ||
    eventSettings.revision !== baseSettings.revision;

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const syncFromSettings = useCallback(
    (settings: CustomerPortalEventSettings) => {
      const expiryState = expiryDaysToState(settings.defaultExpiryDays);
      uploads.retain(settings.notice.images);
      setLoadedPreset(previous =>
        previous && previous.profileId === settings.sourceProfileId
        && profileExpiryMatchesEventSettings(previous, settings.defaultExpiryDays)
          ? previous : null);
      setBaseSettings(settings);
      setChatGrants(activeGrants(settings.defaultChatPermissions, chatRooms));
      setIntakeDefaults(normalizeIntakeDefaults(settings.intakeDefaults));
      setAccessMode(settings.defaultAccessMode);
      setExpiryChoice(expiryState.choice);
      setCustomDays(expiryState.customDays);
      setPreservedPresetExpiry(null);
      setPendingExpiryConfirmation(null);
      setAllowRealtimeImport(settings.allowRealtimeImport);
      setCutoffLocked(settings.cutoffLocked);
      setShowProductQuickPresets(settings.showProductQuickPresets);
      setFieldPolicy(cloneFieldPolicy(settings.fieldPolicy));
      setNotice(toNoticeInput(settings.notice));
      setSourceProfileId(settings.sourceProfileId);
      setSourceProfileName(settings.sourceProfileName);
      setError('');
      attempt.current = undefined;
    },
    [uploads, chatRooms],
  );

  useEffect(() => {
    if (!serverDrifted) return;
    if (!isDirtyRef.current) {
      syncFromSettings(eventSettings);
    }
  }, [serverDrifted, eventSettings, syncFromSettings]);

  const applyProfileToForm = (profile: CustomerPortalProfile) => {
    const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, scope.eventId);
    uploads.retain(safeImages);
    setLoadedPreset(profile);
    setAccessMode(profile.accessMode);
    const expiryResolution = resolveEventSettingsProfileExpiry(profile, {
      currentEventId: scope.eventId,
      currentEventEndsAt: eventEndsAt,
    });
    if (expiryResolution.kind === 'direct') {
      setExpiryChoice(expiryResolution.choice);
      setCustomDays(expiryResolution.customDays);
      setPreservedPresetExpiry(null);
      setPendingExpiryConfirmation(null);
    } else {
      setPreservedPresetExpiry(expiryResolution.preservedPresetExpiry);
      setPendingExpiryConfirmation(expiryResolution.confirmation);
    }
    setChatGrants(activeGrants(profile.defaultChatPermissions, chatRooms));
    setIntakeDefaults(normalizeIntakeDefaults(profile.intakeDefaults));
    setAllowRealtimeImport(profile.allowRealtimeImport);
    setCutoffLocked(profile.cutoffLocked);
    setShowProductQuickPresets(profile.showProductQuickPresets);
    setFieldPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setNotice({ ...toNoticeInput(profile.notice), images: safeImages });
    // Event settings may only reference this event's profiles; a cross-event profile is copied by value
    // and must not be submitted as `sourceProfileId` (the save RPC rejects it with 42501).
    const isRemoteEvent = Boolean(profile.sourceEventId
      && profile.sourceEventId.toLowerCase() !== scope.eventId.toLowerCase());
    setSourceProfileId(isRemoteEvent ? null : profile.profileId);
    setSourceProfileName(isRemoteEvent ? null : profile.name);
    setError('');
    attempt.current = undefined;
  };

  const activeScenario = detectPortalScenarioPreset({
    accessMode,
    allowRealtimeImport: supportsStage8fControls ? allowRealtimeImport : true,
    cutoffLocked: supportsStage8fControls ? cutoffLocked : false,
  });

  const applyScenario = (scenarioId: PortalScenarioPresetId) => {
    const patch = resolvePortalScenarioPatch(scenarioId);
    setAccessMode(patch.accessMode);
    if (supportsStage8fControls) {
      setAllowRealtimeImport(patch.allowRealtimeImport);
      setCutoffLocked(patch.cutoffLocked);
    }
    setError('');
    attempt.current = undefined;
  };

  const revealSection = (key: DisclosureKey) => setOpenSections(previous => ({ ...previous, [key]: true }));

  useEffect(() => {
    if (pendingExpiryConfirmation) setOpenSections(previous => ({ ...previous, basic: true }));
  }, [pendingExpiryConfirmation]);

  useEffect(
    () => () => {
      request.current?.abort();
      onDirtyChangeRef.current(false);
    },
    [],
  );

  const sourceProfileArchived =
    Boolean(sourceProfileId) &&
    !profiles.some(profile => profile.profileId === sourceProfileId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current || serverDrifted) return;
    setError('');

    if (pendingExpiryConfirmation) {
      setError(eventSettingsExpiryConfirmationError(pendingExpiryConfirmation));
      return;
    }

    let defaultExpiryDays: number | null;
    try {
      defaultExpiryDays = resolveExpiryDays(expiryChoice, customDays);
    } catch (cause) {
      setError(errorMessage(cause, t('cpeCheckDefaultDaysError')));
      revealSection('basic');
      return;
    }

    const noticeErr = validateNoticeInput(normalizedNotice, locale);
    if (noticeErr) {
      setError(noticeErr);
      revealSection('notice');
      return;
    }

    let validatedIntake: CustomerPortalIntakeDefaults | undefined;
    if (supportsPublicIntake) {
      const checked = validateIntakeDefaultsInput(intakeDefaults);
      if (!checked.ok) {
        setError(checked.error);
        revealSection('intake');
        return;
      }
      validatedIntake = checked.value;
    }

    const key = JSON.stringify([
      baseSettings.revision,
      defaultChatGrantList,
      accessMode,
      defaultExpiryDays,
      supportsStage8fControls ? allowRealtimeImport : null,
      supportsStage8fControls ? cutoffLocked : null,
      supportsProductQuickPresets ? showProductQuickPresets : null,
      supportsPublicIntake ? validatedIntake : null,
      fieldPolicy,
      normalizedNotice,
      sourceProfileId,
    ]);

    let opId: string;
    if (attempt.current?.key === key) {
      opId = attempt.current.id;
    } else {
      opId = operationId();
      attempt.current = { key, id: opId };
    }

    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setSaving(true);
    try {
      const saved = await updateCustomerPortalEventSettings(
        scope,
        {
          expectedRevision: baseSettings.revision,
          ...(supportsStage8mControls && { defaultChatPermissions: defaultChatGrantList }),
          defaultAccessMode: accessMode,
          defaultExpiryDays,
          ...(supportsStage8fControls ? { allowRealtimeImport, cutoffLocked } : {}),
          ...(supportsProductQuickPresets ? { showProductQuickPresets } : {}),
          ...(supportsPublicIntake && validatedIntake ? { intakeDefaults: validatedIntake } : {}),
          fieldPolicy: policyForSubmit(fieldPolicy, supportsPriorityControls),
          notice: normalizedNotice,
          sourceProfileId,
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      uploads.commit(saved.notice.images);
      syncFromSettings(saved);
      onSaved(saved);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) {
        onRefresh();
        setError(t('cpeConflictRefreshedError'));
      } else {
        setError(errorMessage(cause, t('cpeSaveError')));
      }
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const disclosureProps = (key: DisclosureKey) => ({
    id: `${id}-section-${key}`,
    open: openSections[key],
    onToggle: () => setOpenSections(previous => ({ ...previous, [key]: !previous[key] })),
  });
  const basicSummary = [
    accessSummary(accessMode, locale),
    daysSummary(resolvedDays === 'invalid' ? baseSettings.defaultExpiryDays : resolvedDays, locale),
    supportsStage8fControls && realtimeSummary(allowRealtimeImport, cutoffLocked, locale),
  ].filter(Boolean).join(' · ');
  const intakeSummary = [
    `${t('cpiMaxClaimsLabel')} ${intakeDefaults.maxClaims > 0 ? intakeDefaults.maxClaims : '∞'}`,
    t(VERIFICATION_LABEL_KEYS[intakeDefaults.verificationMode]),
  ].join(' · ');

  return (
    <form className="portal-page__settings-card portal-page__form" onSubmit={submit} noValidate>
      <div className="portal-page__settings-head">
        <div className="portal-page__settings-head-lead">
          <div className="portal-page__settings-title-row">
            <h2>{t('cpeHeading')}</h2>
            <span className="portal-page__badge" data-tone={baseSettings.configured ? 'accent' : 'neutral'}>
              {baseSettings.configured ? t('cpeConfiguredBadge') : t('cpeSystemDefaultBadge')}
            </span>
            {sourceProfileName && (
              <span className="portal-page__badge" data-tone={sourceProfileArchived ? 'neutral' : 'info'}>
                {t('cpeSourcePresetPrefix')}{sourceProfileName}
                {sourceProfileArchived ? t('cpeArchivedSuffix') : ''}
              </span>
            )}
            {sourceProfileId && (
              <Button
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => {
                  setLoadedPreset(null);
                  setPreservedPresetExpiry(null);
                  setPendingExpiryConfirmation(null);
                  setSourceProfileId(null);
                  setSourceProfileName(null);
                  setError('');
                  attempt.current = undefined;
                }}
              >
                {t('cpeUnlinkSourceBtn')}
              </Button>
            )}
          </div>
          <p className="portal-page__hint">
            {t('cpeSubtitle')}
            {baseSettings.updatedAt ? t('cpeLastSavedSuffix', { time: formatTime(baseSettings.updatedAt, locale) }) : ''}
          </p>
        </div>

      </div>

      {serverDrifted && isDirty && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>
            {t('cpeRemoteUpdatedBanner', { version: eventSettings.revision })}
          </span>
          <div className="portal-page__banner-actions">
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => syncFromSettings(eventSettings)}
            >
              {t('cpeLoadLatestRulesBtn')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => {
                setBaseSettings(eventSettings);
                setError('');
                attempt.current = undefined;
              }}
            >
              {t('cpeForceSaveMineBtn')}
            </Button>
          </div>
        </div>
      )}

      <div className="portal-page__settings-body">
        <section className="portal-page__scenario-section" aria-labelledby={`${id}-scenario`}>
          <div className="portal-page__scenario-head">
            <h3 id={`${id}-scenario`}>{t('cpeScenarioHeading')}</h3>
            <p className="portal-page__hint">{t('cpeScenarioSub')}</p>
          </div>
          <div className="portal-page__scenario-grid">
            {PORTAL_SCENARIO_PRESETS.map(preset => {
              const Icon = SCENARIO_ICONS[preset.id];
              const active = activeScenario === preset.id;
              const scenarioDisabled = busy || (!supportsStage8fControls && preset.id === 'public_intake_review');
              return (
                <button key={preset.id} type="button" className="portal-page__scenario-card"
                  data-active={active || undefined} aria-pressed={active} disabled={scenarioDisabled}
                  onClick={() => applyScenario(preset.id)}>
                  <span className="portal-page__scenario-card-top">
                    <Icon size={17} aria-hidden="true" />
                    <span className="portal-page__scenario-badge">
                      {active ? t('cpeScenarioAppliedBadge') : t(preset.badgeKey)}
                    </span>
                  </span>
                  <strong>{t(preset.titleKey)}</strong>
                  <small>{t(preset.descKey)}</small>
                </button>
              );
            })}
          </div>
        </section>

        <div className="portal-page__advanced-group">
          <h3 className="portal-page__advanced-heading">{t('cpeAdvancedSectionHeading')}</h3>
          {/* Invalid days or pending preset expiry confirmation disable Save, so the explaining controls stay visible. */}
          <SettingsDisclosure {...disclosureProps('basic')} open={openSections.basic || resolvedDays === 'invalid' || Boolean(pendingExpiryConfirmation)}
            title={t('cpeDisclosureBasicTitle')} summary={basicSummary}>
            <div className="portal-page__access-fields">
              <AccessControl
                value={accessMode}
                onChange={setAccessMode}
                idPrefix={`${id}-event`}
                label={t('cpeDefaultAccessAria')}
                disabled={busy}
              />
              <DefaultExpiryDaysControl
                value={expiryChoice}
                onChange={next => {
                  setExpiryChoice(next);
                  setPendingExpiryConfirmation(null);
                  setPreservedPresetExpiry(null);
                  setError('');
                }}
                customDays={customDays}
                onCustomDaysChange={next => {
                  setCustomDays(next);
                  setPendingExpiryConfirmation(null);
                  setPreservedPresetExpiry(null);
                  setError('');
                }}
                idPrefix={`${id}-event`}
                disabled={busy}
              />
            </div>
            {pendingExpiryConfirmation && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>
                  {t('cpePendingExpiryPrefix', { name: pendingExpiryConfirmation.profileName })}
                  {pendingExpiryConfirmation.mode === 'exact_datetime'
                    ? (pendingExpiryConfirmation.targetAt
                      ? t('cpePendingExpiryExactAt', {
                          time: formatTime(pendingExpiryConfirmation.targetAt, locale),
                          adapted: pendingExpiryConfirmation.adaptedToEventEnd ? t('cpePendingExpiryAdaptedNote') : '',
                        })
                      : t('cpePendingExpiryExactGeneric'))
                    : (pendingExpiryConfirmation.targetAt
                      ? t('cpePendingExpiryUntilEndAt', { time: formatTime(pendingExpiryConfirmation.targetAt, locale) })
                      : t('cpePendingExpiryUntilEndGeneric'))}
                  {t('cpePendingExpirySuffix')}
                </span>
                <div className="portal-page__banner-actions">
                  {pendingExpiryConfirmation.suggestedDays !== null && (
                    <Button
                      variant="secondary"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => {
                        const next = expiryDaysToState(pendingExpiryConfirmation.suggestedDays);
                        setExpiryChoice(next.choice);
                        setCustomDays(next.customDays);
                        setPendingExpiryConfirmation(null);
                        setPreservedPresetExpiry(null);
                        setError('');
                      }}
                    >
                      {t('cpeFillApproxDaysBtn', { days: pendingExpiryConfirmation.suggestedDays })}
                    </Button>
                  )}
                  {resolvedDays !== 'invalid' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => {
                        setPendingExpiryConfirmation(null);
                        setError('');
                      }}
                    >
                      {t('cpeKeepCurrentDefaultBtn', { label: daysSummary(resolvedDays, locale) })}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {supportsStage8fControls ? (
              <div className="portal-page__inline-switches" role="group" aria-label={t('cpeRealtimeCutoffHeading')}>
                <label
                  className="portal-page__policy-row portal-page__policy-row--switch"
                  htmlFor={`${id}-allow-realtime-import`}
                  data-checked={allowRealtimeImport || undefined}
                >
                  <span className="portal-page__policy-row-text">
                    <strong>{t('cpeAllowRealtimeTitle')}</strong>
                    <small>{t('cpeAllowRealtimeDesc')}</small>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      id={`${id}-allow-realtime-import`}
                      type="checkbox"
                      disabled={busy}
                      checked={allowRealtimeImport}
                      onChange={event => setAllowRealtimeImport(event.currentTarget.checked)}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>

                <label
                  className="portal-page__policy-row portal-page__policy-row--switch"
                  htmlFor={`${id}-cutoff-locked`}
                  data-checked={cutoffLocked || undefined}
                >
                  <span className="portal-page__policy-row-text">
                    <strong>{t('cpeEventCutoffTitle')}</strong>
                    <small>{t('cpeEventCutoffDesc')}</small>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      id={`${id}-cutoff-locked`}
                      type="checkbox"
                      disabled={busy}
                      checked={cutoffLocked}
                      onChange={event => setCutoffLocked(event.currentTarget.checked)}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>
              </div>
            ) : <small className="portal-page__hint">{t('cpeServerNoRealtimeCutoff')}</small>}
          </SettingsDisclosure>

          <SettingsDisclosure {...disclosureProps('fields')} title={t('cpeDisclosureFieldsTitle')}
            summary={summarizePortalFieldPolicy(fieldPolicy, eventPriorityMode, { showProductQuickPresets })}>
            <FieldPolicyEditor
              value={fieldPolicy}
              onChange={setFieldPolicy}
              showProductQuickPresets={showProductQuickPresets}
              onShowProductQuickPresetsChange={setShowProductQuickPresets}
              showProductQuickPresetsDisabled={!supportsProductQuickPresets}
              accessMode={accessMode}
              idPrefix={`${id}-event-policy`}
              disabled={busy}
              eventPriorityMode={eventPriorityMode}
              supportsPriorityControls={supportsPriorityControls}
            />
          </SettingsDisclosure>

          <SettingsDisclosure {...disclosureProps('notice')} title={t('cpeDisclosureNoticeTitle')}
            summary={notice.enabled
              ? t('cpeNoticeSummaryOn', { title: notice.title.trim() || t('cplNoticeOnBadge') })
              : t('cpeNoticeSummaryOff')}>
            <NoticeEditor scope={scope} uploads={uploads} onUploadingChange={setUploading}
              value={notice}
              onChange={setNotice}
              version={baseSettings.notice.version}
              idPrefix={`${id}-event-notice`}
              disabled={busy}
            />
          </SettingsDisclosure>

          <SettingsDisclosure {...disclosureProps('chat')} title={t('cpeDisclosureChatTitle')}
            summary={defaultChatGrantList.length > 0
              ? summarizePortalChatPermissions(defaultChatGrantList, chatRooms)
              : t('cpeChatSummaryEmpty')}>
            {!supportsStage8mControls && <small className="portal-page__hint">{t('cpePerLinkChatOnlyHint')}</small>}
            <ChatRoomEditor chatRooms={chatRooms} grants={defaultChatGrantList} onChange={setChatGrants}
              disabled={busy || !supportsStage8mControls} />
          </SettingsDisclosure>

          <SettingsDisclosure {...disclosureProps('presets')} title={t('cpeDisclosurePresetsTitle')}
            summary={sourceProfileName
              ? t('cpePresetsSummaryLinked', { name: sourceProfileName, count: profiles.length })
              : t('cpePresetsSummary', { count: profiles.length })}>
            <PortalPolicyPresetBar scope={scope} profiles={profiles} mode="event" scopeKind="existing_customer"
              selectedId={loadedPreset?.profileId ?? sourceProfileId} loadedPreset={loadedPreset}
              accessMode={accessMode}
              defaultExpiryDays={preservedPresetExpiry ? null : (resolvedDays === 'invalid' ? undefined : resolvedDays)}
              expiryMode={preservedPresetExpiry ? preservedPresetExpiry.mode : (resolvedDays === 'invalid' ? undefined : resolvedDays === null ? 'never' : 'days')}
              expiryExactAt={preservedPresetExpiry ? preservedPresetExpiry.exactAt : null}
              supportsPortalV050Controls={supportsPortalV050Controls}
              defaultChatPermissions={defaultChatGrantList} supportsStage8mControls={supportsStage8mControls}
              policy={policyForSubmit(fieldPolicy, supportsPriorityControls)} notice={normalizedNotice}
              allowRealtimeImport={allowRealtimeImport} cutoffLocked={cutoffLocked}
              supportsStage8fControls={supportsStage8fControls}
              showProductQuickPresets={showProductQuickPresets}
              supportsProductQuickPresets={supportsProductQuickPresets}
              intakeDefaults={intakeDefaults} supportsPublicIntake={supportsPublicIntake}
              disabled={busy || (!preservedPresetExpiry && resolvedDays === 'invalid')} onChange={onProfileChange}
              onRefresh={onRefresh} onBusyChange={setPresetBusy}
              onSelect={profile => {
                if (profile) applyProfileToForm(profile);
                else {
                  setLoadedPreset(null);
                  setPreservedPresetExpiry(null);
                  setPendingExpiryConfirmation(null);
                  setSourceProfileId(null);
                  setSourceProfileName(null);
                }
              }}
              onTrack={profile => {
                uploads.commit(profile?.notice.images);
                setLoadedPreset(profile);
                if (!profile) {
                  setPreservedPresetExpiry(null);
                  setPendingExpiryConfirmation(null);
                }
                setSourceProfileId(profile?.profileId ?? null);
                setSourceProfileName(profile?.name ?? null);
              }} />
          </SettingsDisclosure>

          {supportsPublicIntake && (
            <SettingsDisclosure {...disclosureProps('intake')} title={t('cpeDisclosureIntakeTitle')} summary={intakeSummary}>
              <IntakeDefaultsEditor
                value={intakeDefaults}
                onChange={setIntakeDefaults}
                disabled={busy}
                compact
              />
            </SettingsDisclosure>
          )}
        </div>
      </div>

      {error && (
        <p className="portal-page__error" role="alert">
          {error}
        </p>
      )}

      <div className="portal-page__settings-footer" data-dirty={isDirty || undefined}>
        <div className="portal-page__settings-status" role="status">
          {isDirty ? (
            <span className="portal-page__dirty-dot">{t('cpeUnsavedChangesLabel')}</span>
          ) : (
            <span className="portal-page__hint">
              {baseSettings.configured ? t('cpeSyncedWithServer') : t('cpeSystemDefaultHint')}
            </span>
          )}
        </div>
        <div className="portal-page__settings-actions">
          {isDirty && (
            <Button
              variant="ghost"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => syncFromSettings(eventSettings)}
            >
              {t('cpeDiscardChangesBtn')}
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            scene="crisp"
            loading={saving}
            disabled={busy || serverDrifted || resolvedDays === 'invalid' || Boolean(pendingExpiryConfirmation) || (!isDirty && baseSettings.configured)}
          >
            <Save size={14} aria-hidden="true" />
            {t('cpeSaveDefaultRulesBtn')}
          </Button>
        </div>
      </div>
    </form>
  );
}
