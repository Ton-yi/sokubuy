import { type Dispatch, type SetStateAction, useId, useState } from 'react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalProfile, summarizePortalFieldPolicy, summarizePortalChatPermissions } from '../../lib/customer-portal.ts';
import { PortalPolicyPresetBar } from '../PortalPolicyPresetBar.tsx';
import { FrostedDateTimePicker, ChildLinkExpiryTabs } from '../FrostedDateTimePicker.tsx';
import { toChildExpiryDbFields } from '../../lib/frosted-datetime-model.ts';
import { IntakeQuotaField, IntakeVerificationField } from '../CustomerPortalIntakeManager.tsx';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { normalizeNoticeInput, toNoticeInput, summarizeNoticeShort } from './model.ts';
import { AccessControl, OverrideGroupHead } from './controls.tsx';
import { policyForSubmit, FieldPolicyEditor } from './FieldPolicyEditor.tsx';
import { useDraftNoticeImages, NoticeEditor } from './NoticeEditor.tsx';
import { type LinkEditorProps, activeGrants, getGroupTitles, ModeControl, ChatRoomEditor } from './rule-model.tsx';
import { type IntakeFormRules, isIntakeFormPureInherit, applyProfileToIntakeFormRules, initialIntakeFormRules } from './intake-rules.ts';

