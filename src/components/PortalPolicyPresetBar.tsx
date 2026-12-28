import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, Pencil, RotateCw, Save, Trash2, X } from 'lucide-react';
import { useTasksMessages } from '../i18n/tasks.ts';
import {
  CustomerPortalConflictError, deleteCustomerPortalProfile, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice,
  sameCustomerPortalChatPermissions, type CustomerPortalChatPermissionGrant, type CustomerPortalAccessMode,
  saveCustomerPortalProfile, type CustomerPortalFieldPolicy, type CustomerPortalNoticeInput, type CustomerPortalProfile,
  type CustomerPortalProfileExpiryMode, type CustomerPortalProfileScopeKind,
} from '../lib/customer-portal.ts';
import {
  sameCustomerPortalIntakeDefaults,
  type CustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeDefaults,
} from '../lib/customer-portal-intake-model.ts';
import { filterProfilesByScope } from '../lib/customer-portal-settings.ts';
import { operationId } from '../lib/id.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import { normalizeScopeValues, sameScopeValues } from './customer-portal-links/intake-scope.ts';

export type ProfileChange = (id: string, saved: CustomerPortalProfile | null) => void;
type Action = 'create' | 'rename' | 'delete' | 'update';

const MAX_PROFILES_PER_EVENT_SCOPE = 30;

function effectiveBaseExpiryMode(profile: CustomerPortalProfile): CustomerPortalProfileExpiryMode {
  return profile.expiryMode ?? (profile.defaultExpiryDays != null ? 'days' : 'never');
}

/** Compares two optional ISO timestamps by instant, tolerating equivalent offset/precision spellings. */
function sameInstant(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = left ?? null;
  const b = right ?? null;
  if (a === b) return true;
  if (a === null || b === null) return false;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return !Number.isNaN(ta) && ta === tb;
}

/** Legacy `inherit` rows behave like `follow_mother`; treat them as the same mode for diffing. */
function normalizeChildExpiryMode(mode: CustomerPortalIntakeChildExpiryMode | undefined): CustomerPortalIntakeChildExpiryMode {
  return !mode || mode === 'inherit' ? 'follow_mother' : mode;
}

/** Scope lists are stored as a non-empty normalized array, or `null` for "no restriction". */
function scopeValuesOrNull(values: readonly string[] | null | undefined): string[] | null {
  const normalized = normalizeScopeValues(values);
  return normalized.length > 0 ? normalized : null;
}

/** Builds the intake child-expiry payload while enforcing the save invariants for each mode. */
function intakeChildExpiryPayload(
  mode: CustomerPortalIntakeChildExpiryMode,
  offsetDays: number | undefined,
  days: number | null | undefined,
  exactAt: string | null | undefined,
) {
  if (mode === 'follow_mother' || mode === 'inherit') {
    return { intakeChildExpiryMode: mode, intakeChildExpiryOffsetDays: offsetDays ?? 0,
      intakeChildExpiryDays: null, intakeChildExpiryExactAt: null };
  }
  if (mode === 'custom') {
    return exactAt
      ? { intakeChildExpiryMode: mode, intakeChildExpiryOffsetDays: 0,
        intakeChildExpiryDays: null, intakeChildExpiryExactAt: exactAt }
      : { intakeChildExpiryMode: mode, intakeChildExpiryOffsetDays: 0,
        intakeChildExpiryDays: days && days > 0 ? days : null, intakeChildExpiryExactAt: null };
  }
  if (mode === 'days') {
    return { intakeChildExpiryMode: mode, intakeChildExpiryOffsetDays: 0,
      intakeChildExpiryDays: days ?? null, intakeChildExpiryExactAt: null };
  }
  return { intakeChildExpiryMode: mode, intakeChildExpiryOffsetDays: 0,
    intakeChildExpiryDays: null, intakeChildExpiryExactAt: null };
}

