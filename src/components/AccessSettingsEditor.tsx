import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { TriangleAlert, Check, ClipboardList, Copy, Dices, Info, RefreshCw, ShieldCheck, Undo2, UserRound } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { loadAccessSettings, normalizeAccessPassphrase, saveAccessSettings,
  type AccessSettings, type AccessSettingsDraft, type AccessSettingsDraftCache, type JoinRole } from '../lib/access-passphrases.ts';
import { buildPassphraseInviteText, generateReadablePassphrase } from '../lib/access-passphrase-ux.ts';
import { teamRoleLabels } from '../lib/workspace-selection.ts';
import { Button } from '../ui/index.ts';
import { ClearInputButton, currentSiteUrl, InputShell, PassphraseByteBadge, PassphraseMeter, useCopyFeedback } from './access-passphrase-controls.tsx';

export type SettingsEditorProps = { client: SupabaseClient; userId: string; teamId: string; eventId: string | null;
  name: string; disabled: boolean; draftCache: AccessSettingsDraftCache; onBusyChange: (value: boolean) => void; onDraftChange: (value: boolean) => void; onSaved?: () => void };

export function ActivityCreationPassphraseField({ value, pending, disabled, onChange }: {
  value: string; pending: boolean; disabled: boolean; onChange: (value: string) => void;
}) {
  const inputId = useId(), hintId = useId();
  return <div className="access-field access-create-field">
    <div className="access-field-head">
      <label htmlFor={inputId}>活动合言葉（选填）</label>
      {!pending && <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={() => onChange(generateReadablePassphrase())}>
        <Dices size={14} aria-hidden="true" />随机生成</Button>}
    </div>
    <InputShell trailing={<>
      <PassphraseByteBadge value={value} />
      <ClearInputButton visible={Boolean(value) && !disabled} onClear={() => onChange('')} label="清空合言葉" />
    </>}>
      <input id={inputId} className="access-mono-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
        value={value} disabled={disabled} aria-describedby={hintId} onChange={event => onChange(event.currentTarget.value)}
        placeholder={pending ? '留空仅核对创建结果' : '至少 6 字节'} />
    </InputShell>
    <small id={hintId}>{pending ? '可重新输入合言葉后重试，也可以留空，查询上次是否已创建。'
      : '通过此合言葉可成为本场活动的成员。创建后可在活动页更换或停用。'}</small>
  </div>;
}

function statusLabel(settings?: AccessSettings) {
  if (!settings) return null;
  return settings.enabled ? `已启用 · ${teamRoleLabels[settings.joinRole]}` : '已停用';
}

