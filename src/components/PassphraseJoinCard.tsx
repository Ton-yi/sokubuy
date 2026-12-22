import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, CalendarRange, ChevronDown, ClipboardPaste, KeyRound, LogIn, RotateCcw, Timer, UserRound, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import {
  AccessPassphraseError,
  joinByPassphrase,
  joinByScopedPassphrase,
  normalizeAccessDisplayName,
  normalizeAccessPassphrase,
} from '../lib/access-passphrases.ts';
import { joinEventDay } from '../lib/event-day-access.ts';
import {
  watchJoinDeadline, inspectEventDayCodeInput, inspectPassphraseInput, isJoinDraftDirty, passphraseJoinRoleLabels, resolveDefaultJoinDisplayName,
} from '../lib/access-passphrase-ux.ts';
import type { WorkspaceSelection } from '../lib/workspace-selection.ts';
import { Button, Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '../ui/index.ts';
import { ClearInputButton, InputShell, PassphraseMeter } from './access-passphrase-controls.tsx';
import './passphrase-join.css';

export type JoinScope = 'team' | 'event' | 'day';

const scopeCopy: Record<JoinScope, { tab: string; label: string; placeholder: string; submit: string; explain: string }> = {
  team: { tab: '团队', label: '团队合言葉', placeholder: '输入管理者提供的团队合言葉', submit: '加入团队',
    explain: '加入后成为正式团队成员，可浏览团队活动目录并自主选择参与场次；角色由团队合言葉设置决定。' },
  event: { tab: '整场活动', label: '活动合言葉', placeholder: '输入管理者提供的活动合言葉', submit: '加入整场活动',
    explain: '仅加入本场活动（不自动加入所属团队），可参与整场活动日程；角色由活动合言葉设置决定。' },
  day: { tab: '活动单日', label: '单日合言葉', placeholder: '输入单日合言葉（兼容旧版 32 位码）', submit: '加入这一天',
    explain: '凭单日合言葉仅加入指定活动日，仅可访问该日现场任务及获授权的名册与滞后提醒；角色由单日合言葉决定。' },
};
const scopeIcons = { team: Users, event: CalendarRange, day: CalendarDays } as const;
const errorText = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export type PassphraseJoinCardProps = {
  client: SupabaseClient;
  userId: string;
  disabled: boolean;
  defaultDisplayName?: string;
  onJoined: (selection: WorkspaceSelection) => void | Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDraftChange: (dirty: boolean) => void;
};

export function PassphraseJoinCard({ client, userId, disabled, defaultDisplayName, onJoined, onBusyChange, onDraftChange }: PassphraseJoinCardProps) {
  const [scope, setScope] = useState<JoinScope>('team');
  const [activityMenuOpen, setActivityMenuOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [nameDraft, setNameDraft] = useState(''), [nameEdited, setNameEdited] = useState(false);
  const [joining, setJoining] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [retryUntilMs, setRetryUntilMs] = useState(0);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const generation = useRef(0), running = useRef(false), mutation = useRef<AbortController | null>(null);
  const menuWasOpenOnDown = useRef(false);
  const previousJoin = useRef<{ key: string; id: string } | undefined>(undefined);
  const callbacks = useRef({ onJoined, onBusyChange, onDraftChange }); callbacks.current = { onJoined, onBusyChange, onDraftChange };
  const headingId = useId(), nameId = useId(), codeId = useId(), meterId = useId(), explainId = useId();

  const resolvedDefault = resolveDefaultJoinDisplayName(defaultDisplayName);
  const displayName = nameEdited ? nameDraft : resolvedDefault; // follows profile renames until the user edits
  const dirty = isJoinDraftDirty({ passphrase, displayName, defaultDisplayName: defaultDisplayName ?? '', displayNameEdited: nameEdited });
  const busy = joining;
  const counting = retryCountdown > 0;
  const rateLocked = counting;
  const inputValid = inspectPassphraseInput(passphrase).status === 'valid';
  const copy = scopeCopy[scope], ScopeIcon = scopeIcons[scope];

  useEffect(() => { callbacks.current.onBusyChange(busy); }, [busy]);
  useEffect(() => { callbacks.current.onDraftChange(dirty); }, [dirty]);
  useEffect(() => () => { callbacks.current.onBusyChange(false); callbacks.current.onDraftChange(false); }, []);
  useEffect(() => {
    generation.current += 1; mutation.current?.abort(); running.current = false;
    setJoining(false); setActivityMenuOpen(false); setPassphrase(''); setNameDraft(''); setNameEdited(false); setRetryUntilMs(0); setRetryCountdown(0);
    previousJoin.current = undefined; setError(''); setMessage('');
    return () => { generation.current += 1; mutation.current?.abort(); };
  }, [client, userId]);
  useEffect(() => {
    if (!retryUntilMs) return;
    return watchJoinDeadline(retryUntilMs, seconds => {
      setRetryCountdown(seconds);
      if (!seconds) setRetryUntilMs(0);
    });
  }, [retryUntilMs]);

  function resetFeedback() { setError(''); setMessage(''); }
  function clearPassphrase() { setPassphrase(''); previousJoin.current = undefined; resetFeedback(); }

  async function paste() {
    resetFeedback();
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) throw new Error('unavailable');
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) { setError('剪贴板中没有可用的文字。'); return; }
      setPassphrase(text); previousJoin.current = undefined;
    } catch { setError('无法读取剪贴板，请长按输入框手动粘贴。'); }
  }

  async function finishJoined(ticket: number, signal: AbortSignal, selection: WorkspaceSelection, success: string) {
    setPassphrase(''); setNameDraft(''); setNameEdited(false); previousJoin.current = undefined; setMessage(success);
    try { await callbacks.current.onJoined(selection); }
    catch { if (ticket === generation.current && !signal.aborted) setError('加入已成功，当前工作区暂时未刷新。请重新读取参与清单。'); }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    if (disabled || busy || running.current || rateLocked) return;
    const selectedScope = scope;
    let name: string, secret: string;
    try {
      name = normalizeAccessDisplayName(displayName);
      secret = normalizeAccessPassphrase(passphrase);
    } catch (cause) { setError(errorText(cause, '请核对输入。')); return; }
    const ticket = generation.current, request = new AbortController();
    mutation.current?.abort(); mutation.current = request; running.current = true; setJoining(true); resetFeedback();
    try {
      const key = JSON.stringify([selectedScope, secret, name]);
      const id = previousJoin.current?.key === key ? previousJoin.current.id : operationId();
      previousJoin.current = { key, id };
      let result: Awaited<ReturnType<typeof joinByScopedPassphrase>>;
      try {
        result = await joinByScopedPassphrase(client, userId, {
          scope: selectedScope,
          passphrase: secret,
          displayName: name,
          operationId: id,
          teamKey: null,
          eventKey: null,
          dayKey: null,
        }, request.signal);
      } catch (cause) {
        // Pre-migration deployment window: fall back to legacy unscoped RPCs only on schema_mismatch.
        if (!(cause instanceof AccessPassphraseError) || cause.kind !== 'schema_mismatch') throw cause;
        if (selectedScope === 'day') {
          const dayCode = inspectEventDayCodeInput(passphrase);
          if (dayCode.status !== 'valid') {
            throw new Error('云端暂未启用自定义单日合言葉，请输入 32 位旧版单日合言葉或联系管理员同步迁移。');
          }
          const joined = await joinEventDay(client, userId, dayCode.normalized, name, request.signal);
          if (ticket !== generation.current || request.signal.aborted) return;
          await finishJoined(ticket, request.signal, { teamId: joined.teamId, eventId: joined.eventId }, `已加入活动单日（${joined.day}）。`);
          return;
        }
        const legacy = await joinByPassphrase(client, userId, {
          kind: selectedScope,
          passphrase: secret,
          displayName: name,
          operationId: id,
        }, request.signal);
        if (ticket !== generation.current || request.signal.aborted) return;
        if (!legacy.ok) {
          previousJoin.current = undefined;
          if (legacy.reason === 'rate_limited' && legacy.retryAfterSeconds) {
            setRetryUntilMs(Date.now() + legacy.retryAfterSeconds * 1000);
            setRetryCountdown(legacy.retryAfterSeconds);
          } else setError(legacy.reason === 'rate_limited' ? '尝试次数较多，请稍后再试。' : '暂时无法通过该合言葉加入。请核对内容，或联系管理者。');
          return;
        }
        await finishJoined(
          ticket,
          request.signal,
          { teamId: legacy.teamId, eventId: legacy.eventId },
          `${legacy.duplicate ? '已确认参与' : '已加入'}${legacy.eventName ?? legacy.teamName}${legacy.membershipKind === 'event_guest' ? '（仅此活动）' : ''}。`,
        );
        return;
      }
      if (ticket !== generation.current || request.signal.aborted) return;
      if (!result.ok) {
        previousJoin.current = undefined;
        if (result.reason === 'rate_limited' && result.retryAfterSeconds) {
          setRetryUntilMs(Date.now() + result.retryAfterSeconds * 1000);
          setRetryCountdown(result.retryAfterSeconds);
        } else setError(result.reason === 'rate_limited' ? '尝试次数较多，请稍后再试。' : '暂时无法通过该合言葉加入。请核对内容，或联系管理者。');
        return;
      }
      const roleNote = passphraseJoinRoleLabels[result.joinRole];
      const successText = result.scope === 'day'
        ? `${result.duplicate ? '已确认参与' : '已加入'}${result.eventName ?? ''} 单日（${result.eventDay} · ${roleNote}）。`
        : `${result.duplicate ? '已确认参与' : '已加入'}${result.eventName ?? result.teamName}（${roleNote}${result.membershipKind === 'event_guest' ? ' · 仅此活动' : ''}）。`;
      await finishJoined(ticket, request.signal, { teamId: result.teamId, eventId: result.eventId }, successText);
    } catch (cause) {
      if (ticket === generation.current && !request.signal.aborted) setError(errorText(cause, '加入结果尚未确认，请保留输入重试。'));
    } finally {
      if (ticket === generation.current && !request.signal.aborted) { running.current = false; setJoining(false); }
      if (mutation.current === request) mutation.current = null;
    }
  }

  const locked = disabled || busy;
  const isActivityScope = scope === 'event' || scope === 'day';
  const selectScope = (next: JoinScope) => {
    setActivityMenuOpen(false);
    if (next === scope) return;
    setScope(next);
    previousJoin.current = undefined;
    resetFeedback();
  };

  return <section className="access-panel join-card" aria-labelledby={headingId}>
    <header className="join-card-header">
      <span className="access-icon-badge join-card-icon" aria-hidden="true"><KeyRound size={18} /></span>
      <h2 id={headingId} className="join-card-heading">凭合言葉加入</h2>
      <div className="join-scope-tabs" role="group" aria-label="加入范围">
        <button type="button" className="join-scope-tab" aria-pressed={scope === 'team'} data-active={scope === 'team' || undefined}
          disabled={locked} onClick={() => selectScope('team')}>团队</button>
        <div className="join-scope-activity" data-active={isActivityScope || undefined} data-open={activityMenuOpen || undefined}>
          <Menu open={activityMenuOpen} onOpenChange={setActivityMenuOpen}>
            <button type="button" className="join-scope-tab join-scope-activity-main" aria-pressed={isActivityScope}
              disabled={locked}
              onPointerDown={() => { menuWasOpenOnDown.current = activityMenuOpen; }}
              onClick={() => {
                if (!isActivityScope) { selectScope('event'); return; }
                if (menuWasOpenOnDown.current) { menuWasOpenOnDown.current = false; setActivityMenuOpen(false); return; }
                setActivityMenuOpen(true);
              }}>
              {scope === 'day' ? '活动 · 单日' : '活动'}
            </button>
            <MenuTrigger className="join-scope-activity-caret" disabled={locked} aria-label="选择整场活动或活动单日">
              <ChevronDown size={13} className="join-scope-caret-icon" aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end" sideOffset={6} scene="crisp" className="join-scope-menu">
              <MenuRadioGroup value={isActivityScope ? scope : ''}
                onValueChange={next => { if (next === 'event' || next === 'day') selectScope(next); }}>
                <MenuRadioItem value="event" closeOnClick className="join-scope-menu-item">
                  <span className="join-scope-menu-row">
                    <CalendarRange size={15} aria-hidden="true" />
                    <span className="join-scope-menu-text">
                      <strong>整场活动</strong>
                      <small>默认 · 参与整场活动日程</small>
                    </span>
                  </span>
                </MenuRadioItem>
                <MenuRadioItem value="day" closeOnClick className="join-scope-menu-item">
                  <span className="join-scope-menu-row">
                    <CalendarDays size={15} aria-hidden="true" />
                    <span className="join-scope-menu-text">
                      <strong>活动单日</strong>
                      <small>凭单日合言葉加入指定日（兼容旧版 32 位码）</small>
                    </span>
                  </span>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        </div>
      </div>
      <p className="join-card-subtitle">输入管理者分享的合言葉，加入团队、整场活动或指定活动日。</p>
    </header>
    <form className="join-card-form" onSubmit={join} noValidate>
      <p className="join-scope-explainer" data-scope={scope} id={explainId}>
        <ScopeIcon size={16} aria-hidden="true" /><span>{copy.explain}</span>
      </p>

      <div className="join-field">
        <div className="join-field-label">
          <label htmlFor={nameId}>加入时使用的显示名</label>
          {resolvedDefault && (nameEdited && displayName.normalize('NFKC').trim() !== resolvedDefault
            ? <button type="button" className="join-ghost-link" disabled={locked} onClick={() => { setNameEdited(false); setNameDraft(''); resetFeedback(); }}>
              <RotateCcw size={12} aria-hidden="true" />恢复账号名</button>
            : <span className="join-status-tag"><UserRound size={12} aria-hidden="true" />已自动带入账号名</span>)}
        </div>
        <InputShell>
          <input id={nameId} autoComplete="nickname" maxLength={160} value={displayName} disabled={locked}
            placeholder="成员看到的名字" onChange={event => { setNameDraft(event.currentTarget.value); setNameEdited(true); }} />
        </InputShell>
      </div>

      <div className="join-field">
        <div className="join-field-label"><label htmlFor={codeId}>{copy.label}</label></div>
        <InputShell trailing={<>
          <ClearInputButton visible={Boolean(passphrase)} disabled={locked} onClear={clearPassphrase} label="清空合言葉" />
          <button type="button" className="access-inline-action access-inline-action-text" disabled={locked} onClick={() => void paste()}>
            <ClipboardPaste size={14} aria-hidden="true" /><span>粘贴</span></button>
        </>}>
          <input id={codeId} className="access-mono-input" type="text"
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={128}
            value={passphrase} disabled={locked} placeholder={copy.placeholder} aria-describedby={`${meterId} ${explainId}`}
            onChange={event => { setPassphrase(event.currentTarget.value); if (error) setError(''); }} />
        </InputShell>
        <PassphraseMeter id={meterId} value={passphrase} />
      </div>

      {rateLocked && <p className="join-countdown" role="status"><Timer size={15} aria-hidden="true" />
        尝试次数较多，请 <strong>{retryCountdown}</strong> 秒后再试</p>}

      <div className="join-card-actions">
        <Button type="submit" variant="primary" size="lg" scene="crisp" className="join-submit" loading={joining}
          disabled={locked || rateLocked || !inputValid || !displayName.trim()}>
          {!joining && <LogIn size={16} aria-hidden="true" />}{joining ? '正在加入…' : rateLocked ? `${retryCountdown} 秒后可重试` : copy.submit}
        </Button>
      </div>
    </form>
    {error && <p className="access-error" role="alert">{error}</p>}
    {message && <p className="access-message" role="status">{message}</p>}
  </section>;
}

export default PassphraseJoinCard;
