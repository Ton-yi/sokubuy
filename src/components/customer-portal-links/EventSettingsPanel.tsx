import type { EventPriorityMode } from '../../domain/priority.ts';
import { useId, useState, useMemo, useRef, useEffect, useCallback, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { type CustomerPortalEventSettings, type CustomerPortalProfile, type CustomerPortalAccessMode, type CustomerPortalFieldPolicy, type CustomerPortalNoticeInput, sameCustomerPortalChatPermissions, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice, updateCustomerPortalEventSettings, CustomerPortalConflictError } from '../../lib/customer-portal.ts';
import { expiryDaysToState, type ExpiryDaysChoice, type EventSettingsPreservedPresetExpiry, type EventSettingsPendingExpiryConfirmation, profileExpiryMatchesEventSettings, tryResolveExpiryDays, sanitizeCrossEventNoticeImages, resolveEventSettingsProfileExpiry, eventSettingsExpiryConfirmationError, resolveExpiryDays } from '../../lib/customer-portal-settings.ts';
import { type ProfileChange, PortalPolicyPresetBar } from '../PortalPolicyPresetBar.tsx';
import { IntakeDefaultsEditor } from '../CustomerPortalIntakeManager.tsx';
import { type CustomerPortalIntakeDefaults, normalizeIntakeDefaults, sameCustomerPortalIntakeDefaults, validateIntakeDefaultsInput } from '../../lib/customer-portal-intake-model.ts';
import { operationId } from '../../lib/id.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { Button } from '../../ui/index.ts';
import { cloneFieldPolicy, toNoticeInput, normalizeNoticeInput, errorMessage, validateNoticeInput, isTerminalManagerRejection, formatTime } from './model.ts';
import { AccessControl, DefaultExpiryDaysControl } from './controls.tsx';
import { policyForSubmit, FieldPolicyEditor } from './FieldPolicyEditor.tsx';
import { useDraftNoticeImages, NoticeEditor } from './NoticeEditor.tsx';
import { type RuleContext, activeGrants, groupTitles, daysSummary, ChatRoomEditor } from './rule-model.tsx';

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
  const id = useId();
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
      setError(errorMessage(cause, '请核对默认有效期天数。'));
      return;
    }

    const noticeErr = validateNoticeInput(normalizedNotice);
    if (noticeErr) {
      setError(noticeErr);
      return;
    }

    let validatedIntake: CustomerPortalIntakeDefaults | undefined;
    if (supportsPublicIntake) {
      const checked = validateIntakeDefaultsInput(intakeDefaults);
      if (!checked.ok) {
        setError(checked.error);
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
        setError('活动默认规则刚刚已被其他成员更新，已为你刷新最新配置，请核对后重新保存。');
      } else {
        setError(errorMessage(cause, '暂时无法保存活动默认规则，请稍后重试。'));
      }
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <form className="portal-page__settings-card portal-page__form" onSubmit={submit} noValidate>
      <div className="portal-page__settings-head">
        <div className="portal-page__settings-head-lead">
          <div className="portal-page__settings-title-row">
            <h2>本活动默认分享规则</h2>
            <span className="portal-page__badge" data-tone={baseSettings.configured ? 'accent' : 'neutral'}>
              {baseSettings.configured ? '已配置' : '使用系统默认'}
            </span>
            {sourceProfileName && (
              <span className="portal-page__badge" data-tone={sourceProfileArchived ? 'neutral' : 'info'}>
                来源设定档：{sourceProfileName}
                {sourceProfileArchived ? '（已归档）' : ''}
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
                解除来源关联
              </Button>
            )}
          </div>
          <p className="portal-page__hint">
            新链接将使用这里的存取模式与有效期。跟随活动默认的字段、告知、即时直通和聊天室授权会随活动规则更新。
            {baseSettings.updatedAt ? ` 最近保存于 ${formatTime(baseSettings.updatedAt)}。` : ''}
          </p>
        </div>

      </div>

      {serverDrifted && isDirty && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>
            本活动默认规则刚刚在其他页面更新至 v{eventSettings.revision}，你的未保存修改仍保留在下方。
          </span>
          <div className="portal-page__banner-actions">
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => syncFromSettings(eventSettings)}
            >
              载入最新规则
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
              保留我的修改并覆盖保存
            </Button>
          </div>
        </div>
      )}

      <div className="portal-page__settings-body">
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
        <div className="portal-page__settings-groups">
          <section className="portal-page__flat-section" data-group="basic">
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.access}</h3>
              <span className="portal-page__flat-section-kicker">新链接默认值</span>
            </div>
            <div className="portal-page__access-fields">
              <AccessControl
                value={accessMode}
                onChange={setAccessMode}
                idPrefix={`${id}-event`}
                label="默认客户权限"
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
                  所选设定档「{pendingExpiryConfirmation.profileName}」的有效期为
                  {pendingExpiryConfirmation.mode === 'exact_datetime'
                    ? (pendingExpiryConfirmation.targetAt
                      ? `「指定具体日期时间（${formatTime(pendingExpiryConfirmation.targetAt)}${pendingExpiryConfirmation.adaptedToEventEnd ? '，已适配为本活动结束时间' : ''}）」`
                      : '「指定具体日期时间」')
                    : (pendingExpiryConfirmation.targetAt
                      ? `「直到活动结束（${formatTime(pendingExpiryConfirmation.targetAt)}）」`
                      : '「直到活动结束」')}
                  ，但活动默认规则仅支持按相对天数或不设期限保存。为避免新链接失去截止时间，未改为「不设期限」；请确认或调整上方「默认有效期」后再保存。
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
                      按约 {pendingExpiryConfirmation.suggestedDays} 天填入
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
                      维持当前默认（{daysSummary(resolvedDays)}）
                    </Button>
                  )}
                </div>
              </div>
            )}
          </section>
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
            {supportsStage8fControls ? (
              <div className="portal-page__inline-switches" role="group" aria-label="即时直通与截单控制">
                <label
                  className="portal-page__policy-row portal-page__policy-row--switch"
                  htmlFor={`${id}-allow-realtime-import`}
                  data-checked={allowRealtimeImport || undefined}
                >
                  <span className="portal-page__policy-row-text">
                    <strong>活动进行中允许即时直通</strong>
                    <small>开启后，活动进行中客户修改未购买／未结算需求将即时同步至跑摊现场；关闭后进入活动期自动锁单防呆。</small>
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
                    <strong>整场截单锁定</strong>
                    <small>开启后，本活动全部客户分享链接将暂时锁定禁止修改需求（不影响只读查看与聊天授权）。</small>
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
            ) : <small className="portal-page__hint">当前服务版本尚未开放即时直通与截单设置。</small>}
          </section>
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.fields}</h3></div>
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
          </section>
          <div className="portal-page__settings-secondary">
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>{groupTitles.notice}</h3></div>
              <NoticeEditor scope={scope} uploads={uploads} onUploadingChange={setUploading}
                value={notice}
                onChange={setNotice}
                version={baseSettings.notice.version}
                idPrefix={`${id}-event-notice`}
                disabled={busy}
              />
            </section>
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>{groupTitles.chat}</h3></div>
              {!supportsStage8mControls && <small className="portal-page__hint">当前版本仅支持在单条链接中调整聊天室授权。</small>}
              <ChatRoomEditor chatRooms={chatRooms} grants={defaultChatGrantList} onChange={setChatGrants}
                disabled={busy || !supportsStage8mControls} />
            </section>
          </div>
          {supportsPublicIntake && (
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>公开招单默认配置（人数上限与 Passcode）</h3></div>
              <IntakeDefaultsEditor
                value={intakeDefaults}
                onChange={setIntakeDefaults}
                disabled={busy}
                compact
              />
            </section>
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
            <span className="portal-page__dirty-dot">有尚未保存的更改</span>
          ) : (
            <span className="portal-page__hint">
              {baseSettings.configured ? '已与服务端配置同步' : '当前为系统默认配置，可保存为本活动规则'}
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
              放弃更改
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
            保存活动默认规则
          </Button>
        </div>
      </div>
    </form>
  );
}
