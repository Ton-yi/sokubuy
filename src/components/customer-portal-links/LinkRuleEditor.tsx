import { type Dispatch, type SetStateAction, useId, useState } from 'react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalLinkSummary, type CustomerPortalProfileScopeKind, type CustomerPortalProfile, summarizePortalFieldPolicy, summarizePortalChatPermissions } from '../../lib/customer-portal.ts';
import { resolveLinkEditorPresetExpiry, applyProfileExpiryToLinkEditor, sanitizeCrossEventNoticeImages } from '../../lib/customer-portal-settings.ts';
import { PortalPolicyPresetBar } from '../PortalPolicyPresetBar.tsx';
import { isValidIsoDateTime } from '../../lib/frosted-datetime-model.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { cloneFieldPolicy, toNoticeInput, DAY_MS, isFuture, formatTime, summarizeNoticeShort } from './model.ts';
import { AccessControl, ExpiryControl, OverrideGroupHead } from './controls.tsx';
import { policyForSubmit, FieldPolicyEditor } from './FieldPolicyEditor.tsx';
import { useDraftNoticeImages, NoticeEditor } from './NoticeEditor.tsx';
import { type LinkEditorProps, type Rules, rulePayload, activeGrants, initialRules, getGroupTitles, ModeControl, ChatRoomEditor } from './rule-model.tsx';

