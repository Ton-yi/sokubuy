import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, Check, KeyRound, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { createAccessSettingsDraftCache, joinByPassphrase, loadAccessSettings, loadMyAccessSpaces, normalizeAccessDisplayName, normalizeAccessPassphrase,
  saveAccessSettings, type AccessSettings, type AccessSettingsDraft, type AccessSettingsDraftCache, type MyAccessSpaces, type JoinRole } from '../lib/access-passphrases.ts';
import { eventRoleLabels, teamRoleLabels, type WorkspaceSelection } from '../lib/workspace-selection.ts';
import './access-passphrases.css';

export interface TeamEventAccessPanelProps {
  client: SupabaseClient;
  userId: string;
  teamId?: string;
  eventId?: string;
  disabled?: boolean;
  refreshKey?: number;
  onJoined: (selection: WorkspaceSelection) => void | Promise<void>;
  onSelect?: (selection: WorkspaceSelection) => void;
  onBusyChange?: (busy: boolean) => void;
  onDraftChange?: (dirty: boolean) => void;
  settingsDraftCache?: AccessSettingsDraftCache;
}
type SettingsEditorProps = { client: SupabaseClient; userId: string; teamId: string; eventId: string | null;
  name: string; disabled: boolean; draftCache: AccessSettingsDraftCache; onBusyChange: (value: boolean) => void; onDraftChange: (value: boolean) => void; onSaved: () => void };