export function AccessSettingsEditor({ client, userId, teamId, eventId, name, disabled, draftCache, onBusyChange, onDraftChange, onSaved, embedded = false }: SettingsEditorProps & { embedded?: boolean }) {
  const [settings, setSettings] = useState<AccessSettings>();
  const [latestSettings, setLatestSettings] = useState<AccessSettings>();
  const [enabled, setEnabled] = useState(false), [joinRole, setJoinRole] = useState<JoinRole>('member');
  const [passphrase, setPassphrase] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [reload, setReload] = useState(0);
  const running = useRef(false), generation = useRef(0), controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onBusyChange, onDraftChange, onSaved }); callbacks.current = { onBusyChange, onDraftChange, onSaved };
  const previousAttempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const latestDraft = useRef<AccessSettingsDraft | undefined>(undefined);
  const headingId = useId(), inputId = useId(), meterId = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();
  const target = eventId ? '活动' : '团队';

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
      callbacks.current.onSaved?.();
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
  const locked = disabled || busy || !settings;
  const saved = latestSettings ?? settings;
  const status = statusLabel(saved);
  const livePassphrase = latestSettings?.enabled ? latestSettings.passphrase : null;
  const inviteText = livePassphrase ? buildPassphraseInviteText({ scope: eventId ? 'event' : 'team', passphrase: livePassphrase,
    targetName: name, joinRoleLabel: teamRoleLabels[latestSettings?.joinRole ?? 'member'], siteUrl: currentSiteUrl() }) : '';
  const edit = (apply: () => void) => { apply(); setMessage(''); };

  return <section className={`access-settings-editor${embedded ? ' is-embedded' : ''}`} aria-labelledby={headingId}>
    <header className="access-editor-header">
      <div className="access-editor-titles">
        <span className="access-eyebrow">{eventId ? '活动加入设置' : '团队加入设置'}</span>
        <h3 id={headingId}>{name}</h3>
        <div className="access-editor-badges">
          {status && <span className="access-pill" data-tone={saved?.enabled ? 'ok' : 'muted'}>{status}</span>}
          {changed && <span className="access-pill" data-tone="warn">未保存</span>}
        </div>
      </div>
      <Button variant="ghost" size="icon" scene="crisp" aria-label="重新读取加入设置" title="重新读取" disabled={disabled || busy || loading}
        onClick={() => setReload(value => value + 1)}><RefreshCw size={15} aria-hidden="true" /></Button>
    </header>
    {loading ? <p className="access-muted" role="status">正在读取加入设置…</p> : <form onSubmit={save}>
      <label className="access-switch-row">
        <span className="access-switch-text"><strong>允许通过合言葉加入{target}</strong>
          <small>{eventId ? '通过活动合言葉仅加入本场活动。' : '加入团队后，可以浏览团队活动，在活动预览页确认加入。'}</small></span>
        <input type="checkbox" role="switch" className="access-switch-input" checked={enabled} disabled={locked}
          onChange={event => { const next = event.currentTarget.checked; edit(() => setEnabled(next)); }} />
        <span className="access-switch-track" aria-hidden="true"><span className="access-switch-thumb" /></span>
      </label>

      {enabled && latestSettings?.enabled && (livePassphrase
        ? <div className="access-current-code">
          <span className="access-current-label">当前生效合言葉</span>
          <code className="access-code-display" tabIndex={0} aria-label="当前生效合言葉">{livePassphrase}</code>
          <div className="access-code-actions">
            <Button variant="tonal" size="sm" scene="crisp" onClick={() => void copy('passphrase', livePassphrase)}>
              {copiedKey === 'passphrase' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedKey === 'passphrase' ? '已复制' : '复制合言葉'}</Button>
            <Button variant="secondary" size="sm" scene="crisp" onClick={() => void copy('invite', inviteText)}>
              {copiedKey === 'invite' ? <Check size={14} aria-hidden="true" /> : <ClipboardList size={14} aria-hidden="true" />}
              {copiedKey === 'invite' ? '已复制邀请文案' : '复制完整邀请文案'}</Button>
          </div>
          {copyError && <p className="access-inline-error" role="alert">{copyError}</p>}
        </div>
        : <p className="access-callout" data-tone="info"><Info size={15} aria-hidden="true" />
          <span>旧合言葉仍可使用。重新输入原合言葉或设置新的合言葉并保存后，即可在此查看并一键复制。</span></p>)}

      {enabled && <div className="access-field">
        <div className="access-field-head">
          <label htmlFor={inputId}>{settings?.enabled ? '更换合言葉' : '设置合言葉'}</label>
          <Button variant="ghost" size="sm" scene="crisp" disabled={locked}
            onClick={() => { setPassphrase(generateReadablePassphrase()); setMessage(''); setError(''); }}>
            <Dices size={14} aria-hidden="true" />随机生成</Button>
        </div>
        <InputShell trailing={<ClearInputButton visible={Boolean(passphrase)} disabled={locked} onClear={() => edit(() => setPassphrase(''))} label="清空合言葉" />}>
          <input id={inputId} className="access-mono-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
            value={passphrase} disabled={locked} aria-describedby={meterId}
            onChange={event => { const next = event.currentTarget.value; edit(() => setPassphrase(next)); }}
            placeholder={settings?.enabled ? '留空保留当前合言葉' : '至少 6 字节'} />
        </InputShell>
        <PassphraseMeter id={meterId} value={passphrase} />
        <small>英文数字通常每字 1 字节，日文通常每字 3 字节；最多 64 字、128 字节。区分大小写，全角字符会规范化。</small>
      </div>}

      <fieldset className="access-role-cards" disabled={locked}>
        <legend>加入角色</legend>
        {(['admin', 'member'] as const).map(role => {
          const checked = (joinRole === 'guest' ? 'member' : joinRole) === role;
          const Icon = role === 'admin' ? ShieldCheck : UserRound;
          return <label key={role} className="access-role-card" data-checked={checked || undefined}>
            <input type="radio" className="access-visually-hidden" name={`${headingId}-join-role`} checked={checked} onChange={() => edit(() => setJoinRole(role))} />
            <span className="access-role-icon" aria-hidden="true"><Icon size={16} /></span>
            <span className="access-role-text"><strong>{teamRoleLabels[role]}</strong>
              <small>{role === 'admin' ? eventId ? '管理本场活动。' : '管理团队及创建活动。' : '可以跑摊和自定义现场界面。'}</small></span>
            <span className="access-role-check" aria-hidden="true">{checked && <Check size={12} />}</span>
          </label>;
        })}
      </fieldset>
      <p className="access-muted">角色设置应用于之后加入的成员。</p>

      {newerSettings && latestSettings && <div className="access-banner-warn" role="status">
        <TriangleAlert size={16} aria-hidden="true" />
        <div><p>当前云端版本 {latestSettings.revision}：合言葉加入{latestSettings.enabled ? '已开启' : '已停用'}，加入角色为{teamRoleLabels[latestSettings.joinRole]}。你的输入仍以原版本校验，未自动覆盖。</p>
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || busy} onClick={() => { setSettings(latestSettings); previousAttempt.current = undefined; setError(''); setMessage('已保留输入，并按当前云端版本继续。请核对后保存。'); }}>核对后按当前版本继续</Button></div>
      </div>}

      <div className="access-editor-footer">
        <Button type="submit" variant="primary" scene="crisp" disabled={disabled || busy || !changed}>
          {busy ? <span className="access-spinner" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}{busy ? '正在保存…' : '保存设置'}</Button>
        <Button variant="ghost" scene="crisp" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />重新读取</Button>
        {changed && <Button variant="ghost" scene="crisp" disabled={disabled || busy || !latestSettings} onClick={() => {
          if (!latestSettings) return;
          draftCache.remove(userId, teamId, eventId); setSettings(latestSettings); setEnabled(latestSettings.enabled); setJoinRole(latestSettings.joinRole);
          setPassphrase(''); previousAttempt.current = undefined; setError(''); setMessage('已放弃此项未保存的修改。');
        }}><Undo2 size={14} aria-hidden="true" />放弃未保存修改</Button>}
      </div>
    </form>}
    {error && <p className="access-error" role="alert">{error}</p>}{message && <p className="access-message" role="status">{message}</p>}
    {!loading && !settings && <Button variant="secondary" scene="crisp" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>重试读取</Button>}
  </section>;
}
