import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, Pencil, RotateCw, Save, Trash2, X } from 'lucide-react';
import {
  CustomerPortalConflictError, deleteCustomerPortalProfile, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice,
  sameCustomerPortalChatPermissions, type CustomerPortalChatPermissionGrant, type CustomerPortalAccessMode,
  saveCustomerPortalProfile, type CustomerPortalFieldPolicy, type CustomerPortalNoticeInput, type CustomerPortalProfile,
} from '../lib/customer-portal.ts';
import {
  sameCustomerPortalIntakeDefaults,
  type CustomerPortalIntakeDefaults,
} from '../lib/customer-portal-intake-model.ts';
import { operationId } from '../lib/id.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';

export type ProfileChange = (id: string, saved: CustomerPortalProfile | null) => void;
type Action = 'create' | 'rename' | 'delete' | 'update';

export function PortalPolicyPresetBar({ scope, profiles, selectedId, loadedPreset, mode, policy, notice,
  accessMode, defaultExpiryDays, defaultChatPermissions, supportsStage8mControls = false,
  allowRealtimeImport, cutoffLocked, supportsStage8fControls = false,
  showProductQuickPresets, supportsProductQuickPresets = false,
  intakeDefaults, supportsPublicIntake = false, disabled, saveDisabledReason,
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
  disabled: boolean;
  saveDisabledReason?: string;
  onSelect: (profile: CustomerPortalProfile | null, inherit: boolean) => void;
  onTrack: (profile: CustomerPortalProfile | null) => void;
  onChange: ProfileChange;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const selected = profiles.find(profile => profile.profileId === selectedId);
  // Keep the revision and metadata the editor loaded, even when the list refreshes.
  const base = selected && loadedPreset?.profileId === selected.profileId ? loadedPreset : null;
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
  const changed = base && (!sameCustomerPortalFieldPolicy(policy, base.fieldPolicy)
    || !sameCustomerPortalNotice(notice, base.notice) || stage8fChanged || intakeChanged || quickPresetsChanged
    || (accessMode !== undefined && accessMode !== base.accessMode)
    || (defaultExpiryDays !== undefined && defaultExpiryDays !== base.defaultExpiryDays)
    || (supportsStage8mControls && defaultChatPermissions !== undefined
      && !sameCustomerPortalChatPermissions(defaultChatPermissions, base.defaultChatPermissions)));
  const needsReload = selected && selected.revision !== base?.revision;
  const canCreate = profiles.length < 30;
  const [drawer, setDrawer] = useState<{ action: Action; profile?: CustomerPortalProfile } | null>(null);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => { request.current?.abort(); onBusyChange(false); }, [onBusyChange]);

  function select(profile: CustomerPortalProfile | null, inherit: boolean) {
    setDrawer(null);
    setMessage('');
    setError('');
    onSelect(profile, inherit);
  }

  function toggle(action: Action) {
    setMessage('');
    setError('');
    setDrawer(drawer?.action === action ? null : { action, profile: base ?? undefined });
    setName(action === 'rename' ? selected?.name ?? '' : '');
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
      setError('请输入 1 至 80 个字符的设定档名称。');
      return;
    }
    if ((action === 'create' || action === 'update') && defaultExpiryDays != null
      && (!Number.isInteger(defaultExpiryDays) || defaultExpiryDays < 1 || defaultExpiryDays > 365)) {
      setError('设定档有效期须为 1 至 365 天，或选择不设期限。');
      return;
    }
    const renaming = action === 'rename' && profile;
    const grants = renaming ? profile.defaultChatPermissions : defaultChatPermissions ?? profile?.defaultChatPermissions;
    const input = {
      ...(profile && { profileId: profile.profileId, expectedRevision: profile.revision }),
      name: title, description: profile?.description ?? '', isDefault: profile?.isDefault ?? false,
      accessMode: renaming ? profile.accessMode : accessMode ?? profile?.accessMode ?? 'editable',
      defaultExpiryDays: !renaming && defaultExpiryDays !== undefined ? defaultExpiryDays : profile?.defaultExpiryDays ?? null,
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
        setMessage(`已删除设定档「${profile.name}」`);
      } else {
        const saved = await saveCustomerPortalProfile(scope, input, attempt.current.id, controller.signal);
        if (controller.signal.aborted) return;
        onChange(saved.profileId, saved);
        onTrack(saved);
        setMessage(`已${action === 'create' ? '新增' : action === 'rename' ? '重命名' : '更新'}设定档「${saved.name}」`);
      }
      setDrawer(null);
      attempt.current = null;
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        onRefresh();
        setDrawer(null);
      }
      setError(cause instanceof Error ? cause.message : '暂时无法保存设定档。');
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
    if (changed && base) return <span className="portal-page__preset-chip" data-tone="dirty">与「{base.name}」有差异</span>;
    if (base) return <span className="portal-page__preset-chip" data-tone="synced">已套用「{base.name}」</span>;
    if (mode === 'inherit') return <span className="portal-page__preset-chip">沿用活动默认规则</span>;
    if (mode === 'custom') return <span className="portal-page__preset-chip">自定义规则（未关联设定档）</span>;
    return null;
  })();

  return <div className="portal-page__preset">
    <div className="portal-page__preset-head">
      <strong>规则设定档</strong>
      {statusChip}
    </div>
    <div className="portal-page__preset-bar">
      <select aria-label="规则设定档来源" disabled={disabled}
        value={selected ? 'profile:' + selected.profileId : fallback}
        onChange={event => {
          const choice = event.currentTarget.value;
          select(profiles.find(profile => 'profile:' + profile.profileId === choice) ?? null, choice === '__inherit__');
        }}>
        {mode === 'event' ? <option value="">选择活动设定档套用…</option> : <option value="__inherit__">沿用活动默认</option>}
        <optgroup label="套用活动设定档">
          {profiles.map(p => <option key={p.profileId} value={'profile:' + p.profileId}>{p.name}</option>)}
        </optgroup>
        {mode !== 'event' && <option value="__custom__">自定义规则</option>}
      </select>
      <div className="portal-page__preset-actions">
        {changed && base && (
          <button type="button" className="portal-page__preset-text-btn" data-tone="primary"
            title={saveDisabledReason ?? `将当前设定覆盖更新「${base.name}」`} disabled={saveDisabled}
            onClick={() => void save('update', base)}>
            <Save size={13} aria-hidden="true" />更新当前设定档
          </button>
        )}
        {canCreate && (
          <button type="button" className="portal-page__preset-text-btn"
            title={saveDisabledReason ?? '以当前设定另存为新设定档'} disabled={saveDisabled}
            onClick={() => toggle('create')}>
            <BookmarkPlus size={13} aria-hidden="true" />另存为…
          </button>
        )}
        {base && iconBtn('重命名所选设定档', Pencil, () => toggle('rename'))}
        {base && iconBtn('删除所选设定档', Trash2, () => toggle('delete'))}
      </div>
    </div>
    {saveDisabledReason && <small className="portal-page__preset-note">{saveDisabledReason}</small>}
    {needsReload && <div className="portal-page__preset-notice" role="status">
      <span>{base ? `「${selected?.name}」已有新版本可套用` : '载入当前版本后可编辑设定档'}</span>
      <button type="button" className="portal-page__preset-text-btn"
        disabled={disabled} onClick={() => select(selected, false)}>
        <RotateCw size={13} aria-hidden="true" />套用最新版
      </button>
    </div>}
    {drawer && <div className="portal-page__preset-drawer">
      {drawer.action === 'delete' ? <>
        <span>删除设定档「{drawer.profile?.name}」？</span>
        <button type="button" disabled={disabled} onClick={() => void save('delete', drawer.profile)}>确认删除</button>
      </> : <>
        <input autoFocus aria-label="设定档名称" placeholder={drawer.action === 'create' ? '输入设定档名称…' : '新名称'}
          disabled={disabled} value={name} onChange={e => setName(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void save(drawer.action, drawer.action === 'create' ? undefined : drawer.profile);
            }
          }} />
        <button type="button" className="portal-page__preset-icon" title="保存设定档名称"
          aria-label="保存设定档名称" disabled={disabled || !name.trim()}
          onClick={() => void save(drawer.action, drawer.action === 'create' ? undefined : drawer.profile)}>
          <Check size={14} aria-hidden="true" />
        </button>
      </>}
      <button type="button" className="portal-page__preset-icon" title="取消"
        aria-label="取消" disabled={disabled}
        onClick={() => { setDrawer(null); setError(''); }}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>}
    {message && <small role="status">{message}</small>}
    {error && <small className="portal-page__error" role="alert">{error}</small>}
  </div>;
}