function AccessSettingsEditor({ client, userId, teamId, eventId, name, disabled, draftCache, onBusyChange, onDraftChange, onSaved }: SettingsEditorProps) {
  const [settings, setSettings] = useState<AccessSettings>();
  const [latestSettings, setLatestSettings] = useState<AccessSettings>();
  const [enabled, setEnabled] = useState(false), [joinRole, setJoinRole] = useState<JoinRole>('member');
  const [passphrase, setPassphrase] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [reload, setReload] = useState(0);
  const running = useRef(false), generation = useRef(0), controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onBusyChange, onDraftChange, onSaved }); callbacks.current = { onBusyChange, onDraftChange, onSaved };
  const previousAttempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const latestDraft = useRef<AccessSettingsDraft | undefined>(undefined);
  const headingId = useId();

  useEffect(() => {
    const ticket = ++generation.current, request = new AbortController();
    controller.current?.abort(); controller.current = request; running.current = false;
    const cached = draftCache.read(userId, teamId, eventId);
    setLoading(true); setBusy(false); setError(''); setMessage(''); setSettings(cached?.settings); setLatestSettings(undefined);
    setEnabled(cached?.enabled ?? false); setJoinRole(cached?.joinRole ?? 'member'); setPassphrase(cached?.passphrase ?? ''); previousAttempt.current = cached?.attempt;
    callbacks.current.onBusyChange(false);
    void loadAccessSettings(client, userId, teamId, eventId, request.signal).then(next => {
      if (ticket !== generation.current || request.signal.aborted) return;
      const retained = draftCache.read(userId, teamId, eventId);
      setLatestSettings(next); setSettings(retained?.settings ?? next);
      setEnabled(retained?.enabled ?? next.enabled); setJoinRole(retained?.joinRole ?? next.joinRole); setPassphrase(retained?.passphrase ?? '');
      previousAttempt.current = retained?.attempt;
      if (retained && retained.settings.revision !== next.revision) setMessage('此项设置已有新版本，未提交输入仍保留。请先核对最新设置，再决定是否继续保存。');
    }).catch(cause => { if (ticket === generation.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : '加入设置暂时无法读取。'); })
      .finally(() => { if (ticket === generation.current && !request.signal.aborted) setLoading(false); });
    return () => { generation.current += 1; request.abort(); controller.current?.abort(); callbacks.current.onBusyChange(false); };
  }, [client, userId, teamId, eventId, reload, draftCache]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!settings || running.current || disabled) return;
    const ticket = generation.current, request = new AbortController();
    let normalized: string | null;
    try {
      normalized = enabled && passphrase.trim() ? normalizeAccessPassphrase(passphrase) : null;
      if (enabled && !settings.enabled && !normalized) throw new Error('首次启用或重新启用时，请设置新的合言葉。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '请填写有效的合言葉。'); return; }
    // This key remains only in memory. The same unknown request can be retried without persisting its secret.
    const key = JSON.stringify([enabled, normalized, joinRole, settings.revision]);
    const id = previousAttempt.current?.key === key ? previousAttempt.current.id : operationId();
    previousAttempt.current = { key, id };
    controller.current?.abort(); controller.current = request; running.current = true; setBusy(true); setError(''); setMessage(''); callbacks.current.onBusyChange(true);
    try {
      const next = await saveAccessSettings(client, userId, { teamId, eventId, expectedRevision: settings.revision,
        enabled, passphrase: normalized, joinRole, operationId: id }, request.signal);
      if (ticket !== generation.current || request.signal.aborted) return;
      draftCache.remove(userId, teamId, eventId);
      setSettings(next); setLatestSettings(current => current && current.revision > next.revision ? current : next);
      setEnabled(next.enabled); setJoinRole(next.joinRole); setPassphrase(''); previousAttempt.current = undefined;
      setMessage(next.enabled ? '加入设置已保存。' : '已停用合言葉加入。');
      callbacks.current.onSaved();
    } catch (cause) { if (ticket === generation.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : '保存结果尚未确认，请保留输入重试。'); }
    finally { if (ticket === generation.current && !request.signal.aborted) { running.current = false; setBusy(false); callbacks.current.onBusyChange(false); } }
  }

  const changed = Boolean(settings && (enabled !== settings.enabled || Boolean(passphrase) || joinRole !== settings.joinRole));
  latestDraft.current = settings ? { settings: { ...settings, passphrase: null }, enabled, joinRole, passphrase, ...(previousAttempt.current ? { attempt: previousAttempt.current } : {}) } : undefined;
  useEffect(() => {
    if (latestDraft.current) {
      if (changed) draftCache.write(userId, latestDraft.current);
      else draftCache.remove(userId, teamId, eventId);
    }
    callbacks.current.onDraftChange(changed);
    return () => callbacks.current.onDraftChange(false);
  }, [draftCache, userId, teamId, eventId, settings, enabled, joinRole, passphrase, busy, changed]);
  const newerSettings = Boolean(settings && latestSettings && settings.revision !== latestSettings.revision);
  return <section className="access-settings-editor" aria-labelledby={headingId}>
    <header><div><span className="access-eyebrow">{eventId ? '活动首选项' : '团队加入设置'}</span><h3 id={headingId}>{name}</h3></div><KeyRound size={18} aria-hidden="true" /></header>
    {loading ? <p className="access-muted" role="status">正在读取加入设置…</p> : <form onSubmit={save}>
      <label className="access-toggle"><input type="checkbox" checked={enabled} disabled={disabled || busy || !settings} onChange={event => { setEnabled(event.currentTarget.checked); setMessage(''); }} /><span>允许通过合言葉加入{eventId ? '活动' : '团队'}</span></label>
      {enabled && latestSettings?.enabled && (latestSettings.passphrase
        ? <label className="access-field"><span>当前合言葉</span><input type="text" readOnly autoComplete="off" spellCheck={false} value={latestSettings.passphrase}
          onFocus={event => event.currentTarget.select()} /></label>
        : <p className="access-muted">旧合言葉仍可使用。重新输入原合言葉并保存，即可回显。</p>)}
      {enabled && <label className="access-field"><span>{settings?.enabled ? '更换合言葉' : '设置合言葉'}</span><input type="text" autoComplete="off" spellCheck={false} value={passphrase} disabled={disabled || busy || !settings} maxLength={128} onChange={event => { setPassphrase(event.currentTarget.value); setMessage(''); }} placeholder={settings?.enabled ? '留空保留当前合言葉' : '至少 6 字节'} /><small>至少 6 字节（英文数字通常每字 1 字节，日文通常每字 3 字节），最多 64 字、128 字节。大小写有区别，全角字符会规范化。</small></label>}
      <fieldset className="access-join-role" disabled={disabled || busy || !settings}><legend>加入角色</legend>
        {(['admin', 'member', 'guest'] as const).map(role => <label key={role}>
          <input type="radio" name={`${headingId}-join-role`} checked={joinRole === role} onChange={() => { setJoinRole(role); setMessage(''); }} />
          <span><strong>{teamRoleLabels[role]}</strong><small>{role === 'admin'
            ? eventId ? '管理本场活动。' : '管理团队及其活动。'
            : role === 'member' ? '可以跑摊和自定义现场界面。' : '当前拥有与一般者相同的现场权限。'}</small></span>
        </label>)}
      </fieldset>
      <p className="access-muted">{eventId ? '通过活动合言葉仅加入本场活动。' : '通过团队合言葉加入后可访问该团队的所有活动。'}角色设置应用于之后加入的成员。</p>
      {newerSettings && latestSettings && <div className="access-message" role="status"><p>当前云端版本 {latestSettings.revision}：合言葉加入{latestSettings.enabled ? '已开启' : '已停用'}，加入角色为{teamRoleLabels[latestSettings.joinRole]}。你的输入仍以原版本校验，未自动覆盖。</p><button type="button" className="text-button" disabled={disabled || busy} onClick={() => { setSettings(latestSettings); previousAttempt.current = undefined; setError(''); setMessage('已保留输入，并按当前云端版本继续。请核对后保存。'); }}>核对后按当前版本继续</button></div>}
      <div className="access-actions"><button type="submit" className="secondary" disabled={disabled || busy || !changed}><Check size={15} />{busy ? '正在保存…' : '保存设置'}</button><button type="button" className="text-button" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />重新读取</button></div>
      {changed && <button type="button" className="text-button" disabled={disabled || busy || !latestSettings} onClick={() => {
        if (!latestSettings) return;
        draftCache.remove(userId, teamId, eventId); setSettings(latestSettings); setEnabled(latestSettings.enabled); setJoinRole(latestSettings.joinRole);
        setPassphrase(''); previousAttempt.current = undefined; setError(''); setMessage('已放弃此项未保存的修改。');
      }}>放弃此项未保存修改</button>}
    </form>}
    {error && <p className="access-error" role="alert">{error}</p>}{message && <p className="access-message" role="status">{message}</p>}
    {!loading && !settings && <button type="button" className="secondary" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>重试读取</button>}
  </section>;
}