export function LinkRuleEditor({ context, rules, setRules, link, busy, uploads, onPresetBusyChange, onUploadingChange,
  scopeKind = 'existing_customer' }: {
  context: LinkEditorProps; rules: Rules; setRules: Dispatch<SetStateAction<Rules>>; link?: CustomerPortalLinkSummary;
  busy: boolean; uploads: ReturnType<typeof useDraftNoticeImages>;
  onPresetBusyChange: (busy: boolean) => void; onUploadingChange: (busy: boolean) => void;
  scopeKind?: Extract<CustomerPortalProfileScopeKind, 'existing_customer' | 'new_customer'>;
}) {
  const { locale, t } = useTasksMessages();
  const groupTitles = getGroupTitles(locale);
  const id = useId();
  const { scope, eventSettings: defaults, chatRooms, supportsStage8fControls, supportsStage8mControls } = context;
  const [preset, setPreset] = useState<CustomerPortalProfile | null>(null);
  const [adaptedExpiryNote, setAdaptedExpiryNote] = useState('');
  // Presets are scoped per tab: never let an existing-customer preset bleed into the new-customer tab (or vice versa).
  const [presetScopeKind, setPresetScopeKind] = useState(scopeKind);
  if (presetScopeKind !== scopeKind) {
    setPresetScopeKind(scopeKind);
    setPreset(null);
    setAdaptedExpiryNote('');
  }
  const patch = (changes: Partial<Rules>) => setRules(previous => ({ ...previous, ...changes }));
  const value = rulePayload(rules, context);
  const policy = value.fieldPolicyOverride ?? defaults.fieldPolicy;
  const notice = value.noticeOverride ?? defaults.notice;
  const grants = value.chatPermissions ?? activeGrants(defaults.defaultChatPermissions, chatRooms);
  const customExpiryIso = isValidIsoDateTime(rules.customExpiry)
    ? new Date(rules.customExpiry).toISOString()
    : null;
  const keepExactAt = rules.expiry === 'keep' && link?.expiresAt && isValidIsoDateTime(link.expiresAt)
    ? link.expiresAt
    : null;
  const presetExpiry = resolveLinkEditorPresetExpiry({
    expiry: rules.expiry,
    customExpiryIso,
    keepExactAt,
    preservedPresetExpiry: rules.preservedPresetExpiry,
  });
  const applyProfile = (profile: CustomerPortalProfile) => {
    const resolvedExpiry = applyProfileExpiryToLinkEditor(profile, {
      currentEventId: scope.eventId,
      currentEventEndsAt: context.eventEndsAt,
      fallbackCustomExpiry: rules.customExpiry,
    });
    setAdaptedExpiryNote(resolvedExpiry.adaptedExpiryNote);
    const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, scope.eventId);
    uploads.retain(safeImages);
    patch({ accessMode: profile.accessMode, expiry: resolvedExpiry.expiry, customExpiry: resolvedExpiry.customExpiry,
      preservedPresetExpiry: resolvedExpiry.preservedPresetExpiry,
      realtime: profile.allowRealtimeImport, cutoff: profile.cutoffLocked, policyMode: 'custom',
      policy: cloneFieldPolicy(profile.fieldPolicy), showProductQuickPresets: profile.showProductQuickPresets,
      noticeMode: 'custom', notice: { ...toNoticeInput(profile.notice), images: safeImages },
      chatMode: 'custom', grants: activeGrants(profile.defaultChatPermissions, chatRooms) });
  };
  const resetToInherit = () => {
    uploads.retain();
    setAdaptedExpiryNote('');
    const next = initialRules(context);
    if (link) {
      next.expiry = 'keep';
      next.preservedPresetExpiry = null;
    }
    setRules(next);
  };
  const select = (profile: CustomerPortalProfile | null, inherit: boolean) => {
    setPreset(profile);
    if (!profile) {
      if (inherit) resetToInherit();
      return;
    }
    applyProfile(profile);
  };
  const days = rules.preservedPresetExpiry?.mode === 'days'
    ? rules.preservedPresetExpiry.days
    : rules.preservedPresetExpiry?.mode === 'until_event_end'
      ? undefined
      : rules.expiry === 'none' ? null : rules.expiry === '7d' ? 7 : rules.expiry === '30d' ? 30
        : rules.expiry === 'custom' ? Math.ceil((Date.parse(rules.customExpiry) - Date.now()) / DAY_MS) : undefined;
  const isPureInherit = rules.policyMode === 'inherit' && rules.noticeMode === 'inherit' && rules.chatMode === 'inherit'
    && rules.realtime === null && !rules.cutoff
    && rules.accessMode === defaults.defaultAccessMode
    && (days === defaults.defaultExpiryDays || (link && rules.expiry === 'keep'));
  // Override markers drive the "inherit" (quiet) vs. "custom" (accent rail) section treatment.
  const accessCustom = rules.accessMode !== defaults.defaultAccessMode
    || !(days === defaults.defaultExpiryDays || (link && rules.expiry === 'keep'));
  const realtimeCustom = supportsStage8fControls && (rules.realtime !== null || rules.cutoff);
  const customCount = [realtimeCustom, rules.policyMode === 'custom', rules.noticeMode === 'custom',
    rules.chatMode === 'custom'].filter(Boolean).length;
  const overrideTone = (custom: boolean) => (custom ? 'custom' : 'inherit');
  return <div className="portal-page__override-section">
    <div className="portal-page__rule-group" data-group="basic">
    <PortalPolicyPresetBar key={scopeKind} scope={scope} profiles={context.teamProfiles} scopeKind={scopeKind}
      selectedId={preset?.profileId ?? null} loadedPreset={preset}
      mode={isPureInherit ? 'inherit' : 'custom'} accessMode={value.accessMode}
      expiryMode={presetExpiry.expiryMode} expiryExactAt={presetExpiry.expiryExactAt}
      defaultExpiryDays={context.supportsPortalV050Controls ? presetExpiry.defaultExpiryDays : days}
      supportsPortalV050Controls={context.supportsPortalV050Controls}
      policy={policyForSubmit(policy, context.supportsPriorityControls)} notice={notice} allowRealtimeImport={value.allowRealtimeImportOverride ?? defaults.allowRealtimeImport}
      cutoffLocked={rules.cutoff} defaultChatPermissions={grants}
      showProductQuickPresets={rules.policyMode === 'custom' ? rules.showProductQuickPresets : defaults.showProductQuickPresets}
      supportsProductQuickPresets={context.supportsProductQuickPresets}
      supportsStage8fControls={supportsStage8fControls} supportsStage8mControls={supportsStage8mControls}
      onSelect={select} onTrack={profile => {
        uploads.commit(profile?.notice.images);
        if (profile && isPureInherit) applyProfile(profile);
        setPreset(profile);
      }}
      onChange={context.onProfileChange} onRefresh={context.onRefresh} onBusyChange={onPresetBusyChange} disabled={busy} />
    {adaptedExpiryNote && <small className="portal-page__preset-note" role="status">{adaptedExpiryNote}</small>}
      <section className="portal-page__flat-section" data-override={overrideTone(accessCustom)}>
        <div className="portal-page__flat-section-head"><h3>{groupTitles.access}</h3></div>
        <AccessControl value={rules.accessMode} onChange={accessMode => patch({ accessMode })} idPrefix={id} disabled={busy} />
        <ExpiryControl disabled={busy} value={rules.expiry}
          onChange={expiry => { if (expiry !== rules.expiry) patch({ expiry, preservedPresetExpiry: null }); }}
          custom={rules.customExpiry}
          onCustomChange={customExpiry => patch({ customExpiry, preservedPresetExpiry: null })} includeKeep={Boolean(link)} idPrefix={id}
          defaultAnchorIso={context.eventEndsAt} eventStartDate={context.eventStartDate} eventEndDate={context.eventEndDate}
          keepLabel={link?.expiresAt && !isFuture(link.expiresAt) ? t('cplrKeepCurrentExpired') : t('cplrKeepCurrentExpiry')}
          keepHint={link?.expiresAt && !isFuture(link.expiresAt)
            ? t('cplrOriginalExpiredNote', { time: formatTime(link.expiresAt, locale) }) : undefined} />
        {rules.preservedPresetExpiry && (
          <small className="portal-page__hint" role="status">
            {rules.preservedPresetExpiry.mode === 'days'
              ? t('cplrPreservedRelativeDays', { days: rules.preservedPresetExpiry.days })
              : t('cplrPreservedUntilEnd')}
          </small>
        )}
      </section>
    </div>
    <div className="portal-page__rule-group" data-group="advanced" role="group" aria-labelledby={`${id}-advanced-title`}>
    <OverrideGroupHead id={`${id}-advanced-title`} customCount={customCount} />
    <div className="portal-page__flat-sections">
      {supportsStage8fControls && <section className="portal-page__flat-section" data-override={overrideTone(realtimeCustom)}>
        <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
        <div className="portal-page__realtime-row">
          <SegmentedControl<'inherit' | 'allow' | 'block'> aria-label={t('cpinRealtimePolicyAria')} size="sm" scene="crisp" disabled={busy}
            value={rules.realtime === null ? 'inherit' : rules.realtime ? 'allow' : 'block'}
            onValueChange={next => patch({ realtime: next === 'inherit' ? null : next === 'allow' })}>
            <SegmentedControlItem value="inherit">{t('cprFollowEventDefault')}</SegmentedControlItem>
            <SegmentedControlItem value="allow">{t('cpinAllowRealtimeOpt')}</SegmentedControlItem>
            <SegmentedControlItem value="block">{t('cpinPauseRealtimeOpt')}</SegmentedControlItem>
          </SegmentedControl>
          <label className="portal-page__switch-inline" data-checked={rules.cutoff || undefined}>{t('cplrLinkCutoffLabel')}<span className="portal-page__toggle">
            <input type="checkbox" checked={rules.cutoff} disabled={busy} onChange={e => patch({ cutoff: e.target.checked })} />
            <span className="portal-page__toggle-track" aria-hidden="true" /></span></label>
        </div>
        {defaults.cutoffLocked && <small className="portal-page__hint">{t('cpinEventCutoffActiveHint')}</small>}
      </section>}
      <section className="portal-page__flat-section" data-override={overrideTone(rules.policyMode === 'custom')}>
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.fields}</h3>
          <ModeControl label={t('cpinFieldSourceAria')} value={rules.policyMode} onChange={policyMode => patch({ policyMode })}
            customLabel={t('cprCustomShort')} disabled={busy} />
        </div>
        {rules.policyMode === 'inherit'
          ? <p className="portal-page__flat-summary">{summarizePortalFieldPolicy(defaults.fieldPolicy, context.eventPriorityMode, {
              showProductQuickPresets: defaults.showProductQuickPresets,
            })}</p>
          : <FieldPolicyEditor value={rules.policy} onChange={policy => patch({ policy })}
              showProductQuickPresets={rules.showProductQuickPresets}
              onShowProductQuickPresetsChange={next => patch({ showProductQuickPresets: next })}
              showProductQuickPresetsDisabled={!context.supportsProductQuickPresets}
              accessMode={rules.accessMode} idPrefix={id} disabled={busy} compact
              eventPriorityMode={context.eventPriorityMode}
              supportsPriorityControls={context.supportsPriorityControls} />}
      </section>
      <section className="portal-page__flat-section" data-override={overrideTone(rules.noticeMode === 'custom')}>
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.notice}</h3>
          <ModeControl label={t('cpinNoticeSourceAria')} value={rules.noticeMode} onChange={noticeMode => patch({ noticeMode })}
            customLabel={t('cprCustomShort')} disabled={busy} />
        </div>
        {rules.noticeMode === 'inherit'
          ? <label className="portal-page__switch-inline" htmlFor={`${id}-notice-inherit-enabled`}
              data-checked={defaults.notice.enabled || undefined}>
              <span className="portal-page__switch-text">
                <strong>{t('cpinNoticePopupLabel')}</strong>
                <small>{summarizeNoticeShort(defaults.notice, locale)}{t('cpinNoticeFollowDefaultNote')}</small>
              </span>
              <span className="portal-page__toggle">
                <input id={`${id}-notice-inherit-enabled`} type="checkbox" disabled={busy}
                  checked={defaults.notice.enabled}
                  onChange={event => {
                    const checked = event.currentTarget.checked;
                    setRules(prev => ({ ...prev, noticeMode: 'custom',
                      notice: { ...toNoticeInput(defaults.notice), enabled: checked } }));
                  }} />
                <span className="portal-page__toggle-track" aria-hidden="true" />
              </span>
            </label>
          : <NoticeEditor scope={scope} uploads={uploads} value={rules.notice}
              onChange={next => setRules(prev => ({ ...prev, notice: typeof next === 'function' ? next(prev.notice) : next }))}
              onUploadingChange={onUploadingChange} idPrefix={id} disabled={busy} compact />}
      </section>
      <section className="portal-page__flat-section" data-override={overrideTone(rules.chatMode === 'custom')}>
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.chat}</h3>
          <ModeControl label={t('cpinChatSourceAria')} value={rules.chatMode} onChange={chatMode => patch({ chatMode })}
            customLabel={t('cprCustomShort')} disabled={busy || !supportsStage8fControls} />
        </div>
        {rules.chatMode === 'inherit'
          ? <p className="portal-page__flat-summary">{summarizePortalChatPermissions(defaults.defaultChatPermissions, chatRooms)}</p>
          : <ChatRoomEditor chatRooms={chatRooms} grants={rules.grants}
              onChange={grants => patch({ grants })} disabled={busy || !supportsStage8fControls} />}
      </section>
    </div>
    </div>
  </div>;
}