export function IntakeRuleEditor({
  context,
  rules,
  setRules,
  busy,
  uploads,
  onPresetBusyChange,
  onUploadingChange,
}: {
  context: LinkEditorProps;
  rules: IntakeFormRules;
  setRules: Dispatch<SetStateAction<IntakeFormRules>>;
  busy: boolean;
  uploads: ReturnType<typeof useDraftNoticeImages>;
  onPresetBusyChange: (busy: boolean) => void;
  onUploadingChange: (busy: boolean) => void;
}) {
  const { locale, t } = useTasksMessages();
  const groupTitles = getGroupTitles(locale);
  const id = useId();
  const { scope, eventSettings: defaults, chatRooms, supportsStage8fControls } = context;
  const [preset, setPreset] = useState<CustomerPortalProfile | null>(null);
  const patch = (changes: Partial<IntakeFormRules>) => setRules(previous => ({ ...previous, ...changes }));

  const [adaptedExpiryNote, setAdaptedExpiryNote] = useState('');
  const policy = rules.policyMode === 'custom' ? rules.policy : defaults.fieldPolicy;
  const notice = rules.noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : toNoticeInput(defaults.notice);
  const grants = rules.chatMode === 'custom' ? rules.grants : activeGrants(defaults.defaultChatPermissions, chatRooms);
  const childDb = toChildExpiryDbFields(rules.childExpiry);
  const isPureInherit = isIntakeFormPureInherit(rules, defaults);
  // Override markers drive the "inherit" (quiet) vs. "custom" (accent rail) section treatment.
  const accessCustom = rules.accessMode !== defaults.defaultAccessMode;
  const realtimeCustom = supportsStage8fControls && (rules.realtime !== null || rules.cutoff);
  const displayCustom = rules.showTeamName || !rules.showEventName;
  const customCount = [realtimeCustom, rules.policyMode === 'custom', rules.noticeMode === 'custom', displayCustom,
    rules.chatMode === 'custom'].filter(Boolean).length;
  const overrideTone = (custom: boolean) => (custom ? 'custom' : 'inherit');

  const applyProfile = (profile: CustomerPortalProfile) => {
    let adapted = false;
    const nowMs = Date.now();
    const next = applyProfileToIntakeFormRules(rules, profile, chatRooms, {
      currentEventId: scope.eventId,
      eventEndsAt: context.eventEndsAt,
      nowMs,
      onAdapted: value => { adapted = adapted || value; },
    });
    uploads.retain(next.notice.images);
    setAdaptedExpiryNote(adapted
      ? (context.eventEndsAt
        ? t('cpinCrossEventAdaptedToEnd')
        : t('cpinCrossEventAdaptedNoEnd'))
      : '');
    setRules(prev => applyProfileToIntakeFormRules(prev, profile, chatRooms, {
      currentEventId: scope.eventId,
      eventEndsAt: context.eventEndsAt,
      nowMs,
    }));
  };
  const resetToInherit = () => {
    uploads.retain();
    setAdaptedExpiryNote('');
    setRules(prev => ({
      ...initialIntakeFormRules(context),
      label: prev.label,
      expiresAtIso: prev.expiresAtIso,
    }));
  };
  const select = (profile: CustomerPortalProfile | null, inherit: boolean) => {
    setPreset(profile);
    if (!profile) {
      if (inherit) resetToInherit();
      return;
    }
    applyProfile(profile);
  };

  return (
    <div className="portal-intake-fields portal-intake-fields--compact">
      <div className="portal-page__rule-group" data-group="basic">
      <div className="portal-intake-top-row">
        <div className="portal-intake-field">
          <label className="portal-intake-label" htmlFor={`${id}-intake-label`}>{t('cpinMotherLabelField')}</label>
          <input
            id={`${id}-intake-label`}
            type="text"
            maxLength={120}
            disabled={busy}
            placeholder={t('cpinMotherLabelPlaceholder')}
            className="portal-intake-input"
            value={rules.label}
            onChange={e => patch({ label: e.target.value })}
          />
        </div>
        <IntakeQuotaField
          value={rules.intakeDefaults}
          onChange={intakeDefaults => patch({ intakeDefaults })}
          disabled={busy}
          idPrefix={`${id}-intake-quota`}
        />
      </div>

      <PortalPolicyPresetBar
        scope={scope}
        profiles={context.teamProfiles}
        scopeKind="public_intake"
        selectedId={preset?.profileId ?? null}
        loadedPreset={preset}
        mode={isPureInherit ? 'inherit' : 'custom'}
        accessMode={rules.accessMode}
        expiryMode={rules.expiresAtIso ? 'exact_datetime' : 'never'}
        expiryExactAt={rules.expiresAtIso}
        defaultExpiryDays={context.supportsPortalV050Controls ? null : childDb.childExpiryDays}
        intakeChildExpiryMode={rules.preservedChildExpiryMode ?? childDb.childExpiryMode}
        intakeChildExpiryOffsetDays={childDb.childExpiryOffsetDays}
        intakeChildExpiryDays={childDb.childExpiryDays}
        intakeChildExpiryExactAt={childDb.childExpiryExactAt}
        intakeShowTeamName={rules.showTeamName}
        intakeShowEventName={rules.showEventName}
        supportsPortalV050Controls={context.supportsPortalV050Controls}
        policy={policyForSubmit(policy, context.supportsPriorityControls)}
        notice={notice}
        allowRealtimeImport={rules.realtime ?? defaults.allowRealtimeImport}
        cutoffLocked={rules.cutoff}
        showProductQuickPresets={rules.policyMode === 'custom' ? rules.showProductQuickPresets : defaults.showProductQuickPresets}
        supportsProductQuickPresets={context.supportsProductQuickPresets}
        defaultChatPermissions={grants}
        supportsStage8fControls={supportsStage8fControls}
        supportsStage8mControls={context.supportsStage8mControls}
        intakeDefaults={rules.intakeDefaults}
        supportsPublicIntake={true}
        onSelect={select}
        onTrack={profile => {
          uploads.commit(profile?.notice.images);
          setPreset(profile);
        }}
        onChange={context.onProfileChange}
        onRefresh={context.onRefresh}
        onBusyChange={onPresetBusyChange}
        disabled={busy}
      />
      {adaptedExpiryNote && <small className="portal-page__preset-note" role="status">{adaptedExpiryNote}</small>}

      <IntakeVerificationField
        value={rules.intakeDefaults}
        onChange={intakeDefaults => patch({ intakeDefaults })}
        disabled={busy}
        idPrefix={`${id}-intake-verify`}
      />

          <section className="portal-page__flat-section" data-override={overrideTone(accessCustom)}>
            <div className="portal-page__flat-section-head"><h3>{groupTitles.access}</h3></div>
            <AccessControl
              value={rules.accessMode}
              onChange={accessMode => patch({ accessMode })}
              idPrefix={id}
              label={t('cpinChildAccessAria')}
              disabled={busy}
            />
            <div className="portal-intake-expiry-row">
            <div className="portal-page__field">
              <span>{t('cpinMotherStopTimeLabel')}</span>
              <FrostedDateTimePicker
                id={`${id}-intake-expires`}
                value={rules.expiresAtIso}
                onChange={expiresAtIso => patch({ expiresAtIso })}
                defaultAnchorIso={context.eventEndsAt}
                eventStartDate={context.eventStartDate}
                eventEndDate={context.eventEndDate}
                placeholder={t('cpinMotherOpenForeverPlaceholder')}
                clearable
                clearLabel={t('cpinSetOpenForever')}
                ariaLabel={t('cpinMotherStopTimeAria')}
                disabled={busy}
              />
              <small className="portal-page__hint">{t('cpinMotherStopTimeHint')}</small>
            </div>
            <div className="portal-page__field">
              <span id={`${id}-child-expiry`}>{t('cpinChildExpiryLabel')}</span>
              <ChildLinkExpiryTabs
                value={rules.childExpiry}
                onChange={childExpiry => patch({ childExpiry, preservedChildExpiryMode: null })}
                motherExpiresAt={rules.expiresAtIso}
                eventStartDate={context.eventStartDate}
                eventEndDate={context.eventEndDate}
                defaultAnchorIso={context.eventEndsAt}
                disabled={busy}
                idPrefix={`${id}-child-expiry`}
              />
              {rules.preservedChildExpiryMode === 'until_event_end' && (
                <small className="portal-page__hint" role="status">
                  {
                    // 当前沿用旧版「直到活动结束」；点选上方标签可切换为新有效期规则。
                    t('cpinLegacyUntilEventEndHint')
                  }
                </small>
              )}
            </div>
            </div>
          </section>
      </div>

      <div className="portal-page__rule-group" data-group="advanced" role="group" aria-labelledby={`${id}-advanced-title`}>
        <OverrideGroupHead id={`${id}-advanced-title`} customCount={customCount} />
        <div className="portal-page__flat-sections">
          {supportsStage8fControls && (
            <section className="portal-page__flat-section" data-override={overrideTone(realtimeCustom)}>
              <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
              <div className="portal-page__realtime-row">
                <SegmentedControl<'inherit' | 'allow' | 'block'>
                  aria-label={t('cpinRealtimePolicyAria')}
                  size="sm"
                  scene="crisp"
                  disabled={busy}
                  value={rules.realtime === null ? 'inherit' : rules.realtime ? 'allow' : 'block'}
                  onValueChange={next => patch({ realtime: next === 'inherit' ? null : next === 'allow' })}
                >
                  <SegmentedControlItem value="inherit">{t('cprFollowEventDefault')}</SegmentedControlItem>
                  <SegmentedControlItem value="allow">{t('cpinAllowRealtimeOpt')}</SegmentedControlItem>
                  <SegmentedControlItem value="block">{t('cpinPauseRealtimeOpt')}</SegmentedControlItem>
                </SegmentedControl>
                <label
                  className="portal-page__switch-inline"
                  data-checked={rules.cutoff || undefined}
                >
                  <span className="portal-page__switch-text">
                    <strong>{t('cpinChildDefaultCutoffLabel')}</strong>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={rules.cutoff}
                      onChange={e => patch({ cutoff: e.currentTarget.checked })}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>
              </div>
              {defaults.cutoffLocked && (
                <small className="portal-page__hint">{t('cpinEventCutoffActiveHint')}</small>
              )}
            </section>
          )}

          <section className="portal-page__flat-section" data-override={overrideTone(rules.policyMode === 'custom')}>
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.fields}</h3>
              <ModeControl
                label={t('cpinFieldSourceAria')}
                value={rules.policyMode}
                onChange={policyMode => patch({ policyMode })}
                customLabel={t('cprCustomShort')}
                disabled={busy}
              />
            </div>
            {rules.policyMode === 'inherit' ? (
              <p className="portal-page__flat-summary">
                {summarizePortalFieldPolicy(defaults.fieldPolicy, context.eventPriorityMode, {
                  showProductQuickPresets: defaults.showProductQuickPresets,
                })}
              </p>
            ) : (
              <FieldPolicyEditor
                value={rules.policy}
                onChange={next => patch({ policy: next })}
                showProductQuickPresets={rules.showProductQuickPresets}
                onShowProductQuickPresetsChange={next => patch({ showProductQuickPresets: next })}
                showProductQuickPresetsDisabled={!context.supportsProductQuickPresets}
                accessMode={rules.accessMode}
                idPrefix={id}
                disabled={busy}
                compact
                eventPriorityMode={context.eventPriorityMode}
                supportsPriorityControls={context.supportsPriorityControls}
              />
            )}
          </section>

          <section className="portal-page__flat-section" data-override={overrideTone(rules.noticeMode === 'custom')}>
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.notice}</h3>
              <ModeControl
                label={t('cpinNoticeSourceAria')}
                value={rules.noticeMode}
                onChange={noticeMode => patch({ noticeMode })}
                customLabel={t('cprCustomShort')}
                disabled={busy}
              />
            </div>
            {rules.noticeMode === 'inherit' ? (
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-notice-inherit`}
                data-checked={defaults.notice.enabled || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>{t('cpinNoticePopupLabel')}</strong>
                  <small>{summarizeNoticeShort(defaults.notice, locale)}{t('cpinNoticeFollowDefaultNote')}</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-notice-inherit`}
                    type="checkbox"
                    disabled={busy}
                    checked={defaults.notice.enabled}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      setRules(prev => ({
                        ...prev,
                        noticeMode: 'custom',
                        notice: { ...toNoticeInput(defaults.notice), enabled: checked },
                      }));
                    }}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
            ) : (
              <NoticeEditor
                scope={scope}
                uploads={uploads}
                value={rules.notice}
                onChange={next =>
                  setRules(prev => ({
                    ...prev,
                    notice: typeof next === 'function' ? next(prev.notice) : next,
                  }))
                }
                onUploadingChange={onUploadingChange}
                idPrefix={id}
                disabled={busy}
                compact
              />
            )}
          </section>

          <section className="portal-page__flat-section portal-intake-display-section" data-override={overrideTone(displayCustom)}>
            <div className="portal-page__flat-section-head"><h3>{t('cpinPageDisplayHeading')}</h3></div>
            <div className="portal-intake-display-toggles">
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-show-team`}
                data-checked={rules.showTeamName || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>{
                    // 是否显示团队名称
                    t('cpinShowTeamNameTitle')
                  }</strong>
                  <small>{t('cpinShowTeamNameDesc')}</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-show-team`}
                    type="checkbox"
                    disabled={busy}
                    checked={rules.showTeamName}
                    onChange={e => patch({ showTeamName: e.currentTarget.checked })}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-show-event`}
                data-checked={rules.showEventName || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>{
                    // 是否显示活动名称
                    t('cpinShowEventNameTitle')
                  }</strong>
                  <small>{t('cpinShowEventNameDesc')}</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-show-event`}
                    type="checkbox"
                    disabled={busy}
                    checked={rules.showEventName}
                    onChange={e => patch({ showEventName: e.currentTarget.checked })}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
            </div>
          </section>

          <section className="portal-page__flat-section" data-override={overrideTone(rules.chatMode === 'custom')}>
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.chat}</h3>
              <ModeControl
                label={t('cpinChatSourceAria')}
                value={rules.chatMode}
                onChange={chatMode => patch({ chatMode })}
                customLabel={t('cprCustomShort')}
                disabled={busy || !supportsStage8fControls}
              />
            </div>
            {rules.chatMode === 'inherit' ? (
              <p className="portal-page__flat-summary">
                {summarizePortalChatPermissions(defaults.defaultChatPermissions, chatRooms)}
              </p>
            ) : (
              <ChatRoomEditor
                chatRooms={chatRooms}
                grants={rules.grants}
                onChange={grants => patch({ grants })}
                disabled={busy || !supportsStage8fControls}
              />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
