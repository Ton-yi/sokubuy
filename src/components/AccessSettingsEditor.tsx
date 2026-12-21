import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Check, ClipboardList, Copy, Dices, Info, Link2, RefreshCw, TriangleAlert, Undo2,
} from 'lucide-react';
import { operationId } from '../lib/id.ts';
import {
  AccessPassphraseError,
  isAbortError,
  listAccessPassphraseSlots,
  loadAccessSettings,
  normalizeAccessPassphrase,
  saveAccessSettings,
  setAccessPassphraseSlot,
  type AccessPassphraseSlot,
  type AccessPassphraseSlotsResponse,
  type AccessSettingsDraftCache,
  type AccessSlotDraft,
  type JoinRole,
} from '../lib/access-passphrases.ts';
import {
  buildPassphraseInviteText,
  generateReadablePassphrase,
  passphraseJoinRoleLabels,
  passphraseRoleDescription,
} from '../lib/access-passphrase-ux.ts';
import { buildDirectJoinUrl } from '../lib/clean-routes.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import {
  ClearInputButton, currentSiteUrl, InputShell, PassphraseByteBadge, PassphraseMeter, useCopyFeedback,
} from './access-passphrase-controls.tsx';

export type SettingsEditorProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string | null;
  name: string;
  teamSlug?: string | null | undefined;
  eventSlug?: string | null | undefined;
  disabled: boolean;
  draftCache: AccessSettingsDraftCache;
  onBusyChange: (value: boolean) => void;
  onDraftChange: (value: boolean) => void;
  onSaved?: () => void;
};

const TEAM_EVENT_ROLES: readonly JoinRole[] = ['member', 'admin', 'guest'];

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
      : '通过此合言葉可成为本场活动的成员。创建后可在活动页按角色分别设置或停用。'}</small>
  </div>;
}

type RoleDraftState = { enabled: boolean; passphrase: string };
type RoleMap<T> = Partial<Record<JoinRole, T>>;

function slotChanged(slot: AccessPassphraseSlot | undefined, draft: RoleDraftState | undefined): boolean {
  if (!slot || !draft) return false;
  return draft.enabled !== slot.enabled || Boolean(draft.passphrase);
}

function slotsResponseFromLegacy(
  legacy: Awaited<ReturnType<typeof loadAccessSettings>>,
): AccessPassphraseSlotsResponse {
  const scope = legacy.eventId ? 'event' : 'team';
  return {
    scope,
    teamId: legacy.teamId,
    eventId: legacy.eventId,
    eventDay: null,
    teamSlug: null,
    eventSlug: null,
    privacy: null,
    slots: TEAM_EVENT_ROLES.map(role => ({
      scope,
      teamId: legacy.teamId,
      eventId: legacy.eventId,
      eventDay: null,
      joinRole: role,
      enabled: role === legacy.joinRole ? legacy.enabled : false,
      revision: role === legacy.joinRole ? legacy.revision : 0,
      passphrase: role === legacy.joinRole ? legacy.passphrase : null,
      teamSlug: null,
      eventSlug: null,
    })),
  };
}

function shouldFallbackToLegacySettings(cause: unknown): boolean {
  if (isAbortError(cause)) return false;
  if (cause instanceof AccessPassphraseError) return cause.kind === 'schema_mismatch';
  return true;
}

