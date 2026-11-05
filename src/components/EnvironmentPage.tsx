import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { Check, ChevronDown, Cloud, Database, LogIn, LogOut, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import { operationId } from '../lib/id.ts';
import { clearWorkspaceAttempt, readWorkspaceAttempt, saveWorkspaceAttempt, type WorkspaceInput as SetupInput, type WorkspaceAttempt as SetupAttempt } from '../lib/workspace-attempt.ts';
import { canClearRejectedEventAttempt, clearEventAttempt, readEventAttempt, saveEventAttempt, type EventAttempt } from '../lib/event-attempt.ts';
import { authorizeWorkspaceSelection, loadAuthorizedWorkspace, readWorkspaceSelection, saveWorkspaceSelection, type TeamRow, type EventRow, type WorkspaceSelection } from '../lib/workspace-selection.ts';
import { clearPendingInviteToken, parseInvitationToken, readPendingInviteToken, savePendingInviteToken } from '../lib/member-operations.ts';
import EventMembers from './EventMembers.tsx';
import InvitationJoin from './InvitationJoin.tsx';
import './environment-page.css';

const teamRoles = { owner: '拥有者', admin: '管理员', member: '成员' };
const eventRoles = { lead: '领队', runner: '跑摊人', viewer: '查看者' };
function sameSetupInput(first: SetupInput, second: SetupInput): boolean {
  return first.teamName === second.teamName && first.eventName === second.eventName && first.displayName === second.displayName;
}
const eventLabels: Record<string, string> = {
  draft: '准备中', prepared: '已准备', active: '进行中', settling: '核对中', closed: '已结束', archived: '已归档',
};

export default function EnvironmentPage() {
  const [client] = useState(getSupabaseClient);
  const [user, setUser] = useState<User | null>(null);
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(Boolean(client));
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [reload, setReload] = useState(0);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupInput, setSetupInput] = useState<SetupInput>({ teamName: '', eventName: '', displayName: '' });
  const [creating, setCreating] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  const [uncertainAttempt, setUncertainAttempt] = useState<SetupAttempt | null>(null);
  const setupAttempt = useRef<SetupAttempt | null>(null);
  const verifiedUserId = useRef<string | null>(null);
  const setupUserId = useRef<string | null>(null);
  const mounted = useRef(false);
  const authVersion = useRef(0);
  const mutation = useRef(false);
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [selectionMessage, setSelectionMessage] = useState('');
  const [eventOpen, setEventOpen] = useState(false);
  const [eventName, setEventName] = useState('');
  const [eventCreating, setEventCreating] = useState(false);
  const [eventError, setEventError] = useState('');
  const [eventMessage, setEventMessage] = useState('');
  const [pendingEvent, setPendingEvent] = useState<EventAttempt | null>(null);
  const retainedSelection = useRef<{ userId: string; value: WorkspaceSelection | null } | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState('');
  const [membersBusy, setMembersBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const childBusy = useRef({ members: false, join: false });
  const onMembersBusy = useCallback((value: boolean) => { childBusy.current.members = value; setMembersBusy(value); }, []);
  const onJoinBusy = useCallback((value: boolean) => { childBusy.current.join = value; setJoinBusy(value); }, []);

  useEffect(() => {
    if (cloudConfig.status !== 'configured') return;
    const projectRef = cloudConfig.projectRef;
    function captureInvitation() {
      const hash = window.location.hash;
      const token = hash.startsWith('#join=') ? parseInvitationToken(hash) : null;
      if (hash.startsWith('#join=') && !token) {
        setInviteNotice('邀请链接格式不正确，请让对方重新复制完整链接。');
        return;
      }
      if (token) setInviteToken(token);
      try {
        if (token) {
          savePendingInviteToken(window.sessionStorage, projectRef, token);
          // Keep invitation credentials out of navigation history after saving locally.
          window.history.replaceState(null, '', window.location.pathname + window.location.search + '#environment');
        } else setInviteToken(readPendingInviteToken(window.sessionStorage, projectRef));
        setInviteNotice('');
      } catch {
        setInviteNotice(token ? '暂时无法保留邀请进度。请保留原链接，登录后再打开。' : '上次邀请暂时无法恢复，请重新打开原邀请链接。');
      }
    }
    captureInvitation();
    window.addEventListener('hashchange', captureInvitation);
    return () => window.removeEventListener('hashchange', captureInvitation);
  }, []);

  useEffect(() => {
    const refresh = () => { if (!mutation.current && !childBusy.current.members && !childBusy.current.join && document.visibilityState === 'visible') setReload(value => value + 1); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  useEffect(() => {
    mounted.current = true;
    authVersion.current += 1;
    if (!client) return () => { mounted.current = false; };
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function restore(ticket: number) {
      const current = () => active && generation === ticket;
      try {
        const result = await client!.auth.getUser();
        if (!current()) return;
        if (result.error) {
          if (result.error.name !== 'AuthSessionMissingError') setError('暂时无法确认登录状态，请重试。');
          verifiedUserId.current = null;
          setUser(null);
          return;
        }
        const confirmed = result.data.user;
        if (confirmed && setupUserId.current !== confirmed.id) {
          setupUserId.current = confirmed.id;
          setupAttempt.current = null;
          setUncertainAttempt(null);
          setSetupInput({ teamName: '', eventName: '', displayName: '' });
          setSetupOpen(false);
          setSetupError('');
          setSetupMessage('');
          if (retainedSelection.current?.userId !== confirmed.id) retainedSelection.current = null;
          setPendingEvent(null);
          setEventName('');
          setEventOpen(false);
          setEventError('');
          setEventMessage('');
          setSelectionMessage('');
          if (cloudConfig.status === 'configured') {
            try {
              const pending = readWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              if (pending) {
                setupAttempt.current = pending;
                setUncertainAttempt(pending);
                setSetupInput(pending.input);
                setSetupOpen(true);
                setSetupError('已恢复上次尚未核对的创建进度。请重试上次内容，核对团队与活动是否已建立。');
              }
            } catch {
              setSetupError('暂时无法恢复浏览器中的创建进度。请先查看已有活动，并允许本站使用会话存储后重试。');
            }
            try {
              const pending = readEventAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              setPendingEvent(pending);
              if (pending) { setEventName(pending.input.eventName); setEventOpen(true); }
            } catch {
              setEventError('暂时无法恢复活动创建进度。为避免重复创建，请恢复本站会话存储后再试。');
            }
          }
        }
        verifiedUserId.current = confirmed?.id ?? null;
        setUser(confirmed);
        if (!confirmed) return;
        const workspace = await loadAuthorizedWorkspace(client!, confirmed.id);
        if (!current()) return;
        setTeams(workspace.teams);
        setEvents(workspace.events);
        if (cloudConfig.status === 'configured') {
          let candidate: WorkspaceSelection | null = null;
          try {
            candidate = retainedSelection.current?.userId === confirmed.id ? retainedSelection.current.value
              : readWorkspaceSelection(window.localStorage, cloudConfig.projectRef, confirmed.id);
          } catch { setSelectionMessage('无法恢复上次选择，你仍可以在本页重新选择。'); }
          const authorized = authorizeWorkspaceSelection(candidate, workspace.teams, workspace.events);
          retainedSelection.current = { userId: confirmed.id, value: authorized };
          setSelection(authorized);
          if (candidate && (!authorized || candidate.eventId !== authorized.eventId)) {
            setSelectionMessage('上次选择已无法访问，请重新选择活动。');
            try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, confirmed.id, authorized); }
            catch { /* The unauthorized choice stays cleared in memory. */ }
          }
        }
      } catch {
        if (current()) { setReadError('活动暂时无法完整读取，请检查网络后刷新。'); setSelection(null); }
      } finally {
        if (current()) setLoading(false);
      }
    }

    setLoading(true);
    setError('');
    setReadError('');
    setUser(null);
    verifiedUserId.current = null;
    setTeams([]);
    setEvents([]);
    setSelection(null);
    const { data: { subscription } } = client.auth.onAuthStateChange(event => {
      if (!active) return;
      generation += 1;
      authVersion.current += 1;
      verifiedUserId.current = null;
      if (event === 'SIGNED_OUT') {
        if (cloudConfig.status === 'configured') {
          try { clearPendingInviteToken(window.sessionStorage, cloudConfig.projectRef); } catch { /* Clear the visible invitation even if storage is unavailable. */ }
        }
        setInviteToken(null);
        setInviteNotice('');
        if (setupUserId.current && cloudConfig.status === 'configured') {
          try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, setupUserId.current, null); } catch { /* The view is cleared even if browser storage is unavailable. */ }
        }
        retainedSelection.current = null;
        setupUserId.current = null;
        setupAttempt.current = null;
        setUncertainAttempt(null);
        setSetupInput({ teamName: '', eventName: '', displayName: '' });
        setSetupOpen(false);
        setSetupError('');
        setSetupMessage('');
        setPendingEvent(null);
        setEventOpen(false);
        setEventName('');
        setEventError('');
        setEventMessage('');
        setSelectionMessage('');
      }
      setSelection(null);
      setLoading(true);
      setUser(null);
      setTeams([]);
      setEvents([]);
      setReadError('');
      if (timer) clearTimeout(timer);
      const ticket = generation;
      // Leave the auth callback before requesting the verified user or application rows.
      timer = setTimeout(() => { void restore(ticket); }, 0);
    });
    void restore(generation);
    return () => {
      active = false;
      mounted.current = false;
      generation += 1;
      if (timer) clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [client, reload]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || submitting || childBusy.current.members || childBusy.current.join) return;
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      if (mode === 'login') {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (!mounted.current) return;
        if (result.error) {
          setError('登录未成功，请确认邮箱、密码及邮箱验证状态。');
          return;
        }
        setPassword('');
        setMessage('已登录，正在读取账号的活动。');
      } else {
        const result = await client.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: window.location.origin + window.location.pathname },
        });
        if (!mounted.current) return;
        if (result.error) {
          setError('暂时无法注册，请检查邮箱和密码，或稍后重试。');
          return;
        }
        setPassword('');
        setMessage(result.data.session ? '账号已建立，正在读取活动。' : '若该邮箱可以注册，将收到确认邮件。请在此浏览器完成邮箱确认后登录。');
      }
    } catch {
      if (mounted.current) setError('暂时无法连接云端，请检查网络后重试。');
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  async function signOut() {
    if (!client || submitting || creating || eventCreating || mutation.current || childBusy.current.members || childBusy.current.join) return;
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
      if (!mounted.current) return;
      if (signOutError) setError('暂时无法退出，请稍后重试。');
      else setMessage('已退出这个浏览器的云账号。');
    } catch {
      if (mounted.current) setError('暂时无法退出，请稍后重试。');
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  function editSetup(field: keyof SetupInput, value: string) {
    setupAttempt.current = null;
    setSetupInput(current => ({ ...current, [field]: value }));
    setSetupError('');
    setSetupMessage('');
  }

  async function createWorkspace(retry?: SetupAttempt) {
    if (!client || !user || creating || eventCreating || submitting || mutation.current || childBusy.current.members || childBusy.current.join) return;
    if (uncertainAttempt && !retry) { setSetupError('请先核对上次提交的结果，再创建其他团队。'); return; }
    const input = retry?.input ?? {
      teamName: setupInput.teamName.trim(), eventName: setupInput.eventName.trim(), displayName: setupInput.displayName.trim(),
    };
    if (!input.teamName || !input.eventName || !input.displayName) {
      setSetupError('请填写团队名称、活动名称和你的显示名。');
      return;
    }
    const previous = setupAttempt.current;
    const attempt = retry ?? (previous?.userId === user.id && sameSetupInput(previous.input, input) ? previous : { id: operationId(), userId: user.id, input });
    if (attempt.userId !== user.id) return;
    if (cloudConfig.status !== 'configured') return;
    try {
      const persisted = readWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, user.id);
      if (persisted && !uncertainAttempt && persisted.id !== attempt.id) {
        setupAttempt.current = persisted;
        setUncertainAttempt(persisted);
        setSetupInput(persisted.input);
        setSetupError('已恢复上次尚未核对的创建进度。请先核对上次内容，再决定是否另建团队。');
        return;
      }
      saveWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch {
      setSetupError('浏览器暂时无法保存创建进度。请允许本站使用会话存储后重试，活动仍可正常查看。');
      return;
    }
    setupAttempt.current = attempt;
    mutation.current = true;
    const authTicket = authVersion.current;
    setCreating(true);
    setSetupError('');
    setSetupMessage('');
    try {
      const result = await client.rpc('create_team_and_event', {
        p_operation_id: attempt.id,
        p_team_name: attempt.input.teamName,
        p_event_name: attempt.input.eventName,
        p_display_name: attempt.input.displayName,
      });
      if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      if (result.error) {
        if (['PGRST202', '42883', '42501'].includes(result.error.code)) {
          setSetupError('创建命令尚未在当前环境部署或授权，已有活动仍可查看。');
        } else if (!result.status || result.status >= 500) {
          setUncertainAttempt(attempt);
          setSetupError('尚未收到明确的创建结果。可以重试上次内容，系统会核对同一次创建操作。');
        } else {
          setSetupError('创建未完成，请检查名称和登录状态后重试。');
        }
        return;
      }
      if (!result.data || typeof result.data.teamId !== 'string' || !result.data.teamId ||
        typeof result.data.eventId !== 'string' || !result.data.eventId || typeof result.data.duplicate !== 'boolean') {
        setUncertainAttempt(attempt);
        setSetupError('云端已响应，但创建结果未能确认。请重试上次内容以核对结果。');
        return;
      }
      try {
        clearWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
        setSetupMessage(result.data.duplicate ? '已找到上次建立的团队与活动。' : '团队与首场活动已建立，你已成为该团队的拥有者及活动领队。');
      } catch {
        setSetupMessage('团队与活动已建立。浏览器暂时无法清除创建进度，下次进入时可再核对同一次操作。');
      }
      setupAttempt.current = null;
      setUncertainAttempt(null);
      setSetupInput({ teamName: '', eventName: '', displayName: '' });
      setSetupOpen(false);
      retainedSelection.current = { userId: attempt.userId, value: { teamId: result.data.teamId, eventId: result.data.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新团队与活动，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      setReload(value => value + 1);
    } catch {
      if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
        setUncertainAttempt(attempt);
        setSetupError('连接中断，创建结果尚未确认。请重试上次内容以核对结果。');
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setCreating(false);
    }
  }

  const pendingAttempt = uncertainAttempt?.userId === user?.id ? uncertainAttempt : null;
  const selectedTeam = teams.find(team => team.id === selection?.teamId);
  const selectedEvent = events.find(activity => activity.id === selection?.eventId && activity.team_id === selectedTeam?.id);
  const selectedEvents = events.filter(activity => activity.team_id === selectedTeam?.id);
  const canCreateEvent = selectedTeam?.role === 'owner' || selectedTeam?.role === 'admin';
  const busy = submitting || creating || eventCreating || membersBusy || joinBusy;

  function chooseWorkspace(value: WorkspaceSelection | null) {
    const authorized = authorizeWorkspaceSelection(value, teams, events);
    setSelection(authorized);
    if (user) retainedSelection.current = { userId: user.id, value: authorized };
    setEventMessage('');
    setEventError('');
    setSelectionMessage('');
    if (!user || cloudConfig.status !== 'configured') return;
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, authorized); }
    catch { setSelectionMessage('本次选择有效，但浏览器暂时无法保存，下次进入时请重新选择。'); }
  }

  async function createEvent(retry?: EventAttempt) {
    if (!client || !user || cloudConfig.status !== 'configured' || busy || mutation.current) return;
    const userId = user.id;
    const authTicket = authVersion.current;
    let attempt: EventAttempt;
    try {
      const persisted = readEventAttempt(window.sessionStorage, cloudConfig.projectRef, userId);
      if (persisted && !retry) {
        setPendingEvent(persisted);
        setEventName(persisted.input.eventName);
        setEventOpen(true);
        setEventError('上次创建结果尚未确认，请重试上次内容。');
        return;
      }
      if (retry && persisted && persisted.id !== retry.id) throw new Error('活动创建进度有变化，请刷新后重试。');
      if (!retry && (!selectedTeam || !canCreateEvent || !eventName.trim())) {
        setEventError('请选择你管理的团队并填写活动名称。'); return;
      }
      attempt = retry ?? { id: operationId(), userId, input: { teamId: selectedTeam!.id, eventName: eventName.trim() } };
      if (attempt.userId !== userId) return;
      saveEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch (cause) {
      setEventError(cause instanceof Error ? cause.message : '浏览器暂时无法保存创建进度，请稍后重试。');
      return;
    }
    mutation.current = true;
    setPendingEvent(attempt);
    setEventCreating(true);
    setEventError('');
    setEventMessage('');
    const current = () => mounted.current && verifiedUserId.current === userId && authVersion.current === authTicket;
    try {
      const result = await client.rpc('create_team_event', { p_operation_id: attempt.id, p_team_id: attempt.input.teamId, p_event_name: attempt.input.eventName });
      if (!current()) return;
      if (result.error) {
        if (canClearRejectedEventAttempt(Boolean(retry), result.status, result.error.code)) {
          // A definite first response rejects this attempt. A replay failure cannot prove an earlier lost response did not commit.
          clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setPendingEvent(null);
          setEventError(result.error.code === '42501' ? '你目前没有权限在这个团队新建活动，请刷新后核对。' : ['PGRST202', '42883'].includes(result.error.code) ? '活动创建暂时不可用，请稍后重试。' : '活动未建立，请检查名称并刷新后重试。');
        } else setEventError(result.error.code === '42501' ? '你目前无权核对这次创建。原操作已保留，请确认团队权限后再重试。' : '尚未收到明确的创建结果。请重试上次内容，避免重复建立。');
        return;
      }
      const value = result.data;
      if (!value || value.teamId !== attempt.input.teamId || typeof value.eventId !== 'string' || !value.eventId || typeof value.duplicate !== 'boolean') {
        setEventError('创建结果尚未确认，请重试上次内容。'); return;
      }
      try { clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt); }
      catch { setEventMessage('活动已建立；浏览器暂时无法清除进度，下次进入可核对同一次操作。'); }
      setPendingEvent(null);
      setEventOpen(false);
      setEventName('');
      setEventMessage(value.duplicate ? '已找到上次建立的活动。' : '活动已建立，你已成为活动领队。');
      retainedSelection.current = { userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新活动，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      setReload(value => value + 1);
    } catch {
      if (current()) setEventError('连接中断，创建结果尚未确认。请重试上次内容。');
    } finally {
      mutation.current = false;
      if (mounted.current) setEventCreating(false);
    }
  }

  function dismissInvitation() {
    setInviteNotice('');
    if (cloudConfig.status === 'configured') {
      try { clearPendingInviteToken(window.sessionStorage, cloudConfig.projectRef, inviteToken ?? undefined); }
      catch { setInviteNotice('页面已收起邀请；浏览器暂时无法清除保存的邀请进度。'); }
    }
    setInviteToken(null);
    if (window.location.hash.startsWith('#join=')) window.history.replaceState(null, '', window.location.pathname + window.location.search + '#environment');
  }

  function joinedActivity(teamId: string, eventId: string, acceptedToken: string) {
    const userId = verifiedUserId.current;
    if (!userId || cloudConfig.status !== 'configured') return;
    const value = { teamId, eventId };
    retainedSelection.current = { userId, value };
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, value); }
    catch { setSelectionMessage('已加入活动，本次选择有效；下次打开页面时请重新选择。'); }
    if (inviteToken === acceptedToken) dismissInvitation();
    setMessage('已加入活动，正在读取团队和成员。');
    setReload(value => value + 1);
  }

  function memberAccessChanged() {
    const userId = verifiedUserId.current;
    const choice = retainedSelection.current?.userId === userId ? retainedSelection.current.value : null;
    if (userId && choice && cloudConfig.status === 'configured') {
      const value = { teamId: choice.teamId, eventId: null };
      retainedSelection.current = { userId, value };
      setSelection(value);
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, value); } catch { /* Reauthorize before any restored selection is shown. */ }
    }
    setSelectionMessage('活动成员权限已变化，请重新选择有权访问的活动。');
    setReload(value => value + 1);
  }

  return <div className="environment-page">
    <div className="page-heading">
      <span className="eyebrow">ACCOUNT & ENVIRONMENT</span>
      <h1>账号与环境</h1>
      <p>在独立环境中准备账号、团队与活动，再接入真实现场协作。</p>
    </div>
    <section className="environment-state panel">
      <div className="environment-icon"><Cloud size={23} /></div>
      <div><span className="eyebrow">{cloudConfig.environment === 'production' ? 'PRODUCTION · 正式环境' : 'STAGING · 测试环境'}</span>
        <h2>{cloudConfig.status === 'configured' ? '云环境配置就绪' : cloudConfig.status === 'invalid' ? '环境配置待检查' : '云数据库待接通'}</h2>
        <p>{cloudConfig.status === 'configured' ? '登录后选择活动，查看成员；有管理权限时可创建邀请和调整角色。' : '账号入口与独立配置已准备，连接云数据库后即可进行登录和隔离验证。'}</p>
      </div>
    </section>
    {inviteNotice && <p className="environment-error" role="alert">{inviteNotice}</p>}
    {client && cloudConfig.status === 'configured' && <InvitationJoin key={user?.id ?? 'signed-out'} client={client} projectRef={cloudConfig.projectRef} userId={user?.id ?? null} token={inviteToken} onJoined={joinedActivity} onDismiss={dismissInvitation} onBusyChange={onJoinBusy} />}
    <div className="environment-columns">
      <section className="panel environment-account">
        <span className="eyebrow">01 / ACCOUNT</span><h2>StallRun 账号</h2>
        {!client ? <div className="environment-empty"><Database size={28} /><h3>等待独立云环境</h3><p>环境接通后，这里将提供邮箱注册、登录与活动入口。</p></div> : loading ? <p className="environment-loading" role="status">正在确认登录状态…</p> : user ? <>
          <div className="environment-user"><ShieldCheck size={21} /><div><strong>已确认登录</strong><p>{user.email ?? '已登录账号'}</p></div></div>
          <button className="secondary" disabled={busy} onClick={signOut}><LogOut size={15} />退出云账号</button>
        </> : <>
          <div className="environment-auth-tabs" aria-label="账号操作">
            <button disabled={submitting} className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setPassword(''); setError(''); setMessage(''); }}>登录</button>
            <button disabled={submitting} className={mode === 'register' ? 'selected' : ''} aria-pressed={mode === 'register'} onClick={() => { setMode('register'); setPassword(''); setError(''); setMessage(''); }}>注册</button>
          </div>
          <form onSubmit={submit} className="environment-auth-form">
            <label>邮箱<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={submitting} /></label>
            <label>密码<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 8 : undefined} value={password} onChange={event => setPassword(event.target.value)} disabled={submitting} /></label>
            {mode === 'register' && <p>密码至少 8 位。注册后请查看邮箱中的确认邮件。</p>}
            <button className="primary" disabled={submitting}><LogIn size={16} />{submitting ? '正在处理…' : mode === 'register' ? '创建账号' : '登录账号'}</button>
          </form>
        </>}
        {error && <p className="environment-error" role="alert">{error}</p>}
        {message && <p className="environment-message" role="status">{message}</p>}
        {client && !loading && !user && error && <button className="text-button" onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />重新确认登录状态</button>}
      </section>
      <section className="panel environment-activities">
        <div className="environment-section-title"><div><span className="eyebrow">02 / WORKSPACE</span><h2>云端团队与活动</h2></div><Users size={22} /></div>
        {loading ? <p className="environment-loading" role="status">正在读取账号的活动…</p> : user ? <>
          <div className="environment-activity-actions"><span>{teams.length} 个团队 · {events.length} 场活动</span><button className="text-button" disabled={loading || busy} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />刷新</button></div>
          {readError ? <p className="environment-error" role="alert">{readError}</p> : teams.length === 0 ? <div className="environment-empty"><h3>当前账号暂无团队</h3><p>从下方建立团队与首场活动，或打开协作者发给你的活动邀请。</p></div> : <>
            <div className="environment-workspace-picker">
              <label>团队<select aria-label="选择团队" value={selection?.teamId ?? ''} disabled={busy} onChange={event => chooseWorkspace(event.target.value ? { teamId: event.target.value, eventId: null } : null)}><option value="">选择团队</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name} · {teamRoles[team.role]}</option>)}</select></label>
              <label>活动<select aria-label="选择活动" value={selectedEvent?.id ?? ''} disabled={busy || !selectedTeam} onChange={event => selectedTeam && chooseWorkspace({ teamId: selectedTeam.id, eventId: event.target.value || null })}><option value="">{selectedTeam ? selectedEvents.length ? '选择活动' : '这个团队暂无可访问的活动' : '先选择团队'}</option>{selectedEvents.map(activity => <option key={activity.id} value={activity.id}>{activity.name} · {eventLabels[activity.status] ?? activity.status}</option>)}</select></label>
            </div>
            {selectedTeam && <div className="environment-current-workspace" aria-label="当前工作区">
              <span className="eyebrow">当前工作区</span>
              <h3>{selectedEvent?.name ?? '尚未选择活动'}</h3>
              <p>{selectedTeam.name} · 团队{teamRoles[selectedTeam.role]}{selectedEvent ? ` · ${selectedEvent.role ? eventRoles[selectedEvent.role] : '团队管理权限'}` : ''}</p>
              {selectedEvent ? <><span className="pill">{eventLabels[selectedEvent.status] ?? selectedEvent.status}</span><p>在下方查看这场活动的成员和邀请。刷新后会重新核对访问权限。</p></> : <p>选择一场活动后，可查看当前准备状态和你的角色。</p>}
            </div>}
            {canCreateEvent && <button className="secondary environment-add-event" disabled={busy || Boolean(pendingEvent)} aria-expanded={eventOpen} aria-controls="team-event-form" onClick={() => { setEventOpen(value => !value); setEventError(''); }}><Plus size={15} />在这个团队新建活动<ChevronDown size={14} /></button>}
          </>}
          {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
          {eventOpen && (canCreateEvent || pendingEvent) && <form id="team-event-form" className="environment-setup-form environment-event-form" onSubmit={event => { event.preventDefault(); void createEvent(pendingEvent ?? undefined); }}>
            <p>{pendingEvent ? '核对上次活动创建结果，重试会沿用同一次操作。' : `在「${selectedTeam?.name}」中新建活动，你将成为活动领队。`}</p>
            <label>活动名称<input required maxLength={200} value={pendingEvent?.input.eventName ?? eventName} onChange={event => setEventName(event.target.value)} disabled={busy || Boolean(pendingEvent)} placeholder="例如，冬季即売会 第二天" /></label>
            {pendingEvent && <div className="environment-setup-uncertain"><p>上次提交 · {teams.find(team => team.id === pendingEvent.input.teamId)?.name ?? '原团队'} / {pendingEvent.input.eventName}</p><p>结果确认前先保留这次操作，避免重复建立活动。</p></div>}
            <div className="environment-form-actions"><button className="primary" disabled={busy}>{eventCreating ? '正在核对并创建…' : pendingEvent ? '重试上次活动创建' : '建立活动'}</button>{!pendingEvent && <button type="button" className="text-button" disabled={busy} onClick={() => setEventOpen(false)}>收起</button>}</div>
          </form>}
          {eventError && <p className="environment-error" role="alert">{eventError}</p>}
          {eventMessage && <p className="environment-message" role="status">{eventMessage}</p>}
          <div className="environment-setup">
            <button className="environment-setup-toggle" disabled={busy} aria-expanded={setupOpen} aria-controls="workspace-setup-form" onClick={() => { setSetupOpen(value => !value); setSetupError(''); }}><Plus size={16} /><span>创建团队与首场活动</span><ChevronDown size={15} /></button>
            {setupOpen && <form id="workspace-setup-form" className="environment-setup-form" onSubmit={event => { event.preventDefault(); void createWorkspace(); }}>
              <p>一次建立一个新团队和它的第一场活动。你会成为团队拥有者与活动领队。</p>
              <label>团队名称<input required maxLength={120} value={setupInput.teamName} onChange={event => editSetup('teamName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="例如，同一跑摊组" /></label>
              <label>首场活动名称<input required maxLength={200} value={setupInput.eventName} onChange={event => editSetup('eventName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="例如，冬季即売会" /></label>
              <label>你的显示名<input required maxLength={80} value={setupInput.displayName} onChange={event => editSetup('displayName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="团队成员将看到这个名字" autoComplete="nickname" /></label>
              {pendingAttempt && <div className="environment-setup-uncertain"><p>上次提交的结果尚未确认。先刷新活动或重试上次内容，核对完成后再建立其他团队。</p><p>上次内容 · {pendingAttempt.input.teamName} / {pendingAttempt.input.eventName} / {pendingAttempt.input.displayName}</p><button type="button" className="secondary" disabled={busy} onClick={() => createWorkspace(pendingAttempt)}>重试上次内容</button></div>}
              <button className="primary" disabled={busy || Boolean(pendingAttempt)}>{creating ? '正在核对并创建…' : pendingAttempt ? '请先核对上次创建' : '建立团队与活动'}</button>
            </form>}
          </div>
          {setupError && <p className="environment-error" role="alert">{setupError}</p>}
          {setupMessage && <p className="environment-message" role="status">{setupMessage}</p>}
        </> : <div className="environment-empty"><Users size={28} /><h3>{client ? '登录后查看活动' : '活动将在云端独立保存'}</h3><p>团队成员关系决定可访问的活动及操作权限。</p></div>}
      </section>
    </div>
    {!loading && !readError && user && client && selectedTeam && selectedEvent && cloudConfig.status === 'configured' && <EventMembers key={`${user.id}:${selectedEvent.id}`} client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} onAccessChange={memberAccessChanged} onBusyChange={onMembersBusy} />}
    <section className="panel environment-next">
      <span className="eyebrow">NEXT DEVELOPMENT</span><h2>接下来逐步打通现场流程</h2>
      <ol><li><Check size={15} /><div><strong>账号入口已接入</strong><p>邮箱回调配置已核验；真实邮件、会话恢复和退出仍需逐项验收。</p></div></li><li><Check size={15} /><div><strong>团队引导已部署</strong><p>受控创建团队与首场活动，数据库权限和事务检查已通过。</p></div></li><li><span>03</span><div><strong>团队与活动工作区</strong><p>选择活动后，可查看成员、生成邀请、调整活动角色或撤销访问。</p></div></li><li><span>04</span><div><strong>后续：云端现场流程</strong><p>接下来准备活动地图与云端需求，随后接在线购买、弱网恢复与结算。</p></div></li></ol>
      <a className="text-button" href="/documents/development-plan.md" download>下载开发执行计划</a>
    </section>
    <p className="environment-local-note">此页建立和读取云端团队与活动。规则演练的清单与购买记录保存在当前浏览器，本机演练数据和待发送队列由各自流程保存。</p>
  </div>;
}
