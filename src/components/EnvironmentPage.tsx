import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { ChevronDown, ClipboardList, Cloud, LogOut, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import { operationId } from '../lib/id.ts';
import { clearWorkspaceAttempt, readWorkspaceAttempt, saveWorkspaceAttempt, type WorkspaceInput as SetupInput, type WorkspaceAttempt as SetupAttempt } from '../lib/workspace-attempt.ts';
import { canClearRejectedEventAttempt, clearEventAttempt, readEventAttempt, saveEventAttempt, type EventAttempt } from '../lib/event-attempt.ts';
import { authorizeWorkspaceSelection, eventRoleLabels, loadAuthorizedWorkspace, readWorkspaceSelection, saveWorkspaceSelection, teamRoleLabels, type TeamRow, type EventRow, type WorkspaceSelection } from '../lib/workspace-selection.ts';
import { clearPendingInviteToken, parseInvitationToken, readPendingInviteToken, savePendingInviteToken } from '../lib/member-operations.ts';
import type { EventMapLocation } from '../lib/event-maps.ts';
import { blankDayHours, resolveEventHours, sameEventDates, sameEventHours, validEventDates, type DayHours } from '../lib/event-calendar.ts';
import ActivityCalendar, { type ActivityDayContext } from './ActivityCalendar.tsx';
import ActivityDateFields from './ActivityDateFields.tsx';
import EventMembers from './EventMembers.tsx';
import TeamMembers from './TeamMembers.tsx';
import { EventDayAccessManager, EventDayReminders, EventDayRoster, JoinEventDay } from './EventDayAccess.tsx';
import EventMaps from './EventMaps.tsx';
import CloudDemandImport from './CloudDemandImport.tsx';
import CloudFixtureSetup from './CloudFixtureSetup.tsx';
import TeamVenueWorkspace from './TeamVenueWorkspace.tsx';
import InvitationJoin from './InvitationJoin.tsx';
import LoginPage from './LoginPage.tsx';
import InstallApp from './InstallApp.tsx';
import TeamEventAccessPanel from './AccessPassphrases.tsx';
import { createAccessSettingsDraftCache } from '../lib/access-passphrases.ts';
import { EventDayAccessDenied, loadMyEventDayScope } from '../lib/event-day-access.ts';
import './environment-page.css';

const TaskManagementPage = lazy(() => import('./TaskManagementPage.tsx'));

const workspaceTeamLabel = (team: TeamRow) => team.membershipKind === 'event_guest' ? '仅参与活动' : teamRoleLabels[team.role];
const emptySetupInput: SetupInput = { teamName: '', eventName: '', displayName: '', eventDays: [''] };
function sameSetupInput(first: SetupInput, second: SetupInput): boolean {
  return first.teamName === second.teamName && first.eventName === second.eventName && first.displayName === second.displayName &&
    sameEventDates(first.eventDays, second.eventDays) && sameEventHours(first.eventHours, second.eventHours);
}
const eventLabels: Record<string, string> = {
  draft: '准备中', prepared: '已准备', active: '进行中', settling: '核对中', closed: '已结束', archived: '已归档',
};

function readAuthReturn() {
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const error = query.get('error') ?? fragment.get('error');
  return { present: query.has('code') || error !== null, declined: error === 'access_denied' };
}

function clearAuthReturn() {
  const url = new URL(window.location.href);
  for (const key of ['code', 'error', 'error_code', 'error_description']) url.searchParams.delete(key);
  if (new URLSearchParams(url.hash.slice(1)).has('error')) url.hash = '#login';
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

export default function EnvironmentPage({ client: providedClient, renderWorkspace, onDemo, onMapDraftLockChange, onEventField, lastFieldMap, mapWorkspace,
  onMapWorkspaceChange, taskManagement, onTaskManagement, onCloseTaskManagement, managementOnly = false }: {
  client?: SupabaseClient;
  renderWorkspace: (content: ReactNode) => ReactNode; onDemo: () => void; onMapDraftLockChange: (locked: boolean) => void;
  onEventField: (location: EventMapLocation) => void;
  lastFieldMap: EventMapLocation | null;
  mapWorkspace: boolean;
  managementOnly?: boolean;
  onMapWorkspaceChange: (open: boolean) => void;
  taskManagement?: { teamId: string; eventId: string };
  onTaskManagement: (location: { teamId: string; eventId: string }) => void;
  onCloseTaskManagement: () => void;
}) {
  const [authReturn] = useState(readAuthReturn);
  const pendingAuthReturn = useRef(authReturn.present);
  const [client] = useState(() => providedClient ?? getSupabaseClient());
  const accessSettingsDraftCache = useRef(createAccessSettingsDraftCache());
  const [user, setUser] = useState<User | null>(null);
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(Boolean(client));
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [reload, setReload] = useState(0);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupInput, setSetupInput] = useState<SetupInput>(emptySetupInput);
  const [setupHours, setSetupHours] = useState<(DayHours | undefined)[]>([]);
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
  const [eventDates, setEventDates] = useState<string[]>(['']);
  const [eventHours, setEventHours] = useState<(DayHours | undefined)[]>([]);
  const [eventCreating, setEventCreating] = useState(false);
  const [eventError, setEventError] = useState('');
  const [eventMessage, setEventMessage] = useState('');
  const [pendingEvent, setPendingEvent] = useState<EventAttempt | null>(null);
  const retainedSelection = useRef<{ userId: string; value: WorkspaceSelection | null } | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState('');
  const [membersBusy, setMembersBusy] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [venueBusy, setVenueBusy] = useState(false);
  const [demandBusy, setDemandBusy] = useState(false);
  const [fixtureBusy, setFixtureBusy] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [accessDraft, setAccessDraft] = useState(false);
  const accessDraftOpen = useRef(false);
  const childBusy = useRef({ members: false, team: false, join: false, venue: false, demand: false, fixture: false, access: false, calendar: false });
  const venueFormOpen = useRef(false);
  const demandDraftOpen = useRef(false);
  const mapEditorOpen = useRef(false);
  const mapEditorLocked = useRef(false);
  const [mapDraftLocked, setMapDraftLocked] = useState(false);
  const [lastPublished, setLastPublished] = useState<{ eventId: string; mapId: string }>();
  const onMapEditorOpen = useCallback((open: boolean) => { mapEditorOpen.current = open; }, []);
  const onVenueFormOpen = useCallback((open: boolean) => { venueFormOpen.current = open; }, []);
  const onDemandDraft = useCallback((open: boolean) => { demandDraftOpen.current = open; }, []);
  const updateNavigationLock = useCallback(() => {
    const { venue, demand, fixture, access, calendar, team } = childBusy.current;
    onMapDraftLockChange(mapEditorLocked.current || venue || demand || fixture || access || calendar || team);
  }, [onMapDraftLockChange]);
  const onMapEditorLock = useCallback((locked: boolean) => {
    mapEditorLocked.current = locked;
    setMapDraftLocked(locked);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onMembersBusy = useCallback((value: boolean) => { childBusy.current.members = value; setMembersBusy(value); }, []);
  const onTeamBusy = useCallback((value: boolean) => {
    childBusy.current.team = value;
    setTeamBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onJoinBusy = useCallback((value: boolean) => { childBusy.current.join = value; setJoinBusy(value); }, []);
  const onVenueBusy = useCallback((value: boolean) => {
    childBusy.current.venue = value;
    setVenueBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onDemandBusy = useCallback((value: boolean) => {
    childBusy.current.demand = value;
    setDemandBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onFixtureBusy = useCallback((value: boolean) => {
    childBusy.current.fixture = value;
    setFixtureBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onAccessBusy = useCallback((value: boolean) => {
    childBusy.current.access = value;
    setAccessBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onCalendarBusy = useCallback((value: boolean) => {
    childBusy.current.calendar = value;
    setCalendarBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onAccessDraft = useCallback((value: boolean) => {
    accessDraftOpen.current = value;
    setAccessDraft(value);
  }, []);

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
    // The operating-system file picker temporarily moves focus away from the editor.
    const refresh = () => {
      if (verifiedUserId.current && !mutation.current && !Object.values(childBusy.current).some(Boolean)
        && !venueFormOpen.current && !mapEditorOpen.current && !mapEditorLocked.current && !demandDraftOpen.current && !accessDraftOpen.current && document.visibilityState === 'visible') {
        setReload(value => value + 1);
      }
    };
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
        const wasAuthReturn = pendingAuthReturn.current;
        if (wasAuthReturn) {
          pendingAuthReturn.current = false;
          clearAuthReturn();
        }
        if (result.error) {
          if (wasAuthReturn) {
            setError(authReturn.declined ? '登录已取消，可以重新选择登录方式。' : '验证未完成，请在发起登录的浏览器或应用中重新登录。');
          } else if (result.error.name !== 'AuthSessionMissingError') {
            setError('暂时无法确认登录状态，请重试。');
          }
          verifiedUserId.current = null;
          setUser(null);
          return;
        }
        const confirmed = result.data.user;
        if (confirmed && setupUserId.current !== confirmed.id) {
          setupUserId.current = confirmed.id;
          setupAttempt.current = null;
          setUncertainAttempt(null);
          setSetupInput(emptySetupInput);
          setSetupHours([]);
          setSetupOpen(false);
          setSetupError('');
          setSetupMessage('');
          if (retainedSelection.current?.userId !== confirmed.id) retainedSelection.current = null;
          accessSettingsDraftCache.current.clear();
          accessSettingsDraftCache.current = createAccessSettingsDraftCache();
          setPendingEvent(null);
          setEventName('');
          setEventDates(['']);
          setEventHours([]);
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
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if ((mapEditorLocked.current || venueFormOpen.current || demandDraftOpen.current || accessDraftOpen.current || childBusy.current.venue || childBusy.current.demand || childBusy.current.fixture || childBusy.current.access || childBusy.current.calendar) &&
        verifiedUserId.current && session?.user.id === verifiedUserId.current &&
        (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN')) return;
      generation += 1;
      authVersion.current += 1;
      verifiedUserId.current = null;
      if (event === 'SIGNED_OUT') {
        accessSettingsDraftCache.current.clear();
        accessSettingsDraftCache.current = createAccessSettingsDraftCache();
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
        setSetupInput(emptySetupInput);
        setSetupHours([]);
        setSetupOpen(false);
        setSetupError('');
        setSetupMessage('');
        setPendingEvent(null);
        setEventOpen(false);
        setEventName('');
        setEventDates(['']);
        setEventHours([]);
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

  async function signOut() {
    if (!client || busy || mutation.current) return;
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

  function editSetup(field: keyof Omit<SetupInput, 'eventDays' | 'eventHours'>, value: string) {
    setupAttempt.current = null;
    setSetupInput(current => ({ ...current, [field]: value }));
    setSetupError('');
    setSetupMessage('');
  }

  async function createWorkspace(retry?: SetupAttempt) {
    if (!client || !user || busy || mutation.current) return;
    if (uncertainAttempt && !retry) { setSetupError('请先核对上次提交的结果，再创建其他团队。'); return; }
    const input: SetupInput = retry?.input ?? {
      teamName: setupInput.teamName.trim(), eventName: setupInput.eventName.trim(), displayName: setupInput.displayName.trim(),
      eventDays: setupInput.eventDays,
    };
    if (!input.teamName || !input.eventName || !input.displayName) {
      setSetupError('请填写团队名称、活动名称和你的显示名。');
      return;
    }
    if (!retry) {
      if (!validEventDates(input.eventDays)) { setSetupError('请按先后顺序填写有效且不同的日期。'); return; }
      try { input.eventHours = resolveEventHours(setupHours, input.eventDays.length); }
      catch (cause) { setSetupError(cause instanceof Error ? cause.message : '请核对举办日时间。'); return; }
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
      const args = {
        p_operation_id: attempt.id,
        p_team_name: attempt.input.teamName,
        p_event_name: attempt.input.eventName,
        p_display_name: attempt.input.displayName,
      };
      const result = attempt.input.eventHours
        ? await client.rpc('create_team_and_event_with_schedule', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
        : attempt.input.eventDays
          ? await client.rpc('create_team_and_event_with_days', { ...args, p_days: attempt.input.eventDays })
          : await client.rpc('create_team_and_event', args);
      if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      if (result.error) {
        if (canClearRejectedEventAttempt(Boolean(retry), result.status, result.error.code)) {
          clearWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setupAttempt.current = null;
          setUncertainAttempt(null);
        }
        if (['PGRST202', '42883', '42501'].includes(result.error.code)) {
          setSetupError('创建命令尚未在当前环境部署或授权，已有活动仍可查看。');
        } else if (!result.status || result.status >= 500) {
          setUncertainAttempt(attempt);
          setSetupError('尚未收到明确的创建结果。可以重试上次内容，系统会核对同一次创建操作。');
        } else {
          setSetupError('创建未完成，请检查名称、举办日期和登录状态后重试。');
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
      setSetupInput(emptySetupInput);
      setSetupHours([]);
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
  const workspaceBusy = submitting || creating || eventCreating || membersBusy || teamBusy || joinBusy || venueBusy || mapDraftLocked || accessBusy || calendarBusy;
  const busy = workspaceBusy || demandBusy || fixtureBusy;
  const accessTeamId = selectedTeam?.id;
  const accessEventId = selectedEvent?.id;
  const accessUserId = user?.id;
  const scopeKey = accessUserId && accessEventId ? `${accessUserId}:${accessEventId}` : undefined;
  const [scopeRead, setScopeRead] = useState<{ key: string; value?: Awaited<ReturnType<typeof loadMyEventDayScope>> }>();
  const [scopeRetry, setScopeRetry] = useState(0);
  const dayScope = scopeRead?.key === scopeKey ? scopeRead?.value : undefined;
  const refreshDayScope = useCallback(() => setScopeRetry(value => value + 1), []);
  const refreshWorkspace = useCallback(() => setReload(value => value + 1), []);

  useEffect(() => {
    if (!client || !scopeKey || !accessTeamId || !accessEventId || !accessUserId || loading) return;
    const request = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading || request.signal.aborted) return;
      reading = true;
      try {
        const value = await loadMyEventDayScope(client, accessUserId, accessTeamId, accessEventId, request.signal);
        if (!request.signal.aborted) setScopeRead(previous => previous?.key === scopeKey && previous.value?.full === value.full &&
          sameEventDates(previous.value.days, value.days) && sameEventDates(previous.value.visibleDays, value.visibleDays)
          ? previous : { key: scopeKey, value });
      } catch (cause) {
        if (!request.signal.aborted) setScopeRead(previous => previous?.key === scopeKey && previous.value && !(cause instanceof EventDayAccessDenied)
          ? previous : { key: scopeKey });
      } finally { reading = false; }
    };
    const onVisible = () => { if (!document.hidden) void read(); };
    void read();
    const timer = window.setInterval(onVisible, 15_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      request.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [client, scopeKey, accessTeamId, accessEventId, accessUserId, loading, scopeRetry]);

  function chooseWorkspace(value: WorkspaceSelection | null) {
    if (mapEditorLocked.current || childBusy.current.venue || childBusy.current.demand || childBusy.current.fixture || childBusy.current.access || childBusy.current.calendar || childBusy.current.team) return;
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
      if (!retry && !validEventDates(eventDates)) { setEventError('请按先后顺序填写有效且不同的日期。'); return; }
      attempt = retry ?? { id: operationId(), userId, input: { teamId: selectedTeam!.id, eventName: eventName.trim(),
        eventDays: [...eventDates], eventHours: resolveEventHours(eventHours, eventDates.length) } };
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
      const args = { p_operation_id: attempt.id, p_team_id: attempt.input.teamId, p_event_name: attempt.input.eventName };
      const result = attempt.input.eventHours
        ? await client.rpc('create_team_event_with_schedule', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
        : attempt.input.eventDays
          ? await client.rpc('create_team_event_with_days', { ...args, p_days: attempt.input.eventDays })
          : await client.rpc('create_team_event', args);
      if (!current()) return;
      if (result.error) {
        if (canClearRejectedEventAttempt(Boolean(retry), result.status, result.error.code)) {
          // A definite first response rejects this attempt. A replay failure cannot prove an earlier lost response did not commit.
          clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setPendingEvent(null);
          setEventError(result.error.code === '42501' ? '你目前没有权限在这个团队新建活动，请刷新后核对。' : ['PGRST202', '42883'].includes(result.error.code) ? '活动创建暂时不可用，请稍后重试。' : '活动未建立，请检查名称和举办日期后重试。');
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
      setEventDates(['']);
      setEventHours([]);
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

  function joinedByPassphrase(joined: WorkspaceSelection) {
    if (!user || verifiedUserId.current !== user.id || cloudConfig.status !== 'configured') return;
    const value = !joined.eventId && selectedEvent?.team_id === joined.teamId
      ? { ...joined, eventId: selectedEvent.id }
      : joined;
    retainedSelection.current = { userId: user.id, value };
    setSelectionMessage('');
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, value); }
    catch { setSelectionMessage('加入成功，本次选择有效；下次打开页面时请重新选择。'); }
    setMessage('已加入，正在重新读取可访问的团队与活动。');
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

  function openCloudFixture(eventId: string) {
    if (!mounted.current || !user || verifiedUserId.current !== user.id || !selectedTeam || cloudConfig.status !== 'configured') return;
    const value = { teamId: selectedTeam.id, eventId };
    retainedSelection.current = { userId: user.id, value };
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, value); }
    catch { setSelectionMessage('已选中测试活动，浏览器暂时无法记住选择。'); }
    setMessage('云端测试活动和两张展厅地图已就绪，可在下方预览 v2 清单。');
    setReload(value => value + 1);
  }

  function teamMaps(day?: ActivityDayContext) {
    if (!client || !user || !selectedTeam || cloudConfig.status !== 'configured' ||
      (selectedTeam.membershipKind === 'event_guest' && selectedEvent?.role !== 'lead')) return null;
    return <TeamVenueWorkspace key={`venues:${user.id}:${selectedTeam.id}`} client={client} userId={user.id} team={selectedTeam} activity={selectedEvent}
      activityDay={day} activityView={!managementOnly && Boolean(selectedEvent)} scope={`${cloudConfig.projectRef}:${user.id}:${selectedTeam.id}`} disabled={busy}
      mapWorkspace={mapWorkspace} onMapWorkspaceChange={onMapWorkspaceChange}
      publishedMapId={lastPublished?.eventId === selectedEvent?.id ? lastPublished?.mapId : undefined}
      onPublish={(eventId, mapId) => setLastPublished({ eventId, mapId })}
      onBusyChange={onVenueBusy} onVenueFormOpen={onVenueFormOpen} onMapOpen={onMapEditorOpen} onMapLock={onMapEditorLock} />;
  }

  const invitation = <>
    {inviteNotice && <p className="environment-error" role="alert">{inviteNotice}</p>}
    {client && cloudConfig.status === 'configured' && <InvitationJoin key={user?.id ?? 'signed-out'} client={client} projectRef={cloudConfig.projectRef} userId={user?.id ?? null} token={inviteToken} onJoined={joinedActivity} onDismiss={dismissInvitation} onBusyChange={onJoinBusy} />}
  </>;
  if (!user && (!loading || !setupUserId.current)) {
    return <LoginPage client={client} loading={loading} restoreError={error} notice={message}
      invitation={invitation} onRetry={() => setReload(value => value + 1)} onDemo={onDemo} />;
  }

  if (taskManagement) {
    const team = teams.find(candidate => candidate.id === taskManagement.teamId);
    const activity = events.find(candidate => candidate.id === taskManagement.eventId && candidate.team_id === taskManagement.teamId);
    const allowed = team && activity && (team.role === 'owner' || team.role === 'admin' || activity.role === 'lead');
    if (client && user && !loading && !readError && allowed) {
      return <Suspense fallback={<p className="main-content" role="status">正在打开任务管理…</p>}>
        <TaskManagementPage key={`${user.id}:${team.id}:${activity.id}`} client={client} userId={user.id}
          teamId={team.id} eventId={activity.id} eventName={activity.name} onBack={() => {
            chooseWorkspace({ teamId: team.id, eventId: activity.id });
            onCloseTaskManagement();
          }} />
      </Suspense>;
    }
    return renderWorkspace(<section className="panel">
      <h1>任务管理</h1>
      {loading ? <p role="status">正在确认活动权限…</p>
        : <p role="alert">{readError || '当前账号无法管理这场活动。'}</p>}
      {readError && <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>重试</button>}
      <button type="button" className="text-button" onClick={onCloseTaskManagement}>返回活动工作区</button>
    </section>);
  }

  return renderWorkspace(<div className={`environment-page${managementOnly ? ' environment-page--management' : ''}`}>
    {mapWorkspace && !loading && !selectedTeam && <p className="environment-message" role="status">
      请选择一个团队后进入地图编辑器。 <button type="button" className="text-button" onClick={() => onMapWorkspaceChange(false)}>返回地图与模板</button>
    </p>}
    {managementOnly && <>
      <header className="environment-management-heading">
        <div><span className="eyebrow">MAPS & TEMPLATES</span><h1>地图与模板</h1><p>团队共享会场和模板，活动使用独立地图草稿。</p></div>
        <a href="#environment" className="text-button" aria-disabled={busy || undefined} onClick={event => { if (busy) event.preventDefault(); }}>账号与环境</a>
      </header>
      <section className="environment-management-workspace" aria-label="地图管理工作区">
        {loading ? <p className="environment-loading" role="status">正在读取团队与活动…</p> : <>
          <div className="environment-workspace-picker environment-management-picker">
            <label>团队<select aria-label="选择团队" value={selection?.teamId ?? ''} disabled={busy || Boolean(readError)} onChange={event => chooseWorkspace(event.target.value ? { teamId: event.target.value, eventId: null } : null)}>
              <option value="">选择团队</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name} · {workspaceTeamLabel(team)}</option>)}
            </select></label>
            <label>活动<select aria-label="选择活动" value={selectedEvent?.id ?? ''} disabled={busy || !selectedTeam || Boolean(readError)} onChange={event => selectedTeam && chooseWorkspace({ teamId: selectedTeam.id, eventId: event.target.value || null })}>
              <option value="">{selectedTeam ? selectedEvents.length ? '选择活动（可选）' : '这个团队暂无可访问的活动' : '先选择团队'}</option>
              {selectedEvents.map(activity => <option key={activity.id} value={activity.id}>{activity.name} · {eventLabels[activity.status] ?? activity.status}</option>)}
            </select></label>
            <button type="button" className="text-button environment-management-refresh" disabled={busy} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />刷新团队与活动</button>
          </div>
          {mapDraftLocked && <p className="environment-message" role="status">完成当前地图编辑并保存草稿后，可切换团队、活动或页面。</p>}
          {!selectedTeam && !readError && <p className="environment-local-note" role="status">{teams.length ? '请先选择一个团队。需要建立团队时，请前往账号与环境。' : '当前账号暂无团队，请前往账号与环境创建团队或接受活动邀请。'}</p>}
        </>}
        {readError && <p className="environment-error" role="alert">{readError}</p>}
        {error && <p className="environment-error" role="alert">{error}</p>}
        {message && <p className="environment-message" role="status">{message}</p>}
        {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
      </section>
    </>}
    {!managementOnly && <>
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
    {invitation}
    <div className="environment-columns">
      <section className="panel environment-account">
        <span className="eyebrow">01 / ACCOUNT</span><h2>StallRun 账号</h2>
        {loading || !user ? <p className="environment-loading" role="status">正在确认登录状态…</p> : <>
          <div className="environment-user"><ShieldCheck size={21} /><div><strong>已确认登录</strong><p>{user.email ?? '已登录账号'}</p></div></div>
          <details className="environment-account-id"><summary>账号 ID</summary>
            <div><code>{user.id}</code><button type="button" className="text-button" onClick={() => {
              if (!navigator.clipboard) { setMessage('可以长按或选中上方账号 ID 复制。'); return; }
              void navigator.clipboard.writeText(user.id).then(() => setMessage('已复制账号 ID。')).catch(() => setMessage('可以长按或选中上方账号 ID 复制。'));
            }}>复制</button></div>
          </details>
          <button className="secondary" disabled={busy} onClick={signOut}><LogOut size={15} />退出账号</button>
          <InstallApp />
        </>}
        {error && <p className="environment-error" role="alert">{error}</p>}
        {message && <p className="environment-message" role="status">{message}</p>}
      </section>
      <section className="panel environment-activities">
        <div className="environment-section-title"><div><span className="eyebrow">02 / WORKSPACE</span><h2>云端团队与活动</h2></div><Users size={22} /></div>
        {loading ? <p className="environment-loading" role="status">正在读取账号的活动…</p> : user ? <>
          <div className="environment-activity-actions"><span>{teams.filter(team => team.membershipKind !== 'event_guest').length} 个团队 · {events.length} 场活动</span><button className="text-button" disabled={loading || busy || accessDraft} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />刷新</button></div>
          {readError ? <p className="environment-error" role="alert">{readError}</p> : teams.length === 0 ? <div className="environment-empty"><h3>当前账号暂无团队</h3><p>从下方建立团队与首场活动，或打开协作者发给你的活动邀请。</p></div> : <>
            <div className="environment-workspace-picker">
              <label>团队<select aria-label="选择团队" value={selection?.teamId ?? ''} disabled={busy} onChange={event => chooseWorkspace(event.target.value ? { teamId: event.target.value, eventId: null } : null)}><option value="">选择团队</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name} · {workspaceTeamLabel(team)}</option>)}</select></label>
              <label>活动<select aria-label="选择活动" value={selectedEvent?.id ?? ''} disabled={busy || !selectedTeam} onChange={event => selectedTeam && chooseWorkspace({ teamId: selectedTeam.id, eventId: event.target.value || null })}><option value="">{selectedTeam ? selectedEvents.length ? '选择活动' : '这个团队暂无可访问的活动' : '先选择团队'}</option>{selectedEvents.map(activity => <option key={activity.id} value={activity.id}>{activity.name} · {eventLabels[activity.status] ?? activity.status}</option>)}</select></label>
            </div>
            {mapDraftLocked && <p className="environment-message" role="status">完成当前地图编辑并保存草稿后，可切换团队、活动或页面。</p>}
            {!selectedTeam && <p className="environment-local-note">选择团队后，就可以查看会场资料或创建会场。</p>}
            {selectedTeam && <div className="environment-current-workspace" aria-label="当前工作区">
              <span className="eyebrow">当前工作区</span>
              <h3>{selectedEvent?.name ?? '尚未选择活动'}</h3>
              <p>{selectedTeam.name} · {selectedTeam.membershipKind === 'event_guest' ? '仅参与活动' : teamRoleLabels[selectedTeam.role]}{selectedEvent && selectedTeam.membershipKind === 'event_guest' && selectedEvent.role ? ` · ${eventRoleLabels[selectedEvent.role]}` : ''}</p>
              {selectedEvent ? <>
                <span className="pill">{eventLabels[selectedEvent.status] ?? selectedEvent.status}</span>
                <p>在下方选举办日，查看当天地图和购买清单。</p>
                {(canCreateEvent || selectedEvent.role === 'lead') && <button type="button" className="secondary" disabled={busy}
                  onClick={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id })}><ClipboardList size={16} />任务管理</button>}
              </> : <p>选择一场活动后，可查看当前准备状态和你的角色。</p>}
            </div>}
            {selectedTeam && !selectedEvents.length && <p className="environment-local-note">此团队当前没有可访问的活动。</p>}
            {canCreateEvent && <button className="secondary environment-add-event" disabled={busy || Boolean(pendingEvent)} aria-expanded={eventOpen} aria-controls="team-event-form" onClick={() => { setEventOpen(value => !value); setEventError(''); }}><Plus size={15} />在这个团队新建活动<ChevronDown size={14} /></button>}
          </>}
          {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
          {eventOpen && (canCreateEvent || pendingEvent) && <form id="team-event-form" className="environment-setup-form environment-event-form" onSubmit={event => { event.preventDefault(); void createEvent(pendingEvent ?? undefined); }}>
            <p>{pendingEvent ? '核对上次活动创建结果，重试会沿用同一次操作。' : `在「${selectedTeam?.name}」中新建活动，你将成为活动领队。`}</p>
            <label>活动名称<input required maxLength={200} value={pendingEvent?.input.eventName ?? eventName} onChange={event => setEventName(event.target.value)} disabled={busy || Boolean(pendingEvent)} placeholder="例如，冬季即売会" /></label>
            {(!pendingEvent || pendingEvent.input.eventDays) && <ActivityDateFields dates={pendingEvent?.input.eventDays ?? eventDates}
              hours={pendingEvent ? pendingEvent.input.eventHours?.map(hours => hours ?? blankDayHours) : eventHours}
              onHoursChange={hours => { setEventHours(hours); setEventError(''); }}
              disabled={busy || Boolean(pendingEvent)} onChange={dates => { setEventDates(dates); setEventError(''); }} />}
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
              {(!pendingAttempt || pendingAttempt.input.eventDays) && <ActivityDateFields dates={pendingAttempt?.input.eventDays ?? setupInput.eventDays ?? ['']}
                hours={pendingAttempt ? pendingAttempt.input.eventHours?.map(hours => hours ?? blankDayHours) : setupHours}
                onHoursChange={hours => { setupAttempt.current = null; setSetupHours(hours); setSetupError(''); setSetupMessage(''); }}
                disabled={busy || Boolean(pendingAttempt)} onChange={dates => { setupAttempt.current = null; setSetupInput(current => ({ ...current, eventDays: dates })); setSetupError(''); setSetupMessage(''); }} />}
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
    </>}
    {!loading && !readError && user && client && selectedTeam && cloudConfig.status === 'configured' && <>
      {!managementOnly && selectedTeam.membershipKind !== 'event_guest' && <TeamMembers key={`${user.id}:${selectedTeam.id}`}
        client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id}
        disabled={busy && !teamBusy} onAccessChange={refreshWorkspace} onBusyChange={onTeamBusy} />}
      {selectedEvent && dayScope ? <ActivityCalendar key={`${user.id}:${selectedTeam.id}:${selectedEvent.id}`} client={client} userId={user.id}
        teamId={selectedTeam.id} eventId={selectedEvent.id} name={selectedEvent.name} canEdit={canCreateEvent || selectedEvent.role === 'lead'}
        allowedDays={dayScope.full ? undefined : dayScope.days} onCalendarChange={refreshDayScope}
        disabled={busy} onBusyChange={onCalendarBusy}>{day => <>
          {teamMaps(day)}
          {(!managementOnly || selectedTeam.membershipKind === 'event_guest') && <EventMaps key={`maps:${selectedEvent.id}:${day.date ?? ''}`}
            client={client} teamId={selectedTeam.id} eventId={selectedEvent.id} day={day.date} dayNumber={day.number}
            canManage={canCreateEvent || selectedEvent.role === 'lead'}
            preferredMapId={lastFieldMap?.teamId === selectedTeam.id && lastFieldMap.eventId === selectedEvent.id ? lastFieldMap.mapId : undefined}
            publishedMapId={lastPublished?.eventId === selectedEvent.id ? lastPublished.mapId : undefined} disabled={busy} onEventField={onEventField} />}
          {!managementOnly && <CloudDemandImport key={`demand:${selectedEvent.id}`} client={client}
            teamId={selectedTeam.id} eventId={selectedEvent.id} eventName={selectedEvent.name} day={day.date} dayNumber={day.number} dayCount={day.count}
            canManage={(canCreateEvent || selectedEvent.role === 'lead') && ['draft', 'prepared', 'active'].includes(selectedEvent.status)} disabled={workspaceBusy || fixtureBusy}
            onDraftChange={onDemandDraft} onBusyChange={onDemandBusy} />}
          {!managementOnly && dayScope.visibleDays.length > 0 && <>
            <EventDayRoster client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
              days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
            <EventDayReminders client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
              days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
          </>}
        </>}</ActivityCalendar> : selectedEvent ? <div className="panel environment-activity-calendar">
          {scopeRead?.key === scopeKey ? <><p role="alert">暂时无法核对活动日权限。</p>
            <button type="button" className="text-button" onClick={() => { setScopeRead(undefined); refreshDayScope(); }}>重新读取</button></>
            : <p role="status">正在读取活动日权限…</p>}
        </div> : teamMaps()}
      {!managementOnly && selectedEvent && dayScope?.full && <EventMembers key={`${user.id}:${selectedEvent.id}`} client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} onAccessChange={memberAccessChanged} onBusyChange={onMembersBusy} />}
      {!managementOnly && selectedEvent && dayScope?.full && dayScope.days.length > 0 && (canCreateEvent || selectedEvent.role === 'lead') &&
        <EventDayAccessManager key={`day-access:${user.id}:${selectedEvent.id}`} client={client} userId={user.id} teamId={selectedTeam.id}
          eventId={selectedEvent.id} days={dayScope.days} onAccessChange={refreshDayScope} />}
      {!managementOnly && canCreateEvent && <CloudFixtureSetup key={`fixture:${user.id}:${selectedTeam.id}`} client={client} projectRef={cloudConfig.projectRef}
        userId={user.id} teamId={selectedTeam.id} teamName={selectedTeam.name} disabled={workspaceBusy || demandBusy}
        onReady={openCloudFixture} onBusyChange={onFixtureBusy} />}
    </>}
    {!managementOnly && client && user && !loading && <JoinEventDay client={client} userId={user.id} onJoined={joinedByPassphrase} />}
    {!managementOnly && client && user && !loading && <TeamEventAccessPanel key={`access:${user.id}`} client={client} userId={user.id}
      settingsDraftCache={accessSettingsDraftCache.current}
      teamId={selectedTeam?.membershipKind === 'event_guest' ? undefined : selectedTeam?.id} eventId={selectedEvent?.id}
      refreshKey={reload} disabled={busy && !accessBusy} onJoined={joinedByPassphrase} onSelect={chooseWorkspace} onBusyChange={onAccessBusy} onDraftChange={onAccessDraft} />}
    {!managementOnly && <p className="environment-local-note">活动工作区中的正式导入和共享待办保存在云端。规则演练和现场演练的购买记录保存在当前浏览器。</p>}
  </div>);
}