export function AccessSettingsEditor({
  client, userId, teamId, eventId, name, teamSlug, eventSlug, disabled, draftCache, onBusyChange, onDraftChange, onSaved, embedded = false,
}: SettingsEditorProps & { embedded?: boolean }) {
  const [activeRole, setActiveRole] = useState<JoinRole>('member');
  const [slots, setSlots] = useState<RoleMap<AccessPassphraseSlot>>({});
  const [latestSlots, setLatestSlots] = useState<RoleMap<AccessPassphraseSlot>>({});
  const [drafts, setDrafts] = useState<RoleMap<RoleDraftState>>({});
  const [legacyMode, setLegacyMode] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [reload, setReload] = useState(0);
  const running = useRef(false), generation = useRef(0), controller = useRef<AbortController | null>(null);
  const callbacks = useRef({ onBusyChange, onDraftChange, onSaved });
  callbacks.current = { onBusyChange, onDraftChange, onSaved };
  const attempts = useRef<RoleMap<{ key: string; id: string }>>({});
  const headingId = useId(), inputId = useId(), meterId = useId(), roleLabelId = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();
  const scope = eventId ? 'event' : 'team';
  const target = eventId ? '活动' : '团队';

  useEffect(() => {
    const ticket = ++generation.current, request = new AbortController();
    controller.current?.abort(); controller.current = request; running.current = false;

    const initialSlots: RoleMap<AccessPassphraseSlot> = {};
    const initialDrafts: RoleMap<RoleDraftState> = {};
    const initialAttempts: RoleMap<{ key: string; id: string }> = {};
    let firstCachedRole: JoinRole | null = null;
    for (const role of TEAM_EVENT_ROLES) {
      const cached = draftCache.readSlot(userId, teamId, eventId, role, null);
      if (cached) {
        if (!firstCachedRole) firstCachedRole = role;
        initialSlots[role] = cached.slot;
        initialDrafts[role] = { enabled: cached.enabled, passphrase: cached.passphrase };
        if (cached.attempt) initialAttempts[role] = cached.attempt;
      }
    }
    setLoading(true); setBusy(false); setError(''); setMessage('');
    setSlots(initialSlots); setLatestSlots({}); setDrafts(initialDrafts);
    attempts.current = initialAttempts;
    if (firstCachedRole) setActiveRole(firstCachedRole);
    callbacks.current.onBusyChange(false);

    const loadSlots = async (): Promise<{ response: AccessPassphraseSlotsResponse; legacy: boolean }> => {
      try {
        return {
          response: await listAccessPassphraseSlots(client, userId, { teamId, eventId, eventDay: null }, request.signal),
          legacy: false,
        };
      } catch (cause) {
        if (!shouldFallbackToLegacySettings(cause)) throw cause;
        const legacy = await loadAccessSettings(client, userId, teamId, eventId, request.signal);
        return { response: slotsResponseFromLegacy(legacy), legacy: true };
      }
    };

    void loadSlots().then(({ response, legacy }) => {
      if (ticket !== generation.current || request.signal.aborted) return;
      setLegacyMode(legacy);
      const nextLatest: RoleMap<AccessPassphraseSlot> = {};
      const nextSlots: RoleMap<AccessPassphraseSlot> = {};
      const nextDrafts: RoleMap<RoleDraftState> = {};
      const nextAttempts: RoleMap<{ key: string; id: string }> = {};
      let hasStaleDraft = false;
      for (const slot of response.slots) {
        const role = slot.joinRole;
        nextLatest[role] = slot;
        const retained = draftCache.readSlot(userId, teamId, eventId, role, null);
        if (retained) {
          nextSlots[role] = retained.slot;
          nextDrafts[role] = { enabled: retained.enabled, passphrase: retained.passphrase };
          if (retained.attempt) nextAttempts[role] = retained.attempt;
          if (retained.slot.revision !== slot.revision) hasStaleDraft = true;
        } else {
          nextSlots[role] = slot;
          nextDrafts[role] = { enabled: slot.enabled, passphrase: '' };
        }
      }
      setLatestSlots(nextLatest);
      setSlots(nextSlots);
      setDrafts(nextDrafts);
      attempts.current = nextAttempts;
      if (!firstCachedRole) {
        const firstEnabled = response.slots.find(item => item.enabled)?.joinRole;
        setActiveRole(firstEnabled ?? 'member');
      }
      if (hasStaleDraft) {
        setMessage('部分角色设置已有新版本，未提交输入仍保留。请核对最新设置后再保存。');
      }
    }).catch(cause => {
      if (ticket === generation.current && !request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '加入设置暂时无法读取。');
      }
    }).finally(() => {
      if (ticket === generation.current && !request.signal.aborted) setLoading(false);
    });
    return () => { generation.current += 1; request.abort(); controller.current?.abort(); callbacks.current.onBusyChange(false); };
  }, [client, userId, teamId, eventId, reload, draftCache]);

  const anyChanged = TEAM_EVENT_ROLES.some(role => slotChanged(slots[role], drafts[role]));

  useEffect(() => {
    for (const role of TEAM_EVENT_ROLES) {
      const slot = slots[role];
      const draft = drafts[role];
      if (!slot || !draft) continue;
      if (slotChanged(slot, draft)) {
        const entry: AccessSlotDraft = {
          slot: { ...slot, passphrase: null },
          enabled: draft.enabled,
          passphrase: draft.passphrase,
          ...(attempts.current[role] ? { attempt: attempts.current[role] } : {}),
        };
        draftCache.writeSlot(userId, entry);
      } else {
        draftCache.removeSlot(userId, teamId, eventId, role, null);
      }
    }
    callbacks.current.onDraftChange(anyChanged);
    return () => callbacks.current.onDraftChange(false);
  }, [draftCache, userId, teamId, eventId, slots, drafts, busy, anyChanged]);

  const activeSlot = slots[activeRole];
  const activeLatest = latestSlots[activeRole];
  const activeDraft = drafts[activeRole] ?? { enabled: activeSlot?.enabled ?? false, passphrase: '' };
  const changed = slotChanged(activeSlot, activeDraft);
  const newerSettings = Boolean(activeSlot && activeLatest && activeSlot.revision !== activeLatest.revision);
  const locked = disabled || busy || !activeSlot;

  function patchActiveDraft(patch: Partial<RoleDraftState>) {
    setDrafts(current => ({
      ...current,
      [activeRole]: { ...(current[activeRole] ?? { enabled: activeSlot?.enabled ?? false, passphrase: '' }), ...patch },
    }));
    setMessage('');
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!activeSlot || running.current || disabled) return;
    const role = activeRole;
    const ticket = generation.current, request = new AbortController();
    let normalized: string | null;
    try {
      normalized = activeDraft.enabled && activeDraft.passphrase.trim()
        ? normalizeAccessPassphrase(activeDraft.passphrase)
        : null;
      if (activeDraft.enabled && !activeSlot.enabled && !normalized) {
        throw new Error(`首次启用或重新启用「${passphraseJoinRoleLabels[role]}」合言葉时，请设置新的合言葉。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '请填写有效的合言葉。');
      return;
    }

    const key = JSON.stringify([role, activeDraft.enabled, normalized, activeSlot.revision]);
    const id = attempts.current[role]?.key === key ? attempts.current[role]!.id : operationId();
    attempts.current[role] = { key, id };
    controller.current?.abort(); controller.current = request;
    running.current = true; setBusy(true); setError(''); setMessage('');
    callbacks.current.onBusyChange(true);
    try {
      let next: AccessPassphraseSlot;
      if (legacyMode) {
        const saved = await saveAccessSettings(client, userId, {
          teamId,
          eventId,
          expectedRevision: activeSlot.revision,
          enabled: activeDraft.enabled,
          passphrase: normalized,
          joinRole: role,
          operationId: id,
        }, request.signal);
        next = {
          scope,
          teamId: saved.teamId,
          eventId: saved.eventId,
          eventDay: null,
          joinRole: saved.joinRole,
          enabled: saved.enabled,
          revision: saved.revision,
          passphrase: saved.passphrase,
          teamSlug: null,
          eventSlug: null,
        };
      } else {
        next = await setAccessPassphraseSlot(client, userId, {
          teamId,
          eventId,
          eventDay: null,
          joinRole: role,
          expectedRevision: activeSlot.revision,
          enabled: activeDraft.enabled,
          passphrase: normalized,
          operationId: id,
        }, request.signal);
      }
      if (ticket !== generation.current || request.signal.aborted) return;
      draftCache.removeSlot(userId, teamId, eventId, role, null);
      attempts.current[role] = undefined;
      setSlots(current => ({ ...current, [role]: next }));
      setLatestSlots(current => ({
        ...current,
        [role]: current[role] && current[role]!.revision > next.revision ? current[role] : next,
      }));
      setDrafts(current => ({ ...current, [role]: { enabled: next.enabled, passphrase: '' } }));
      setMessage(next.enabled
        ? `「${passphraseJoinRoleLabels[role]}」合言葉已保存。`
        : `已停用「${passphraseJoinRoleLabels[role]}」合言葉加入。`);
      callbacks.current.onSaved?.();
    } catch (cause) {
      if (ticket === generation.current && !request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '保存结果尚未确认，请保留输入重试。');
      }
    } finally {
      if (ticket === generation.current && !request.signal.aborted) {
        running.current = false; setBusy(false); callbacks.current.onBusyChange(false);
      }
    }
  }

  const enabledRoles = TEAM_EVENT_ROLES.filter(role => latestSlots[role]?.enabled);
  const livePassphrase = activeLatest?.enabled ? activeLatest.passphrase : null;
  const effectiveTeamSlug = teamSlug !== undefined ? teamSlug : activeLatest?.teamSlug;
  const effectiveEventSlug = eventSlug !== undefined ? eventSlug : activeLatest?.eventSlug;
  const directJoinUrl = livePassphrase && activeLatest
    ? buildDirectJoinUrl({
      scope,
      teamKey: effectiveTeamSlug || teamId,
      eventKey: eventId ? (effectiveEventSlug || eventId) : null,
      code: livePassphrase,
      siteUrl: currentSiteUrl(),
    })
    : '';
  const inviteText = livePassphrase
    ? buildPassphraseInviteText({
      scope,
      passphrase: livePassphrase,
      targetName: name,
      joinRoleLabel: passphraseJoinRoleLabels[activeRole],
      directJoinUrl,
      siteUrl: currentSiteUrl(),
    })
    : '';

  return <section className={`access-settings-editor${embedded ? ' is-embedded' : ''}`} aria-labelledby={headingId}>
    <header className="access-editor-header">
      <div className="access-editor-titles">
        <span className="access-eyebrow">{eventId ? '活动加入设置 · 分角色独立合言葉' : '团队加入设置 · 分角色独立合言葉'}</span>
        <h3 id={headingId}>{name}</h3>
        <div className="access-editor-badges">
          {!loading && (enabledRoles.length > 0
            ? enabledRoles.map(role => (
              <span key={role} className="access-pill" data-tone="ok">{passphraseJoinRoleLabels[role]} · 已启用</span>
            ))
            : <span className="access-pill" data-tone="muted">全部角色均未启用</span>)}
          {anyChanged && <span className="access-pill" data-tone="warn">未保存</span>}
        </div>
      </div>
      <Button variant="ghost" size="icon" scene="crisp" aria-label="重新读取加入设置" title="重新读取" disabled={disabled || busy || loading}
        onClick={() => setReload(value => value + 1)}><RefreshCw size={15} aria-hidden="true" /></Button>
    </header>

    <div className="access-role-switcher">
      <span id={roleLabelId} className="access-role-switcher-label">选择要配置的角色槽位</span>
      <SegmentedControl<JoinRole>
        scene="crisp"
        size="sm"
        fullWidth
        value={activeRole}
        disabled={disabled || busy}
        aria-labelledby={roleLabelId}
        onValueChange={next => { setActiveRole(next); setError(''); setMessage(''); }}
      >
        {TEAM_EVENT_ROLES.map(role => {
          const isRoleEnabled = Boolean(latestSlots[role]?.enabled);
          const isRoleDirty = slotChanged(slots[role], drafts[role]);
          return (
            <SegmentedControlItem key={role} value={role}>
              <span>{passphraseJoinRoleLabels[role]}</span>
              {isRoleEnabled && <span className="access-slot-dot" aria-label="已启用" />}
              {isRoleDirty && <span className="access-slot-dirty-dot" aria-label="未保存" />}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>
      <p className="access-muted">{passphraseRoleDescription(scope, activeRole)}</p>
    </div>

    {loading ? <p className="access-muted" role="status">正在读取加入设置…</p> : <form onSubmit={save}>
      <label className="access-switch-row">
        <span className="access-switch-text">
          <strong>允许通过此合言葉以「{passphraseJoinRoleLabels[activeRole]}」加入{target}</strong>
          <small>不同角色各自持有独立合言葉与直达链接，互不覆盖；加入角色完全由合言葉决定。</small>
        </span>
        <input type="checkbox" role="switch" className="access-switch-input" checked={activeDraft.enabled} disabled={locked}
          onChange={event => patchActiveDraft({ enabled: event.currentTarget.checked })} />
        <span className="access-switch-track" aria-hidden="true"><span className="access-switch-thumb" /></span>
      </label>

      {activeDraft.enabled && activeLatest?.enabled && (livePassphrase
        ? <div className="access-current-code">
          <span className="access-current-label">当前生效合言葉（{passphraseJoinRoleLabels[activeRole]}）</span>
          <code className="access-code-display" tabIndex={0} aria-label={`当前生效的${passphraseJoinRoleLabels[activeRole]}合言葉`}>{livePassphrase}</code>
          <div className="access-link-box">
            <span className="access-current-label">一键直达链接（{passphraseJoinRoleLabels[activeRole]}专用）</span>
            <span className="access-link-display" tabIndex={0} aria-label={`${passphraseJoinRoleLabels[activeRole]}直达加入链接`}>{directJoinUrl}</span>
          </div>
          <div className="access-code-actions">
            <Button variant="primary" size="sm" scene="crisp" onClick={() => void copy(`link:${activeRole}`, directJoinUrl)}>
              {copiedKey === `link:${activeRole}` ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
              {copiedKey === `link:${activeRole}` ? '已复制直达链接' : '复制直达链接'}</Button>
            <Button variant="tonal" size="sm" scene="crisp" onClick={() => void copy(`passphrase:${activeRole}`, livePassphrase)}>
              {copiedKey === `passphrase:${activeRole}` ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedKey === `passphrase:${activeRole}` ? '已复制' : '复制合言葉'}</Button>
            <Button variant="secondary" size="sm" scene="crisp" onClick={() => void copy(`invite:${activeRole}`, inviteText)}>
              {copiedKey === `invite:${activeRole}` ? <Check size={14} aria-hidden="true" /> : <ClipboardList size={14} aria-hidden="true" />}
              {copiedKey === `invite:${activeRole}` ? '已复制邀请文案' : '复制完整邀请文案'}</Button>
          </div>
          {copyError && <p className="access-inline-error" role="alert">{copyError}</p>}
        </div>
        : <p className="access-callout" data-tone="info"><Info size={15} aria-hidden="true" />
          <span>旧合言葉仍可使用。重新输入原合言葉或设置新的合言葉并保存后，即可在此查看直达链接并一键复制。</span></p>)}

      {activeDraft.enabled && <div className="access-field">
        <div className="access-field-head">
          <label htmlFor={inputId}>{activeSlot?.enabled ? `更换「${passphraseJoinRoleLabels[activeRole]}」合言葉` : `设置「${passphraseJoinRoleLabels[activeRole]}」合言葉`}</label>
          <Button variant="ghost" size="sm" scene="crisp" disabled={locked}
            onClick={() => { patchActiveDraft({ passphrase: generateReadablePassphrase() }); setError(''); }}>
            <Dices size={14} aria-hidden="true" />随机生成</Button>
        </div>
        <InputShell trailing={<ClearInputButton visible={Boolean(activeDraft.passphrase)} disabled={locked} onClear={() => patchActiveDraft({ passphrase: '' })} label="清空合言葉" />}>
          <input id={inputId} className="access-mono-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
            value={activeDraft.passphrase} disabled={locked} aria-describedby={meterId}
            onChange={event => patchActiveDraft({ passphrase: event.currentTarget.value })}
            placeholder={activeSlot?.enabled ? '留空保留当前合言葉' : '至少 6 字节'} />
        </InputShell>
        <PassphraseMeter id={meterId} value={activeDraft.passphrase} />
        <small>英文数字通常每字 1 字节，日文通常每字 3 字节；最多 64 字、128 字节。区分大小写，全角字符会规范化。</small>
      </div>}

      {newerSettings && activeLatest && <div className="access-banner-warn" role="status">
        <TriangleAlert size={16} aria-hidden="true" />
        <div>
          <p>「{passphraseJoinRoleLabels[activeRole]}」槽位已有云端新版本 {activeLatest.revision}（当前{activeLatest.enabled ? '已开启' : '已停用'}）。你的输入仍以原版本校验，未自动覆盖。</p>
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || busy} onClick={() => {
            setSlots(current => ({ ...current, [activeRole]: activeLatest }));
            attempts.current[activeRole] = undefined;
            setError('');
            setMessage('已保留输入，并按当前云端版本继续。请核对后保存。');
          }}>核对后按当前版本继续</Button>
        </div>
      </div>}

      <div className="access-editor-footer">
        <Button type="submit" variant="primary" scene="crisp" disabled={disabled || busy || !changed}>
          {busy ? <span className="access-spinner" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
          {busy ? '正在保存…' : `保存「${passphraseJoinRoleLabels[activeRole]}」设置`}</Button>
        <Button variant="ghost" scene="crisp" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" />重新读取</Button>
        {changed && <Button variant="ghost" scene="crisp" disabled={disabled || busy || !activeLatest} onClick={() => {
          if (!activeLatest) return;
          draftCache.removeSlot(userId, teamId, eventId, activeRole, null);
          setSlots(current => ({ ...current, [activeRole]: activeLatest }));
          setDrafts(current => ({ ...current, [activeRole]: { enabled: activeLatest.enabled, passphrase: '' } }));
          attempts.current[activeRole] = undefined;
          setError('');
          setMessage('已放弃当前角色的未保存修改。');
        }}><Undo2 size={14} aria-hidden="true" />放弃未保存修改</Button>}
      </div>
    </form>}
    {error && <p className="access-error" role="alert">{error}</p>}
    {message && <p className="access-message" role="status">{message}</p>}
    {!loading && !activeSlot && <Button variant="secondary" scene="crisp" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>重试读取</Button>}
  </section>;
}