export function TeamEventAccessPanel({ client, userId, teamId, eventId, disabled = false, refreshKey = 0, onJoined, onSelect, onBusyChange, onDraftChange, settingsDraftCache }: TeamEventAccessPanelProps) {
  const fallbackDraftCache = useMemo(createAccessSettingsDraftCache, [client, userId]);
  const draftCache = settingsDraftCache ?? fallbackDraftCache;
  const [, setDraftRevision] = useState(0);
  const [spaces, setSpaces] = useState<MyAccessSpaces>(), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [joinKind, setJoinKind] = useState<'team' | 'event'>('team'), [passphrase, setPassphrase] = useState(''), [displayName, setDisplayName] = useState('');
  const [joining, setJoining] = useState(false), [teamBusy, setTeamBusy] = useState(false), [eventBusy, setEventBusy] = useState(false);
  const [teamDirty, setTeamDirty] = useState(false), [eventDirty, setEventDirty] = useState(false);
  const generation = useRef(0), running = useRef(false), mutation = useRef<AbortController | null>(null);
  const previousJoin = useRef<{ key: string; id: string } | undefined>(undefined);
  const callbacks = useRef({ onJoined, onSelect, onBusyChange, onDraftChange }); callbacks.current = { onJoined, onSelect, onBusyChange, onDraftChange };
  const onTeamBusy = useCallback((value: boolean) => setTeamBusy(value), []), onEventBusy = useCallback((value: boolean) => setEventBusy(value), []);
  const onTeamDraft = useCallback((value: boolean) => { setTeamDirty(value); setDraftRevision(value => value + 1); }, []),
    onEventDraft = useCallback((value: boolean) => { setEventDirty(value); setDraftRevision(value => value + 1); }, []);
  const listId = useId(), joinId = useId();
  const busy = joining || teamBusy || eventBusy;
  const dirty = Boolean(passphrase || displayName || teamDirty || eventDirty || draftCache.hasDrafts(userId));
  useEffect(() => () => fallbackDraftCache.clear(), [fallbackDraftCache]);
  useEffect(() => { callbacks.current.onBusyChange?.(busy); return () => callbacks.current.onBusyChange?.(false); }, [busy]);
  useEffect(() => { callbacks.current.onDraftChange?.(dirty); return () => callbacks.current.onDraftChange?.(false); }, [dirty]);
  useEffect(() => {
    const ticket = ++generation.current, request = new AbortController();
    mutation.current?.abort(); running.current = false; setJoining(false); setTeamBusy(false); setEventBusy(false); setTeamDirty(false); setEventDirty(false);
    setPassphrase(''); setDisplayName(''); previousJoin.current = undefined; setMessage(''); setError('');
    return () => { generation.current += 1; request.abort(); mutation.current?.abort(); callbacks.current.onBusyChange?.(false); callbacks.current.onDraftChange?.(false); };
  }, [client, userId]);
  useEffect(() => {
    const request = new AbortController(), ticket = generation.current;
    setLoading(true); setError('');
    void loadMyAccessSpaces(client, userId, request.signal).then(value => {
      if (ticket === generation.current && !request.signal.aborted) setSpaces(value);
    }).catch(cause => { if (ticket === generation.current && !request.signal.aborted) { setSpaces(undefined); setError(cause instanceof Error ? cause.message : '团队与活动暂时无法读取。'); } })
      .finally(() => { if (ticket === generation.current && !request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [client, userId, reload, refreshKey]);

  async function join(event: React.FormEvent) {
    event.preventDefault(); if (disabled || busy || running.current) return;
    let normalized: string, name: string;
    try { normalized = normalizeAccessPassphrase(passphrase); name = normalizeAccessDisplayName(displayName); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请核对输入。'); return; }
    const ticket = generation.current, request = new AbortController(), selectedKind = joinKind;
    const key = JSON.stringify([selectedKind, normalized, name]);
    const id = previousJoin.current?.key === key ? previousJoin.current.id : operationId(); previousJoin.current = { key, id };
    mutation.current?.abort(); mutation.current = request; running.current = true; setJoining(true); setError(''); setMessage('');
    try {
      const result = await joinByPassphrase(client, userId, { kind: selectedKind, passphrase: normalized, displayName: name, operationId: id }, request.signal);
      if (ticket !== generation.current || request.signal.aborted) return;
      if (!result.ok) { previousJoin.current = undefined; setError(result.reason === 'rate_limited' ? `尝试次数较多，请${result.retryAfterSeconds ? ` ${result.retryAfterSeconds} 秒后` : '稍后'}再试。` : '暂时无法通过该合言葉加入。请核对内容，或联系管理者。'); return; }
      setPassphrase(''); setDisplayName(''); previousJoin.current = undefined;
      setMessage(`${result.duplicate ? '已确认参与' : '已加入'}${result.eventName ?? result.teamName}${result.membershipKind === 'event_guest' ? '（仅此活动）' : ''}。`);
      setReload(value => value + 1);
      try { await callbacks.current.onJoined({ teamId: result.teamId, eventId: result.eventId }); }
      catch { if (ticket === generation.current && !request.signal.aborted) setError('加入已成功，当前工作区暂时未刷新。请重新读取参与清单。'); }
    } catch (cause) { if (ticket === generation.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : '加入结果尚未确认，请保留输入重试。'); }
    finally { if (ticket === generation.current && !request.signal.aborted) { running.current = false; setJoining(false); } }
  }

  const selectedTeam = spaces?.teams.find(row => row.id === teamId);
  const selectedEvent = spaces?.events.find(row => row.id === eventId && (!teamId || row.teamId === teamId));
  return <section className="access-panel" aria-labelledby={listId}>
    <header className="access-panel-heading"><div><span className="access-eyebrow">个人工作区</span><h2 id={listId}><Users size={20} />我的团队与活动</h2></div><button type="button" className="text-button" disabled={disabled || busy || loading} onClick={() => setReload(value => value + 1)}><RefreshCw size={15} />刷新</button></header>
    {loading && <p className="access-muted" role="status">正在读取参与清单…</p>}
    {spaces && <div className="access-space-groups">{[true, false].map(isMine => <section key={String(isMine)} className="access-space-group"><h3>{isMine ? '我管理的' : '我参与的'}</h3><div className="access-space-columns">
      <div><h4>团队</h4>{spaces.teams.filter(row => row.isMine === isMine).length ? <ul>{spaces.teams.filter(row => row.isMine === isMine).map(row => <li key={row.id}><button type="button" className="access-space-button" disabled={disabled || busy || !onSelect} aria-current={row.id === teamId && !eventId ? 'true' : undefined} onClick={() => callbacks.current.onSelect?.({ teamId: row.id, eventId: null })}><span>{row.name}<small>{teamRoleLabels[row.role]}</small></span><ArrowRight size={15} /></button></li>)}</ul> : <p className="access-muted">暂无团队</p>}</div>
      <div><h4>活动</h4>{spaces.events.filter(row => row.isMine === isMine).length ? <ul>{spaces.events.filter(row => row.isMine === isMine).map(row => <li key={row.id}><button type="button" className="access-space-button" disabled={disabled || busy || !onSelect} aria-current={row.id === eventId ? 'true' : undefined} onClick={() => callbacks.current.onSelect?.({ teamId: row.teamId, eventId: row.id })}><span>{row.name}<small>{row.teamName} · {row.isGuest ? `${eventRoleLabels[row.role]} · 仅此活动` : teamRoleLabels[row.teamRole]}</small></span><ArrowRight size={15} /></button></li>)}</ul> : <p className="access-muted">暂无活动</p>}</div>
    </div></section>)}</div>}
    <section className="access-join" aria-labelledby={joinId}><header><h3 id={joinId}><KeyRound size={17} />通过合言葉加入</h3></header><form onSubmit={join}>
      <div className="access-kind-switch" role="group" aria-label="加入对象"><button type="button" aria-pressed={joinKind === 'team'} disabled={disabled || busy} onClick={() => { setJoinKind('team'); setError(''); }}>团队</button><button type="button" aria-pressed={joinKind === 'event'} disabled={disabled || busy} onClick={() => { setJoinKind('event'); setError(''); }}>活动</button></div>
      <div className="access-join-fields"><label className="access-field"><span>加入时使用的显示名</span><input autoComplete="nickname" maxLength={160} value={displayName} disabled={disabled || busy} onChange={event => setDisplayName(event.currentTarget.value)} /></label><label className="access-field"><span>{joinKind === 'team' ? '团队合言葉' : '活动合言葉'}</span><input type="text" autoComplete="off" spellCheck={false} maxLength={128} value={passphrase} disabled={disabled || busy} onChange={event => setPassphrase(event.currentTarget.value)} placeholder="请输入管理者提供的合言葉（至少 6 字节）" /></label><button type="submit" className="primary" disabled={disabled || busy || !passphrase.trim() || !displayName.trim()}>{joining ? '正在加入…' : `加入${joinKind === 'team' ? '团队' : '活动'}`}</button></div>
      <div className="access-actions">{(passphrase || displayName) && <button type="button" className="text-button" disabled={disabled || busy} onClick={() => { setPassphrase(''); setDisplayName(''); previousJoin.current = undefined; setError(''); }}>清空加入输入</button>}</div>
      <p className="access-muted">{joinKind === 'team' ? '加入团队后可访问该团队的所有活动，已有的单独活动身份会合并到团队身份。' : '只加入对应活动。角色由合言葉的设置决定。'}</p>
    </form></section>
    {error && <p className="access-error" role="alert">{error}</p>}{message && <p className="access-message" role="status">{message}</p>}
    {!loading && !spaces && <button type="button" className="secondary" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>重新读取参与清单</button>}
    {(selectedTeam?.canManage || selectedEvent?.canManage) && <div className="access-settings"><h3><ShieldCheck size={17} />当前选择的加入设置</h3><div className="access-settings-grid">
      {selectedTeam?.canManage && <AccessSettingsEditor key={`team:${userId}:${selectedTeam.id}`} client={client} userId={userId} teamId={selectedTeam.id} eventId={null} name={selectedTeam.name} disabled={disabled || joining || eventBusy} draftCache={draftCache} onBusyChange={onTeamBusy} onDraftChange={onTeamDraft} onSaved={() => setReload(value => value + 1)} />}
      {selectedEvent?.canManage && <AccessSettingsEditor key={`event:${userId}:${selectedEvent.id}`} client={client} userId={userId} teamId={selectedEvent.teamId} eventId={selectedEvent.id} name={selectedEvent.name} disabled={disabled || joining || teamBusy} draftCache={draftCache} onBusyChange={onEventBusy} onDraftChange={onEventDraft} onSaved={() => setReload(value => value + 1)} />}
    </div></div>}
  </section>;
}

export default TeamEventAccessPanel;