export function PortalPolicyPresetBar({ scope, profiles, selectedId, loadedPreset, mode, policy, notice,
  accessMode, defaultExpiryDays, defaultChatPermissions, supportsStage8mControls = false,
  allowRealtimeImport, cutoffLocked, supportsStage8fControls = false,
  showProductQuickPresets, supportsProductQuickPresets = false,
  intakeDefaults, supportsPublicIntake = false,
  scopeKind, expiryMode, expiryExactAt,
  intakeChildExpiryMode, intakeChildExpiryOffsetDays, intakeChildExpiryDays, intakeChildExpiryExactAt,
  intakeShowTeamName, intakeShowEventName, supportsPortalV050Controls = false,
  intakeAllowedEventDays, intakeAllowedHallIds, supportsIntakeScope = false,
  disabled, saveDisabledReason,
  onSelect, onTrack, onChange, onRefresh, onBusyChange }: {
  scope: TaskManagementScope;
  profiles: readonly CustomerPortalProfile[];
  selectedId: string | null;
  loadedPreset: CustomerPortalProfile | null;
  mode: 'event' | 'inherit' | 'custom';
  policy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
  accessMode?: CustomerPortalAccessMode;
  defaultExpiryDays?: number | null;
  defaultChatPermissions?: readonly CustomerPortalChatPermissionGrant[];
  supportsStage8mControls?: boolean;
  allowRealtimeImport?: boolean;
  cutoffLocked?: boolean;
  supportsStage8fControls?: boolean;
  showProductQuickPresets?: boolean;
  supportsProductQuickPresets?: boolean;
  intakeDefaults?: CustomerPortalIntakeDefaults;
  supportsPublicIntake?: boolean;
  scopeKind?: CustomerPortalProfileScopeKind;
  expiryMode?: CustomerPortalProfileExpiryMode;
  expiryExactAt?: string | null;
  intakeChildExpiryMode?: CustomerPortalIntakeChildExpiryMode;
  intakeChildExpiryOffsetDays?: number;
  intakeChildExpiryDays?: number | null;
  intakeChildExpiryExactAt?: string | null;
  intakeShowTeamName?: boolean;
  intakeShowEventName?: boolean;
  supportsPortalV050Controls?: boolean;
  intakeAllowedEventDays?: readonly string[] | null;
  intakeAllowedHallIds?: readonly string[] | null;
  supportsIntakeScope?: boolean;
  disabled: boolean;
  saveDisabledReason?: string;
  onSelect: (profile: CustomerPortalProfile | null, inherit: boolean) => void;
  onTrack: (profile: CustomerPortalProfile | null) => void;
  onChange: ProfileChange;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTasksMessages();
  // Strict tab isolation: only profiles of the current scope are selectable or counted.
  // Pre-v0.5.0 databases carry no scope column, so every legacy profile stays visible in every tab.
  const scopedProfiles = supportsPortalV050Controls && scopeKind ? filterProfilesByScope(profiles, scopeKind) : profiles;
  const isCrossEventProfile = (p: CustomerPortalProfile | null | undefined): boolean =>
    Boolean(p?.sourceEventId && p.sourceEventId.toLowerCase() !== scope.eventId.toLowerCase());
  const currentEventProfiles = scopedProfiles.filter(p => !isCrossEventProfile(p));
  const crossEventProfiles = scopedProfiles.filter(p => isCrossEventProfile(p));
  const selected = scopedProfiles.find(profile => profile.profileId === selectedId);
  // Keep the revision and metadata the editor loaded, even when the list refreshes.
  const base = selected && loadedPreset?.profileId === selected.profileId ? loadedPreset : null;
  // Profiles owned by another event are read-only here; they can only be cloned into this event.
  const selectedIsCrossEvent = isCrossEventProfile(base ?? selected);
  const resolvedExpiryMode = supportsPortalV050Controls && expiryMode !== undefined ? expiryMode : undefined;
  const expiryChanged = Boolean(base && (resolvedExpiryMode !== undefined
    ? resolvedExpiryMode !== effectiveBaseExpiryMode(base)
      || (resolvedExpiryMode === 'days' && (defaultExpiryDays ?? null) !== (base.defaultExpiryDays ?? null))
      || (resolvedExpiryMode === 'exact_datetime' && !sameInstant(expiryExactAt, base.expiryExactAt))
    : defaultExpiryDays !== undefined && defaultExpiryDays !== base.defaultExpiryDays));
  const tracksIntakeV050 = supportsPortalV050Controls && (scopeKind === 'public_intake'
    || intakeChildExpiryMode !== undefined || intakeShowTeamName !== undefined || intakeShowEventName !== undefined);
  const intakeV050Changed = Boolean(base && tracksIntakeV050 && (
    (intakeChildExpiryMode !== undefined && (
      normalizeChildExpiryMode(intakeChildExpiryMode) !== normalizeChildExpiryMode(base.intakeChildExpiryMode)
      || (intakeChildExpiryOffsetDays ?? 0) !== (base.intakeChildExpiryOffsetDays ?? 0)
      || (intakeChildExpiryDays ?? null) !== (base.intakeChildExpiryDays ?? null)
      || !sameInstant(intakeChildExpiryExactAt, base.intakeChildExpiryExactAt)
    ))
    || (intakeShowTeamName !== undefined && intakeShowTeamName !== (base.intakeShowTeamName ?? false))
    || (intakeShowEventName !== undefined && intakeShowEventName !== (base.intakeShowEventName ?? true))
  ));
  const stage8fChanged = Boolean(
    base && supportsStage8fControls && (
      (allowRealtimeImport !== undefined && allowRealtimeImport !== base.allowRealtimeImport)
      || (cutoffLocked !== undefined && cutoffLocked !== base.cutoffLocked)
    ),
  );
  const intakeChanged = Boolean(
    base && supportsPublicIntake && intakeDefaults !== undefined
      && !sameCustomerPortalIntakeDefaults(intakeDefaults, base.intakeDefaults),
  );
  const quickPresetsChanged = Boolean(
    base && supportsProductQuickPresets && showProductQuickPresets !== undefined
      && showProductQuickPresets !== base.showProductQuickPresets,
  );
  const intakeScopeChanged = Boolean(
    base && supportsIntakeScope && scopeKind === 'public_intake' && (
      !sameScopeValues(intakeAllowedEventDays, base.intakeAllowedEventDays)
      || !sameScopeValues(intakeAllowedHallIds, base.intakeAllowedHallIds)
    ),
  );
  const changed = base && (!sameCustomerPortalFieldPolicy(policy, base.fieldPolicy)
    || !sameCustomerPortalNotice(notice, base.notice) || stage8fChanged || intakeChanged || quickPresetsChanged
    || (accessMode !== undefined && accessMode !== base.accessMode)
    || expiryChanged || intakeV050Changed || intakeScopeChanged
    || (supportsStage8mControls && defaultChatPermissions !== undefined
      && !sameCustomerPortalChatPermissions(defaultChatPermissions, base.defaultChatPermissions)));
  const needsReload = selected && selected.revision !== base?.revision;
  const currentEventScopedCount = scopedProfiles.filter(p => !p.sourceEventId
    || p.sourceEventId.toLowerCase() === scope.eventId.toLowerCase()).length;
  const canCreate = currentEventScopedCount < MAX_PROFILES_PER_EVENT_SCOPE;
  const [drawer, setDrawer] = useState<{ action: Action; profile?: CustomerPortalProfile } | null>(null);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => { request.current?.abort(); onBusyChange(false); }, [onBusyChange]);
  // Switching scope tabs must not leave a rename/delete drawer pointing at the previous tab's profile.
  useEffect(() => {
    setDrawer(null);
    setMessage('');
    setError('');
  }, [scopeKind]);

  function select(profile: CustomerPortalProfile | null, inherit: boolean) {
    setDrawer(null);
    setMessage('');
    setError('');
    onSelect(profile, inherit);
  }

  function toggle(action: Action) {
    setMessage('');
    setError('');
    // `create` never carries a profile, so cloning a cross-event profile always yields a new row in this event.
    setDrawer(drawer?.action === action ? null : { action, profile: action === 'create' ? undefined : base ?? undefined });
    setName(action === 'rename' ? selected?.name ?? ''
      : action === 'create' && selectedIsCrossEvent ? base?.name ?? selected?.name ?? '' : '');
  }

  const saveDisabled = disabled || Boolean(saveDisabledReason);

  useEffect(() => {
    if (saveDisabledReason && drawer && (drawer.action === 'create' || drawer.action === 'update')) {
      setDrawer(null);
    }
  }, [saveDisabledReason, drawer]);

  async function save(action: Action, profile?: CustomerPortalProfile) {
    if (request.current || disabled || (action !== 'create' && !profile)) return;
    if ((action === 'create' || action === 'update') && saveDisabledReason) {
      setError(saveDisabledReason);
      return;
    }
    const title = (action === 'update' ? profile?.name ?? '' : name).trim();
    if (action !== 'delete' && (!title || [...title].length > 80)) {
      setError(t('ppbNameLengthError'));
      return;
    }
    if (action !== 'create' && isCrossEventProfile(profile)) {
      setError(t('ppbRemoteReadonlyError'));
      return;
    }
    const writing = action === 'create' || action === 'update';
    const validDays = (days: number | null | undefined): days is number =>
      days != null && Number.isInteger(days) && days >= 1 && days <= 365;
    if (writing && resolvedExpiryMode === 'days' && !validDays(defaultExpiryDays)) {
      setError(t('ppbExpiryDaysRangeError'));
      return;
    }
    if (writing && resolvedExpiryMode === undefined && defaultExpiryDays != null && !validDays(defaultExpiryDays)) {
      setError(t('ppbExpiryDaysOrForeverError'));
      return;
    }
    if (writing && resolvedExpiryMode === 'exact_datetime'
      && !(typeof expiryExactAt === 'string' && expiryExactAt && !Number.isNaN(Date.parse(expiryExactAt)))) {
      setError(t('ppbExactExpiryInvalidError'));
      return;
    }
    const renaming = action === 'rename' && profile;
    const grants = renaming ? profile.defaultChatPermissions : defaultChatPermissions ?? profile?.defaultChatPermissions;
    const resolvedScopeKind = renaming ? profile.scopeKind : scopeKind ?? profile?.scopeKind;
    const v050Expiry = !supportsPortalV050Controls ? {} : renaming ? {
      ...(profile.expiryMode !== undefined && { expiryMode: profile.expiryMode }),
      ...(profile.expiryExactAt !== undefined && { expiryExactAt: profile.expiryExactAt }),
    } : resolvedExpiryMode !== undefined ? {
      expiryMode: resolvedExpiryMode,
      defaultExpiryDays: resolvedExpiryMode === 'days' ? defaultExpiryDays ?? null : null,
      expiryExactAt: resolvedExpiryMode === 'exact_datetime' ? expiryExactAt ?? null : null,
    } : {};
    const childSource = renaming ? {
      mode: profile.intakeChildExpiryMode, offset: profile.intakeChildExpiryOffsetDays,
      days: profile.intakeChildExpiryDays, exactAt: profile.intakeChildExpiryExactAt,
      showTeam: profile.intakeShowTeamName, showEvent: profile.intakeShowEventName,
    } : {
      mode: intakeChildExpiryMode, offset: intakeChildExpiryOffsetDays,
      days: intakeChildExpiryDays, exactAt: intakeChildExpiryExactAt,
      showTeam: intakeShowTeamName, showEvent: intakeShowEventName,
    };
    const v050Intake = !supportsPortalV050Controls ? {} : {
      ...(childSource.mode !== undefined
        && intakeChildExpiryPayload(childSource.mode, childSource.offset, childSource.days, childSource.exactAt)),
      ...(childSource.showTeam !== undefined && { intakeShowTeamName: childSource.showTeam }),
      ...(childSource.showEvent !== undefined && { intakeShowEventName: childSource.showEvent }),
    };
    // Never send `label`: the save contract rejects it.
    const input = {
      ...(profile && { profileId: profile.profileId, expectedRevision: profile.revision }),
      name: title, description: profile?.description ?? '', isDefault: profile?.isDefault ?? false,
      accessMode: renaming ? profile.accessMode : accessMode ?? profile?.accessMode ?? 'editable',
      defaultExpiryDays: !renaming && defaultExpiryDays !== undefined ? defaultExpiryDays : profile?.defaultExpiryDays ?? null,
      ...(supportsPortalV050Controls && resolvedScopeKind !== undefined && { scopeKind: resolvedScopeKind }),
      ...v050Expiry,
      ...v050Intake,
      ...(supportsIntakeScope && resolvedScopeKind === 'public_intake' && (renaming ? {
        intakeAllowedEventDays: profile.intakeAllowedEventDays ?? null,
        intakeAllowedHallIds: profile.intakeAllowedHallIds ?? null,
      } : {
        intakeAllowedEventDays: scopeValuesOrNull(intakeAllowedEventDays),
        intakeAllowedHallIds: scopeValuesOrNull(intakeAllowedHallIds),
      })),
      ...(supportsStage8fControls && {
        allowRealtimeImport: renaming ? profile.allowRealtimeImport : allowRealtimeImport ?? profile?.allowRealtimeImport,
        cutoffLocked: renaming ? profile.cutoffLocked : cutoffLocked ?? profile?.cutoffLocked,
      }),
      ...(supportsProductQuickPresets && {
        showProductQuickPresets: renaming
          ? profile.showProductQuickPresets
          : showProductQuickPresets ?? profile?.showProductQuickPresets ?? true,
      }),
      ...(supportsStage8mControls && { defaultChatPermissions: (grants ?? [])
        .filter(({ permission }) => permission === 'read' || permission === 'write')
        .map(({ roomId, permission }) => ({ roomId, permission })) }),
      ...(supportsPublicIntake && {
        intakeDefaults: renaming ? profile.intakeDefaults : intakeDefaults ?? profile?.intakeDefaults,
      }),
      fieldPolicy: renaming ? profile.fieldPolicy : policy,
      notice: renaming ? profile.notice : notice,
    };
    const key = JSON.stringify([action, input]);
    if (attempt.current?.key !== key) attempt.current = { key, id: operationId() };
    const controller = new AbortController();
    request.current = controller;
    onBusyChange(true);
    setError('');
    setMessage('');
    try {
      if (action === 'delete' && profile) {
        await deleteCustomerPortalProfile(scope, { profileId: profile.profileId, expectedRevision: profile.revision },
          attempt.current.id, controller.signal);
        if (controller.signal.aborted) return;
        onChange(profile.profileId, null);
        onTrack(null);
        setMessage(t('ppbDeletedNotice', { name: profile.name }));
      } else {
        const saved = await saveCustomerPortalProfile(scope, input, attempt.current.id, controller.signal);
        if (controller.signal.aborted) return;
        onChange(saved.profileId, saved);
        onTrack(saved);
        setMessage(t('ppbSavedNotice', {
          action: action === 'create'
            ? t('ppbSavedActionCreate')
            : action === 'rename'
              ? t('ppbSavedActionRename')
              : t('ppbSavedActionUpdate'),
          name: saved.name,
        }));
      }
      setDrawer(null);
      attempt.current = null;
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        onRefresh();
        setDrawer(null);
      }
      setError(cause instanceof Error ? cause.message : t('ppbSaveError'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) onBusyChange(false);
    }
  }

  const fallback = mode === 'event' ? '' : mode === 'inherit' ? '__inherit__' : '__custom__';
  function iconBtn(label: string, Icon: typeof Save, click: () => void) {
    return <button type="button" className="portal-page__preset-icon" title={label} aria-label={label}
      disabled={disabled} onClick={click}><Icon size={14} aria-hidden="true" /></button>;
  }
  const statusChip = (() => {
    if (changed && base) return <span className="portal-page__preset-chip" data-tone="dirty">
      {selectedIsCrossEvent ? t('ppbDiffRemote', { name: base.name }) : t('ppbDiffLocal', { name: base.name })}
    </span>;
    if (base) return <span className="portal-page__preset-chip" data-tone="synced">
      {selectedIsCrossEvent ? t('ppbAppliedRemote', { name: base.name }) : t('ppbAppliedLocal', { name: base.name })}
    </span>;
    if (mode === 'inherit') return <span className="portal-page__preset-chip">{t('ppbUsingEventDefault')}</span>;
    if (mode === 'custom') return <span className="portal-page__preset-chip">{t('ppbCustomUnlinked')}</span>;
    return null;
  })();

  return <div className="portal-page__preset">
    <div className="portal-page__preset-head">
      <strong>{t('ppbHeading')}</strong>
      {statusChip}
    </div>
    <div className="portal-page__preset-bar">
      <select aria-label={t('ppbSelectAria')} disabled={disabled}
        value={selected ? 'profile:' + selected.profileId : fallback}
        onChange={event => {
          const choice = event.currentTarget.value;
          select(scopedProfiles.find(profile => 'profile:' + profile.profileId === choice) ?? null, choice === '__inherit__');
        }}>
        {mode === 'event' ? <option value="">{t('ppbOptChoosePreset')}</option> : <option value="__inherit__">{t('ppbOptUseEventDefault')}</option>}
        {(currentEventProfiles.length > 0 || crossEventProfiles.length === 0) && (
          <optgroup label={crossEventProfiles.length > 0 ? t('ppbOptGroupLocal') : t('ppbOptGroupApply')}>
            {currentEventProfiles.map(p => <option key={p.profileId} value={'profile:' + p.profileId}>{p.name}</option>)}
          </optgroup>
        )}
        {crossEventProfiles.length > 0 && <optgroup label={t('ppbOptGroupRemote')}>
          {crossEventProfiles.map(p => <option key={p.profileId} value={'profile:' + p.profileId}>
            {t('ppbRemotePresetOption', { name: p.name, event: p.sourceEventName || t('ppbRemoteEventFallback') })}
          </option>)}
        </optgroup>}
        {mode !== 'event' && <option value="__custom__">{t('ppbOptCustom')}</option>}
      </select>
      <div className="portal-page__preset-actions">
        {changed && base && !selectedIsCrossEvent && (
          <button type="button" className="portal-page__preset-text-btn" data-tone="primary"
            title={saveDisabledReason ?? t('ppbOverwriteTitle', { name: base.name })} disabled={saveDisabled}
            onClick={() => void save('update', base)}>
            <Save size={13} aria-hidden="true" />{t('ppbUpdateCurrentBtn')}
          </button>
        )}
        {canCreate && (
          <button type="button" className="portal-page__preset-text-btn"
            title={saveDisabledReason ?? (selectedIsCrossEvent
              ? t('ppbSaveAsLocalTitle') : t('ppbSaveAsNewTitle'))} disabled={saveDisabled}
            onClick={() => toggle('create')}>
            <BookmarkPlus size={13} aria-hidden="true" />{selectedIsCrossEvent ? t('ppbSaveAsLocalBtn') : t('ppbSaveAsBtn')}
          </button>
        )}
        {base && !selectedIsCrossEvent && iconBtn(t('ppbRenameTitle'), Pencil, () => toggle('rename'))}
        {base && !selectedIsCrossEvent && iconBtn(t('ppbDeleteTitle'), Trash2, () => toggle('delete'))}
      </div>
    </div>
    {saveDisabledReason && <small className="portal-page__preset-note">{saveDisabledReason}</small>}
    {needsReload && <div className="portal-page__preset-notice" role="status">
      <span>{base ? t('ppbNewerVersionAvailable', { name: selected?.name ?? '' }) : t('ppbLoadToEditHint')}</span>
      <button type="button" className="portal-page__preset-text-btn"
        disabled={disabled} onClick={() => select(selected, false)}>
        <RotateCw size={13} aria-hidden="true" />{t('ppbApplyLatestBtn')}
      </button>
    </div>}
    {drawer && <div className="portal-page__preset-drawer">
      {drawer.action === 'delete' ? <>
        <span>{t('ppbDeleteConfirmPrompt', { name: drawer.profile?.name ?? '' })}</span>
        <button type="button" disabled={disabled} onClick={() => void save('delete', drawer.profile)}>{t('commonConfirmDelete')}</button>
      </> : <>
        <input autoFocus aria-label={t('ppbNameInputAria')} placeholder={drawer.action === 'create' ? t('ppbNamePlaceholder') : t('ppbNewNamePlaceholder')}
          disabled={disabled} value={name} onChange={e => setName(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void save(drawer.action, drawer.action === 'create' ? undefined : drawer.profile);
            }
          }} />
        <button type="button" className="portal-page__preset-icon" title={t('ppbSaveNameAria')}
          aria-label={t('ppbSaveNameAria')} disabled={disabled || !name.trim()}
          onClick={() => void save(drawer.action, drawer.action === 'create' ? undefined : drawer.profile)}>
          <Check size={14} aria-hidden="true" />
        </button>
      </>}
      <button type="button" className="portal-page__preset-icon" title={t('commonCancel')}
        aria-label={t('commonCancel')} disabled={disabled}
        onClick={() => { setDrawer(null); setError(''); }}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>}
    {message && <small role="status">{message}</small>}
    {error && <small className="portal-page__error" role="alert">{error}</small>}
  </div>;
}
