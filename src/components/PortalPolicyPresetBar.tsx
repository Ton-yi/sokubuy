import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, Pencil, RotateCw, Save, Trash2, X } from 'lucide-react';
import {
  CustomerPortalConflictError, deleteCustomerPortalProfile, sameCustomerPortalFieldPolicy, sameCustomerPortalNotice,
  saveCustomerPortalProfile, type CustomerPortalFieldPolicy, type CustomerPortalNoticeInput, type CustomerPortalProfile,
} from '../lib/customer-portal.ts';
import { operationId } from '../lib/id.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';

export type ProfileChange = (id: string, saved: CustomerPortalProfile | null) => void;
type Action = 'create' | 'rename' | 'delete' | 'update';

export function PortalPolicyPresetBar({ scope, profiles, selectedId, loadedPreset, mode, policy, notice, disabled,
  onSelect, onTrack, onChange, onRefresh, onBusyChange }: {
  scope: TaskManagementScope;
  profiles: readonly CustomerPortalProfile[];
  selectedId: string | null;
  loadedPreset: CustomerPortalProfile | null;
  mode: 'event' | 'inherit' | 'custom';
  policy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
  disabled: boolean;
  onSelect: (profile: CustomerPortalProfile | null, inherit: boolean) => void;
  onTrack: (profile: CustomerPortalProfile | null) => void;
  onChange: ProfileChange;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const selected = profiles.find(profile => profile.profileId === selectedId);
  // Keep the revision and metadata the editor loaded, even when the list refreshes.
  const base = selected && loadedPreset?.profileId === selected.profileId ? loadedPreset : null;
  const changed = base && (!sameCustomerPortalFieldPolicy(policy, base.fieldPolicy)
    || !sameCustomerPortalNotice(notice, base.notice));
  const needsReload = selected && selected.revision !== base?.revision;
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

  async function save(action: Action, profile?: CustomerPortalProfile) {
    if (request.current || disabled || (action !== 'create' && !profile)) return;
    const title = (action === 'update' ? profile?.name ?? '' : name).trim();
    if (action !== 'delete' && (!title || [...title].length > 80)) {
      setError('请输入 1 至 80 个字符的设定档名称。');
      return;
    }
    const input = {
      ...(profile && { profileId: profile.profileId, expectedRevision: profile.revision }),
      name: title, description: profile?.description ?? '', isDefault: profile?.isDefault ?? false,
      accessMode: profile?.accessMode ?? 'editable', defaultExpiryDays: profile?.defaultExpiryDays ?? null,
      fieldPolicy: action === 'rename' && profile ? profile.fieldPolicy : policy,
      notice: action === 'rename' && profile ? profile.notice : notice,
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
  function icon(label: string, Icon: typeof Save, inactive: boolean, click: () => void) {
    return <button type="button" className="portal-page__preset-icon" title={label} aria-label={label}
      disabled={disabled || inactive} onClick={click}><Icon size={15} aria-hidden="true" /></button>;
  }
  return <div className="portal-page__preset">
    <strong>字段规则与告知说明</strong>
    <div className="portal-page__preset-bar">
      <select aria-label="字段规则与告知说明来源" disabled={disabled}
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
      {icon('以当前设定另存为新设定档', BookmarkPlus, profiles.length >= 30, () => toggle('create'))}
      {icon('以当前设定覆盖更新所选设定档', Save, !changed, () => void save('update', base ?? undefined))}
      {icon('重命名所选设定档', Pencil, !base, () => toggle('rename'))}
      {icon('删除所选设定档', Trash2, !base, () => toggle('delete'))}
      {changed && <small className="portal-page__hint">已修改</small>}
      {needsReload && <>
        <small className="portal-page__hint" role="status">
          {base ? '设定档已有新版本' : '载入当前版本后可编辑设定档'}
        </small>
        {icon('重新套用最新设定档到表单', RotateCw, false, () => select(selected, false))}
      </>}
    </div>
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
        {icon('保存设定档名称', Check, !name.trim(), () => void save(drawer.action, drawer.action === 'create' ? undefined : drawer.profile))}
      </>}
      {icon('取消', X, false, () => { setDrawer(null); setError(''); })}
    </div>}
    {message && <small role="status">{message}</small>}
    {error && <small className="portal-page__error" role="alert">{error}</small>}
  </div>;
}
