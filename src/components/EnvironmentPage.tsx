import { EVENT_PRIORITY_MODE_DESCRIPTIONS, EVENT_PRIORITY_MODE_LABELS, type EventPriorityMode } from '../domain/priority.ts';
import { updateEventPriorityMode } from '../lib/event-priority.ts';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  CalendarDays,
  ChevronDown,
  ClipboardList,
  FileInput,
  LayoutDashboard,
  Link2,
  ListTodo,
  LogOut,
  MapPin,
  Palette,
  Plus,
  ReceiptText,
  RefreshCw,
  Smartphone,
  UserRound,
  Users,
  Zap,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import { operationId } from '../lib/id.ts';
import { clearWorkspaceAttempt, readWorkspaceAttempt, saveWorkspaceAttempt, type WorkspaceInput as SetupInput, type WorkspaceAttempt as SetupAttempt } from '../lib/workspace-attempt.ts';
import { canClearRejectedEventAttempt, clearEventAttempt, readEventAttempt, saveEventAttempt, type EventAttempt } from '../lib/event-attempt.ts';
import { authorizeWorkspaceSelection, eventRoleLabels, initialEventRole, isEventManager, loadAuthorizedWorkspace, readWorkspaceSelection, saveWorkspaceSelection, teamRoleLabels, type TeamRow, type EventRow, type WorkspaceSelection } from '../lib/workspace-selection.ts';
import { clearPendingInviteToken, parseInvitationToken, readPendingInviteToken, savePendingInviteToken } from '../lib/member-operations.ts';
import { loadEventMaps, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { blankDayHours, resolveEventHours, sameEventDates, sameEventHours, validEventDates, type DayHours } from '../lib/event-calendar.ts';
import { activityLocationArguments, carryActivityHallSelections, emptyActivityLocations, normalizeActivityLocations } from '../lib/activity-locations.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { APPEARANCE_MODE_META, APPEARANCE_SCENE_META, APPEARANCE_THEME_META } from '../lib/appearance.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import {
  formalTeams,
  formatShellDayShortDate,
  resolveEventFieldEntry,
  resolveSharedEventDayState,
  resolveTargetEventSelection,
  resolveTargetTeamId,
  resolveWorkspaceScope,
  shouldShowEventTopbarDays,
  type EventWorkspaceSection,
  type PersonalWorkspaceSection,
  type TaskManagementLocation,
  type TeamWorkspaceSection,
  type WorkspaceScope,
} from '../lib/workspace-shell.ts';
import { AppearanceSwitcher, Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import ActivityCalendar, { type ActivityCalendarSummary, type ActivityDayContext } from './ActivityCalendar.tsx';
import ActivityDateFields from './ActivityDateFields.tsx';
import ActivityLocationFields from './ActivityLocationFields.tsx';
import EventMembers from './EventMembers.tsx';
import TeamMembers from './TeamMembers.tsx';
import TeamRoutePermissions from './TeamRoutePermissions.tsx';
import { EventDayAccessManager, EventDayReminders, EventDayRoster, JoinEventDay } from './EventDayAccess.tsx';
import EventMaps from './EventMaps.tsx';
import CloudDemandImport from './CloudDemandImport.tsx';
import CloudFixtureSetup from './CloudFixtureSetup.tsx';
import TeamVenueWorkspace from './TeamVenueWorkspace.tsx';
import InvitationJoin from './InvitationJoin.tsx';
import LoginPage from './LoginPage.tsx';
import InstallApp from './InstallApp.tsx';
import TeamEventAccessPanel, { ActivityCreationPassphraseField, ActivityPassphraseSettings } from './AccessPassphrases.tsx';
import { createAccessSettingsDraftCache, normalizeAccessPassphrase } from '../lib/access-passphrases.ts';
import { EventDayAccessDenied, loadMyEventDayScope } from '../lib/event-day-access.ts';
import { loadTeamMembers, type TeamMember } from '../lib/team-members.ts';
import {
  accountAvatarPath,
  accountDisplayName,
  accountGoogleAvatarUrl,
  loadAccountAvatar,
  syncGoogleAccountAvatar,
} from '../lib/account-profile.ts';
import PersonalProfile from './PersonalProfile.tsx';
import WorkspaceShell, {
  type WorkspaceShellBreadcrumbItem,
  type WorkspaceShellContextGroup,
  type WorkspaceShellDayOption,
  type WorkspaceShellNavItem,
  type WorkspaceShellPrimaryCta,
} from './WorkspaceShell.tsx';
import { ActivityJoinPreview, ProfileDirectory, TeamDirectory } from './WorkspaceDirectory.tsx';
import './environment-page.css';

const TaskManagementPage = lazy(() => import('./TaskManagementPage.tsx'));
const CustomerPortalLinksPage = lazy(() => import('./CustomerPortalLinksPage.tsx'));
const foregroundRefreshInterval = 15_000;

const workspaceTeamLabel = (team: TeamRow) => team.membershipKind === 'event_guest' ? '仅参与活动' : teamRoleLabels[team.role];
function PriorityModeSelect({ value, disabled, onChange }: { value: EventPriorityMode; disabled: boolean; onChange: (mode: EventPriorityMode) => void }) {
  return <div className="environment-priority-field">
    <span className="environment-priority-field__label">活动优先级模式</span>
    <SegmentedControl<EventPriorityMode> aria-label="活动优先级模式" size="sm" scene="crisp"
      value={value} disabled={disabled} onValueChange={onChange}>
      {(Object.entries(EVENT_PRIORITY_MODE_LABELS) as [EventPriorityMode, string][]).map(([mode, label]) => (
        <SegmentedControlItem key={mode} value={mode}>{label}</SegmentedControlItem>
      ))}
    </SegmentedControl>
    <small className="environment-priority-field__hint">{EVENT_PRIORITY_MODE_DESCRIPTIONS[value]}</small>
  </div>;
}

function EventPrioritySettings({ client, teamId, eventId, userId, mode, disabled, onSaved }: {
  client: SupabaseClient; teamId: string; eventId: string; userId: string; mode: EventPriorityMode; disabled: boolean;
  onSaved: (mode: EventPriorityMode) => void;
}) {
  const [draft, setDraft] = useState(mode);
  const [saving, setSaving] = useState(false);
  const [savedLabel, setSavedLabel] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => { setDraft(mode); }, [mode]);
  useEffect(() => () => request.current?.abort(), []);
  async function save() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    setSavedLabel('');
    try {
      const result = await updateEventPriorityMode(client, { teamId, eventId, userId }, draft, controller.signal);
      if (!controller.signal.aborted) {
        setSavedLabel(`已更新为「${EVENT_PRIORITY_MODE_LABELS[result.priorityMode]}」`);
        onSaved(result.priorityMode);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '保存失败，请重新读取。');
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return <section className="panel environment-priority-settings" aria-label="活动优先级模式">
    <div className="environment-priority-settings__head">
      <h2>优先级模式</h2>
      <span className="environment-priority-settings__current">当前：{EVENT_PRIORITY_MODE_LABELS[mode]}</span>
    </div>
    <PriorityModeSelect value={draft} disabled={saving || disabled} onChange={next => { setDraft(next); setSavedLabel(''); setError(''); }} />
    <div className="environment-priority-settings__actions">
      <Button type="button" variant="primary" size="sm" scene="crisp" loading={saving}
        disabled={disabled || saving || mode === draft} onClick={() => void save()}>
        {saving ? '正在保存…' : '保存模式'}
      </Button>
      {savedLabel && <span className="environment-priority-settings__saved" role="status">{savedLabel}</span>}
    </div>
    {error && <p className="environment-error" role="alert">{error}</p>}
  </section>;
}

const emptySetupInput: SetupInput = { teamName: '', eventName: '', displayName: '', eventDays: [''] };
function sameSetupInput(first: SetupInput, second: SetupInput): boolean {
  return first.teamName === second.teamName && first.eventName === second.eventName && first.displayName === second.displayName &&
    first.priorityMode === second.priorityMode && first.membershipMode === second.membershipMode && first.configurePassphrase === second.configurePassphrase &&
    sameEventDates(first.eventDays, second.eventDays) && sameEventHours(first.eventHours, second.eventHours) &&
    JSON.stringify(first.locations) === JSON.stringify(second.locations);
}

function activityLocationError(code: string) {
  if (code === '23503') return '有会场或展厅已变更，请重新读取目录后选择。';
  if (code === '23505') return '该名称已存在。请选择目录中的会场或展厅，或使用其他名称。';
  return undefined;
}

function activityCreationPassphraseError(error: { code: string; message: string }) {
  if (error.code === '23505' && error.message === 'The passphrase is already in use for this joining type. Choose another.') {
    return '该合言葉已被其他活动使用。请换一个后重试。';
  }
  if (error.code === '22023' && error.message === 'The activity creation operation was already used with different content.') {
    return '此次输入与上次提交不同。请重新输入原合言葉，或留空核对是否已创建。';
  }
  return undefined;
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

export default function EnvironmentPage({ client: providedClient, navigationError, onDemo, onNavigateOverview, onMapDraftLockChange, onEventField, lastFieldMap, mapWorkspace,
  onMapWorkspaceChange, taskManagement, onTaskManagement, onCloseTaskManagement, managementOnly = false,
  workspaceLocation, onOpenWorkspace, teamMapsTeamId, onOpenTeamMaps, onProfile }: {
  client?: SupabaseClient;
  navigationError?: string;
  onDemo: () => void;
  onNavigateOverview: () => void;
  onMapDraftLockChange: (locked: boolean) => void;
  onEventField: (location: EventMapLocation) => void;
  lastFieldMap: EventMapLocation | null;
  mapWorkspace: boolean;
  managementOnly?: boolean;
  onMapWorkspaceChange: (open: boolean) => void;
  taskManagement?: TaskManagementLocation;
  onTaskManagement: (location: TaskManagementLocation) => void;
  onCloseTaskManagement: () => void;
  workspaceLocation?: WorkspaceSelection;
  onOpenWorkspace: (location: WorkspaceSelection) => void;
  teamMapsTeamId?: string;
  onOpenTeamMaps: (teamId: string) => void;
  onProfile: () => void;
}) {
  const appearance = useAppearance();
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
  const [setupLocations, setSetupLocations] = useState(emptyActivityLocations);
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
  const [newEventPriorityMode, setNewEventPriorityMode] = useState<EventPriorityMode>('three_tier');
  const [eventName, setEventName] = useState('');
  const [eventPassphrase, setEventPassphrase] = useState('');
  const [setupPassphrase, setSetupPassphrase] = useState('');
  const [eventDates, setEventDates] = useState<string[]>(['']);
  const [eventHours, setEventHours] = useState<(DayHours | undefined)[]>([]);
  const [eventLocations, setEventLocations] = useState(emptyActivityLocations);
  const [eventMemberIds, setEventMemberIds] = useState<string[]>([]);
  const [eventRoster, setEventRoster] = useState<{ key: string; members?: TeamMember[]; error?: string }>();
  const [rosterReload, setRosterReload] = useState(0);
  const [profileBusy, setProfileBusy] = useState(false);
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [eventCreating, setEventCreating] = useState(false);
  const [eventError, setEventError] = useState('');
  const [eventMessage, setEventMessage] = useState('');
  const [pendingEvent, setPendingEvent] = useState<EventAttempt | null>(null);
  const retainedSelection = useRef<{ userId: string; value: WorkspaceSelection | null } | null>(null);
  const joinedTeamDestination = useRef<{ userId: string; teamId: string } | null>(null);
  const joinedEventDestination = useRef<{ userId: string; teamId: string; eventId: string } | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState('');
  const [membersBusy, setMembersBusy] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [routePermsBusy, setRoutePermsBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [venueBusy, setVenueBusy] = useState(false);
  const [demandBusy, setDemandBusy] = useState(false);
  const [fixtureBusy, setFixtureBusy] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [accessDraft, setAccessDraft] = useState(false);
  const accessDraftOpen = useRef(false);
  const childBusy = useRef({ members: false, team: false, routePerms: false, directory: false, profile: false, join: false, venue: false, demand: false, fixture: false, access: false, calendar: false });
  const venueFormOpen = useRef(false);
  const profileFormOpen = useRef(false);
  const creationFormOpen = useRef(false);
  creationFormOpen.current = setupOpen || eventOpen;
  const demandDraftOpen = useRef(false);
  const [demandDraft, setDemandDraft] = useState(false);
  const mapEditorOpen = useRef(false);
  const mapEditorLocked = useRef(false);
  const [mapDraftLocked, setMapDraftLocked] = useState(false);
  const [lastApplied, setLastApplied] = useState<{ eventId: string; mapId: string; revision: number }>();
  const onMapEditorOpen = useCallback((open: boolean) => { mapEditorOpen.current = open; }, []);
  const onVenueFormOpen = useCallback((open: boolean) => { venueFormOpen.current = open; }, []);
  const onProfileFormOpen = useCallback((open: boolean) => { profileFormOpen.current = open; }, []);
  const onDemandDraft = useCallback((open: boolean) => {
    demandDraftOpen.current = open;
    setDemandDraft(open);
  }, []);
  const updateNavigationLock = useCallback(() => {
    const { venue, demand, fixture, access, calendar, team, routePerms, directory, profile } = childBusy.current;
    onMapDraftLockChange(mapEditorLocked.current || venue || demand || fixture || access || calendar || team || routePerms || directory || profile);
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
  const onRoutePermsBusy = useCallback((value: boolean) => {
    childBusy.current.routePerms = value;
    setRoutePermsBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onDirectoryBusy = useCallback((value: boolean) => {
    childBusy.current.directory = value;
    setDirectoryBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onProfileBusy = useCallback((value: boolean) => {
    childBusy.current.profile = value;
    setProfileBusy(value);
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
    mounted.current = true;
    authVersion.current += 1;
    if (!client) return () => { mounted.current = false; };
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let foregroundRead: AbortController | undefined;
    let lastDirectoryCheck = -Infinity;
    const workspaceClient = client;

    async function readDirectory(userId: string, current: () => boolean, signal?: AbortSignal) {
      const workspace = await loadAuthorizedWorkspace(workspaceClient, userId, signal);
      if (!current()) return;
      setTeams(workspace.teams);
      setEvents(workspace.events);
      setReadError('');
      if (cloudConfig.status !== 'configured') return;
      let candidate: WorkspaceSelection | null = null;
      try {
        candidate = retainedSelection.current?.userId === userId ? retainedSelection.current.value
          : readWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId);
      } catch { setSelectionMessage('无法恢复上次选择，你仍可以在本页重新选择。'); }
      const authorized = authorizeWorkspaceSelection(candidate, workspace.teams, workspace.events);
      retainedSelection.current = { userId, value: authorized };
      setSelection(previous => previous?.teamId === authorized?.teamId && previous?.eventId === authorized?.eventId ? previous : authorized);
      if (candidate && (!authorized || candidate.eventId !== authorized.eventId)) {
        setSelectionMessage('上次选择已无法访问，请重新选择活动。');
        try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, authorized); }
        catch { /* The unauthorized choice stays cleared in memory. */ }
      }
    }

    // Returning from the OS file picker also fires focus. Defer background reads while editing.
    const canRefreshDirectory = () => document.visibilityState === 'visible' && !mutation.current && !Object.values(childBusy.current).some(Boolean)
      && !creationFormOpen.current && !profileFormOpen.current && !venueFormOpen.current && !mapEditorOpen.current
      && !mapEditorLocked.current && !demandDraftOpen.current && !accessDraftOpen.current;
    function refreshDirectoryOnReturn() {
      const userId = verifiedUserId.current;
      const now = performance.now();
      if (!userId || foregroundRead || now - lastDirectoryCheck < foregroundRefreshInterval || !canRefreshDirectory()) return;
      const request = new AbortController();
      foregroundRead = request;
      lastDirectoryCheck = now;
      const current = () => active && !request.signal.aborted && verifiedUserId.current === userId && canRefreshDirectory();
      void withFieldRequestDeadline(request.signal, signal => readDirectory(userId, current, signal))
        .catch(() => { /* Keep the visible directory until a successful recheck or an auth transition. */ })
        .finally(() => { if (foregroundRead === request) foregroundRead = undefined; });
    }

    async function restore(ticket: number) {
      const current = () => active && generation === ticket;
      try {
        const result = await workspaceClient.auth.getUser();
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
          setSetupPassphrase('');
          setSetupHours([]);
          setSetupLocations(emptyActivityLocations());
          setSetupOpen(false);
          setSetupError('');
          setSetupMessage('');
          if (retainedSelection.current?.userId !== confirmed.id) retainedSelection.current = null;
          accessSettingsDraftCache.current.clear();
          accessSettingsDraftCache.current = createAccessSettingsDraftCache();
          setPendingEvent(null);
          setEventName('');
          setEventPassphrase('');
          setEventDates(['']);
          setEventHours([]);
          setEventLocations(emptyActivityLocations());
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
        lastDirectoryCheck = performance.now();
        await readDirectory(confirmed.id, current);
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
      if (!active || event === 'INITIAL_SESSION') return;
      // Supabase can emit SIGNED_IN for the existing session when the tab becomes visible.
      if (verifiedUserId.current && session?.user.id === verifiedUserId.current && (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN')) return;
      generation += 1;
      authVersion.current += 1;
      verifiedUserId.current = null;
      foregroundRead?.abort();
      foregroundRead = undefined;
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
        setSetupPassphrase('');
        setSetupHours([]);
        setSetupLocations(emptyActivityLocations());
        setSetupOpen(false);
        setSetupError('');
        setSetupMessage('');
        setPendingEvent(null);
        setEventOpen(false);
        setEventName('');
        setEventPassphrase('');
        setEventDates(['']);
        setEventHours([]);
        setEventLocations(emptyActivityLocations());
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
    window.addEventListener('focus', refreshDirectoryOnReturn);
    document.addEventListener('visibilitychange', refreshDirectoryOnReturn);
    void restore(generation);
    return () => {
      active = false;
      mounted.current = false;
      generation += 1;
      if (timer) clearTimeout(timer);
      foregroundRead?.abort();
      window.removeEventListener('focus', refreshDirectoryOnReturn);
      document.removeEventListener('visibilitychange', refreshDirectoryOnReturn);
      subscription.unsubscribe();
    };
  }, [client, reload]);

  const userAvatarPath = user ? accountAvatarPath(user) : undefined;
  const userGoogleAvatarUrl = user ? accountGoogleAvatarUrl(user) : undefined;
  const userAvatarKey = user && userAvatarPath ? `${user.id}:${userAvatarPath}` : undefined;
  const [userAvatar, setUserAvatar] = useState<{ key: string; url: string } | undefined>(undefined);
  const userAvatarRef = useRef<{ key: string; url: string } | undefined>(undefined);
  const expectedAvatarKeyRef = useRef<string | undefined>(userAvatarKey);
  expectedAvatarKeyRef.current = userAvatarKey;

  const replaceUserAvatar = useCallback((next: { key: string; url: string } | undefined) => {
    const previous = userAvatarRef.current;
    if (previous && previous.url !== next?.url) {
      URL.revokeObjectURL(previous.url);
    }
    userAvatarRef.current = next;
    setUserAvatar(next);
  }, []);

  useEffect(() => {
    return () => {
      if (userAvatarRef.current) {
        URL.revokeObjectURL(userAvatarRef.current.url);
        userAvatarRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    if (!client || !user || !userAvatarKey) {
      replaceUserAvatar(undefined);
      return;
    }
    if (userAvatarRef.current?.key === userAvatarKey) {
      return;
    }
    replaceUserAvatar(undefined);
    const controller = new AbortController();
    void loadAccountAvatar(client, user, controller.signal)
      .then(blob => {
        if (!blob || controller.signal.aborted || verifiedUserId.current !== user.id || expectedAvatarKeyRef.current !== userAvatarKey) {
          return;
        }
        if (userAvatarRef.current?.key === userAvatarKey) return;
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
        const url = URL.createObjectURL(blob);
        replaceUserAvatar({ key: userAvatarKey, url });
      })
      .catch(() => {
        if (!controller.signal.aborted && expectedAvatarKeyRef.current === userAvatarKey) {
          replaceUserAvatar(undefined);
        }
      });
    return () => {
      controller.abort();
    };
  }, [client, user, userAvatarKey, replaceUserAvatar]);

  useEffect(() => {
    if (!client || !user || userAvatarPath || !userGoogleAvatarUrl || cloudConfig.status !== 'configured' || profileFormOpen.current) {
      return;
    }
    const controller = new AbortController();
    void syncGoogleAccountAvatar(client, cloudConfig, user, controller.signal).then(result => {
      if (!result || controller.signal.aborted || verifiedUserId.current !== user.id || profileFormOpen.current) {
        return;
      }
      const nextKey = `${result.user.id}:${result.avatarPath}`;
      expectedAvatarKeyRef.current = nextKey;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        replaceUserAvatar({ key: nextKey, url: URL.createObjectURL(result.blob) });
      }
      setUser(result.user);
    });
    return () => {
      controller.abort();
    };
  }, [client, user, userAvatarPath, userGoogleAvatarUrl, replaceUserAvatar]);

  const userAvatarUrl = (userAvatarKey && userAvatar?.key === userAvatarKey ? userAvatar.url : undefined) ?? userGoogleAvatarUrl;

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

  function editSetup(field: 'teamName' | 'eventName' | 'displayName', value: string) {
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
      priorityMode: setupInput.priorityMode, eventDays: setupInput.eventDays, membershipMode: 'selected',
    };
    if (!input.teamName || !input.eventName || !input.displayName) {
      setSetupError('请填写团队名称、活动名称和你的显示名。');
      return;
    }
    let passphrase: string | null = null;
    try {
      if ((!retry || input.configurePassphrase) && setupPassphrase.trim()) passphrase = normalizeAccessPassphrase(setupPassphrase);
      if (!retry && passphrase) input.configurePassphrase = true;
    } catch (cause) {
      setSetupError(cause instanceof Error ? cause.message : '请填写有效的合言葉。');
      return;
    }
    if (!retry) {
      if (!validEventDates(input.eventDays)) { setSetupError('请按先后顺序填写有效且不同的日期。'); return; }
      try {
        input.eventHours = resolveEventHours(setupHours, input.eventDays.length);
        input.locations = normalizeActivityLocations(setupLocations, input.eventDays, true);
      } catch (cause) { setSetupError(cause instanceof Error ? cause.message : '请核对举办日时间和展厅。'); return; }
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
        setSetupPassphrase('');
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
      const result = attempt.input.locations
        ? await client.rpc(attempt.input.configurePassphrase ? 'create_team_and_event_with_halls_and_passphrase' : 'create_team_and_event_with_halls', {
          ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours, ...activityLocationArguments(attempt.input.locations),
          ...(attempt.input.configurePassphrase ? { p_passphrase: passphrase } : {}),
        }).setHeader('Authorization', await mapRequestBearer(client, attempt.userId))
        : attempt.input.membershipMode === 'selected'
        ? await client.rpc('create_team_and_event_selected', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
        : attempt.input.eventHours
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
        } else {
          setUncertainAttempt(attempt);
        }
        const passphraseError = attempt.input.configurePassphrase ? activityCreationPassphraseError(result.error) : undefined;
        if (passphraseError) {
          setSetupError(passphraseError);
        } else if (['PGRST202', '42883', '42501'].includes(result.error.code)) {
          setSetupError('创建命令尚未在当前环境部署或授权，已有活动仍可查看。');
        } else if (!result.status || result.status >= 500) {
          setSetupError('尚未收到明确的创建结果。可以重试上次内容，系统会核对同一次创建操作。');
        } else {
          setSetupError(activityLocationError(result.error.code) ?? '创建未完成，请检查名称、举办日期和展厅后重试。');
        }
        return;
      }
      if (attempt.input.configurePassphrase && passphrase === null && result.data === null) {
        setUncertainAttempt(attempt);
        setSetupError('暂时没有查到上次的创建记录。请填写合言葉，使用同一次创建操作重试。');
        return;
      }
      if (!result.data || typeof result.data.teamId !== 'string' || !result.data.teamId ||
        typeof result.data.eventId !== 'string' || !result.data.eventId || typeof result.data.duplicate !== 'boolean') {
        setUncertainAttempt(attempt);
        setSetupError('云端已响应，但创建结果未能确认。请重试上次内容以核对结果。');
        return;
      }
      if (attempt.input.priorityMode && attempt.input.priorityMode !== 'three_tier') {
        try {
          await updateEventPriorityMode(client, { teamId: result.data.teamId, eventId: result.data.eventId, userId: attempt.userId },
            attempt.input.priorityMode, new AbortController().signal, attempt.id);
        } catch {
          if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
            setUncertainAttempt(attempt);
            setSetupError('团队与活动已建立。优先级模式尚未确认，可核对上次创建以重试。');
          }
          return;
        }
        if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      }
      try {
        clearWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
        setSetupMessage(result.data.duplicate ? '已找到上次建立的团队与活动。' : '团队与首场活动已建立，你是团队与活动的拥有者。');
      } catch {
        setSetupMessage('团队与活动已建立。浏览器暂时无法清除创建进度，下次进入时可再核对同一次操作。');
      }
      setupAttempt.current = null;
      setUncertainAttempt(null);
      setSetupInput(emptySetupInput);
      setSetupPassphrase('');
      setSetupHours([]);
      setSetupLocations(emptyActivityLocations());
      setSetupOpen(false);
      retainedSelection.current = { userId: attempt.userId, value: { teamId: result.data.teamId, eventId: result.data.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新团队与活动，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      setReload(value => value + 1);
      onOpenWorkspace({ teamId: result.data.teamId, eventId: result.data.eventId });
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
  const currentSelection = taskManagement
    ? { teamId: taskManagement.teamId, eventId: taskManagement.eventId }
    : teamMapsTeamId
      ? { teamId: teamMapsTeamId, eventId: null }
      : managementOnly
        ? selection
        : workspaceLocation;
  const selectedTeam = teams.find(team => team.id === currentSelection?.teamId &&
    (managementOnly || currentSelection?.eventId || team.membershipKind !== 'event_guest'));
  const selectedEvent = events.find(activity => activity.id === currentSelection?.eventId && activity.team_id === selectedTeam?.id);
  const selectedEvents = events.filter(activity => activity.team_id === selectedTeam?.id);
  const canCreateEvent = selectedTeam?.role === 'owner' || selectedTeam?.role === 'admin';
  const canManageEvent = isEventManager(selectedEvent?.role);
  const profilePage = !managementOnly && !taskManagement && !teamMapsTeamId && !workspaceLocation;
  const teamPage = !managementOnly && !taskManagement && !teamMapsTeamId && Boolean(workspaceLocation && !workspaceLocation.eventId);
  const previewEventId = !managementOnly && !taskManagement && !teamMapsTeamId && !selectedEvent && selectedTeam?.membershipKind === 'member'
    ? workspaceLocation?.eventId : null;
  const teamMapsExternalBusy = submitting || creating || eventCreating || membersBusy || teamBusy || routePermsBusy || directoryBusy || joinBusy || venueBusy || accessBusy || calendarBusy || profileBusy;
  const workspaceBusy = teamMapsExternalBusy || mapDraftLocked;
  const busy = workspaceBusy || demandBusy || fixtureBusy;
  // Do not feed the map editor's own dirty lock (`mapDraftLocked`) back into `TeamVenueWorkspace`,
  // otherwise dirty templates disable the editor's "save and apply/update" action.
  const teamMapsDisabled = teamMapsExternalBusy || demandBusy || fixtureBusy;
  const accessTeamId = selectedTeam?.id;
  const accessEventId = selectedEvent?.id;
  const accessUserId = user?.id;
  const scopeKey = accessUserId && accessEventId ? `${accessUserId}:${accessEventId}` : undefined;
  const [scopeRead, setScopeRead] = useState<{ key: string; value?: Awaited<ReturnType<typeof loadMyEventDayScope>> }>();
  const [scopeRetry, setScopeRetry] = useState(0);
  const dayScope = scopeRead?.key === scopeKey ? scopeRead?.value : undefined;
  const refreshDayScope = useCallback(() => setScopeRetry(value => value + 1), []);
  const refreshWorkspace = useCallback(() => setReload(value => value + 1), []);

  // Workspace Shell navigation & multi-day synchronization state
  const [personalSection, setPersonalSection] = useState<PersonalWorkspaceSection>('home');
  const [teamSection, setTeamSection] = useState<Exclude<TeamWorkspaceSection, 'maps'>>('events');
  const [eventSection, setEventSection] = useState<Exclude<EventWorkspaceSection, 'tasks' | 'reconciliation'>>('maps');
  const [daySelectionByEvent, setDaySelectionByEvent] = useState<Record<string, string>>({});
  const [calendarSync, setCalendarSync] = useState<{ eventId: string; summary: ActivityCalendarSummary } | null>(null);
  const [taskManagementDays, setTaskManagementDays] = useState<{ eventId: string; days: readonly string[] } | null>(null);
  const [shellMaps, setShellMaps] = useState<{ key: string; status: 'loading' | 'ready' | 'error'; rows: EventMapRow[] } | null>(null);

  useEffect(() => {
    setPersonalSection('home');
  }, [accessUserId]);

  useEffect(() => {
    setTeamSection('events');
  }, [accessTeamId]);

  useEffect(() => {
    setEventSection('maps');
    demandDraftOpen.current = false;
    setDemandDraft(false);
  }, [accessEventId]);

  useEffect(() => {
    if (eventSection === 'portal' && !canManageEvent) {
      setEventSection('maps');
    }
  }, [eventSection, canManageEvent]);

  useEffect(() => {
    if (pendingEvent && selectedTeam && pendingEvent.input.teamId === selectedTeam.id) {
      setTeamSection('events');
    }
  }, [pendingEvent, selectedTeam]);

  // Keep lightweight event map list loaded for the sidebar "进入现场" primary CTA
  const shellMapsKey = client && accessUserId && accessTeamId && accessEventId && !managementOnly
    ? `${accessUserId}:${accessTeamId}:${accessEventId}`
    : undefined;
  const appliedRevision = lastApplied?.eventId === accessEventId ? lastApplied?.revision : undefined;
  useEffect(() => {
    if (!client || !shellMapsKey || !accessTeamId || !accessEventId || loading || readError) return;
    const controller = new AbortController();
    setShellMaps(previous =>
      previous?.key === shellMapsKey && previous.status === 'ready'
        ? previous
        : { key: shellMapsKey, status: 'loading', rows: [] },
    );
    void loadEventMaps(client, accessTeamId, accessEventId, controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) {
          setShellMaps({ key: shellMapsKey, status: 'ready', rows });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setShellMaps({ key: shellMapsKey, status: 'error', rows: [] });
        }
      });
    return () => controller.abort();
  }, [client, shellMapsKey, accessTeamId, accessEventId, loading, readError, reload, appliedRevision]);

  const handleCalendarSync = useCallback(
    (summary: ActivityCalendarSummary | null) => {
      if (!accessEventId || !summary) {
        setCalendarSync(null);
        return;
      }
      setCalendarSync({ eventId: accessEventId, summary });
    },
    [accessEventId],
  );

  const handleSelectEventDay = useCallback(
    (date: string) => {
      if (!accessEventId) return;
      setDaySelectionByEvent(previous =>
        previous[accessEventId] === date ? previous : { ...previous, [accessEventId]: date },
      );
    },
    [accessEventId],
  );

  const handleTaskDaysLoaded = useCallback(
    (days: readonly string[]) => {
      if (!accessEventId) return;
      setTaskManagementDays(previous =>
        previous?.eventId === accessEventId && previous.days.join(',') === days.join(',')
          ? previous
          : { eventId: accessEventId, days },
      );
    },
    [accessEventId],
  );

  useEffect(() => {
    const destination = joinedTeamDestination.current;
    if (!destination || !user) return;
    if (user.id !== destination.userId || !profilePage) { joinedTeamDestination.current = null; return; }
    if (loading || busy || readError || !teams.some(team => team.id === destination.teamId && team.membershipKind === 'member')) return;
    joinedTeamDestination.current = null;
    onOpenWorkspace({ teamId: destination.teamId, eventId: null });
  }, [user, profilePage, loading, busy, readError, teams, onOpenWorkspace]);

  useEffect(() => {
    const destination = joinedEventDestination.current;
    if (!destination || !user) return;
    if (user.id !== destination.userId || !teamPage || workspaceLocation?.teamId !== destination.teamId) {
      joinedEventDestination.current = null;
      return;
    }
    if (loading || busy || readError || !events.some(activity => activity.team_id === destination.teamId && activity.id === destination.eventId)) return;
    joinedEventDestination.current = null;
    onOpenWorkspace({ teamId: destination.teamId, eventId: destination.eventId });
  }, [user, teamPage, workspaceLocation?.teamId, loading, busy, readError, events, onOpenWorkspace]);

  const rosterKey = user && selectedTeam && canCreateEvent ? `${user.id}:${selectedTeam.id}` : '';
  const roster = eventRoster?.key === rosterKey ? eventRoster : undefined;
  useEffect(() => {
    setEventOpen(false);
    setEventName('');
    setEventPassphrase('');
    setEventDates(['']);
    setEventHours([]);
    setEventLocations(emptyActivityLocations());
    setEventMemberIds([]);
    setEventError('');
  }, [rosterKey]);
  useEffect(() => {
    if (!profilePage) setSetupPassphrase('');
    if (!teamPage) setEventPassphrase('');
  }, [profilePage, teamPage]);
  useEffect(() => {
    if (!eventOpen || !teamPage || !client || !accessUserId || !accessTeamId || !rosterKey || pendingEvent) return;
    let active = true;
    setEventRoster({ key: rosterKey });
    void loadTeamMembers(client, accessUserId, accessTeamId).then(value => {
      if (!active) return;
      const members = value.members.filter(member => member.userId !== accessUserId);
      setEventRoster({ key: rosterKey, members });
      setEventMemberIds(ids => ids.filter(id => members.some(member => member.userId === id)));
    }).catch(cause => {
      if (active) setEventRoster({ key: rosterKey, error: cause instanceof Error ? cause.message : '团队成员暂时无法读取。' });
    });
    return () => { active = false; };
  }, [eventOpen, teamPage, client, accessUserId, accessTeamId, rosterKey, rosterReload, pendingEvent]);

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
    let passphrase: string | null = null;
    try {
      const persisted = readEventAttempt(window.sessionStorage, cloudConfig.projectRef, userId);
      if (persisted && !retry) {
        setPendingEvent(persisted);
        setEventName(persisted.input.eventName);
        setEventPassphrase('');
        setEventOpen(true);
        setEventError('上次创建结果尚未确认，请重试上次内容。');
        return;
      }
      if (retry && persisted && persisted.id !== retry.id) throw new Error('活动创建进度有变化，请刷新后重试。');
      if (!retry && (!selectedTeam || !canCreateEvent || !eventName.trim())) {
        setEventError('请选择你管理的团队并填写活动名称。'); return;
      }
      if (!retry && !validEventDates(eventDates)) { setEventError('请按先后顺序填写有效且不同的日期。'); return; }
      if (!retry && !roster?.members) { setEventError('请先读取团队成员名单。'); return; }
      if ((!retry || retry.input.configurePassphrase) && eventPassphrase.trim()) passphrase = normalizeAccessPassphrase(eventPassphrase);
      attempt = retry ?? { id: operationId(), userId, input: { teamId: selectedTeam!.id, eventName: eventName.trim(), priorityMode: newEventPriorityMode,
        eventDays: [...eventDates], eventHours: resolveEventHours(eventHours, eventDates.length), memberIds: [...eventMemberIds].sort(),
        locations: normalizeActivityLocations(eventLocations, eventDates), ...(passphrase ? { configurePassphrase: true } : {}) } };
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
      const result = attempt.input.locations
        ? await client.rpc(attempt.input.configurePassphrase ? 'create_team_event_with_halls_and_passphrase' : 'create_team_event_with_halls', {
          ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours, p_member_ids: attempt.input.memberIds,
          ...activityLocationArguments(attempt.input.locations), ...(attempt.input.configurePassphrase ? { p_passphrase: passphrase } : {}),
        }).setHeader('Authorization', await mapRequestBearer(client, attempt.userId))
        : attempt.input.memberIds
        ? await client.rpc('create_team_event_with_members', { ...args, p_days: attempt.input.eventDays,
          p_hours: attempt.input.eventHours, p_member_ids: attempt.input.memberIds })
        : attempt.input.eventHours
        ? await client.rpc('create_team_event_with_schedule', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
        : attempt.input.eventDays
          ? await client.rpc('create_team_event_with_days', { ...args, p_days: attempt.input.eventDays })
          : await client.rpc('create_team_event', args);
      if (!current()) return;
      if (result.error) {
        const passphraseError = attempt.input.configurePassphrase ? activityCreationPassphraseError(result.error) : undefined;
        if (canClearRejectedEventAttempt(Boolean(retry), result.status, result.error.code)) {
          // A definite first response rejects this attempt. A replay failure cannot prove an earlier lost response did not commit.
          clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setPendingEvent(null);
          if (result.error.code === '40001') {
            setEventError('团队成员已有变化。请核对重新读取的名单后提交。');
            setRosterReload(value => value + 1);
          } else {
            setEventError(passphraseError ?? (result.error.code === '42501' ? '你目前没有权限在这个团队新建活动，请刷新后核对。'
              : ['PGRST202', '42883'].includes(result.error.code) ? '活动创建暂时不可用，请稍后重试。'
                : activityLocationError(result.error.code) ?? '活动未建立，请检查名称、举办日期、所选展厅和成员后重试。'));
          }
        } else setEventError(passphraseError ?? (result.error.code === '42501' ? '你目前无权核对这次创建。原操作已保留，请确认团队权限后再重试。' : '尚未收到明确的创建结果。请重试上次内容，避免重复建立。'));
        return;
      }
      const value = result.data;
      if (attempt.input.configurePassphrase && passphrase === null && value === null) {
        setEventError('暂时没有查到上次的创建记录。请填写合言葉，使用同一次创建操作重试。');
        return;
      }
      if (!value || value.teamId !== attempt.input.teamId || typeof value.eventId !== 'string' || !value.eventId || typeof value.duplicate !== 'boolean') {
        setEventError('创建结果尚未确认，请重试上次内容。'); return;
      }
      if (attempt.input.priorityMode && attempt.input.priorityMode !== 'three_tier') {
        try {
          await updateEventPriorityMode(client, { teamId: value.teamId, eventId: value.eventId, userId }, attempt.input.priorityMode, new AbortController().signal, attempt.id);
        } catch {
          if (current()) setEventError('活动已建立。优先级模式尚未确认，可核对上次创建以重试。');
          return;
        }
        if (!current()) return;
      }
      setNewEventPriorityMode('three_tier');
      try { clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt); }
      catch { setEventMessage('活动已建立；浏览器暂时无法清除进度，下次进入可核对同一次操作。'); }
      setPendingEvent(null);
      setEventOpen(false);
      setEventName('');
      setEventPassphrase('');
      setEventDates(['']);
      setEventHours([]);
      setEventLocations(emptyActivityLocations());
      setEventMemberIds([]);
      setEventMessage(value.duplicate ? '已找到上次建立的活动。' : '活动已建立。');
      retainedSelection.current = { userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新活动，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      setReload(value => value + 1);
      onOpenWorkspace({ teamId: value.teamId, eventId: value.eventId });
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
    if (!joined.eventId && profilePage) joinedTeamDestination.current = { userId: user.id, teamId: joined.teamId };
    const value = !joined.eventId && selectedEvent?.team_id === joined.teamId
      ? { ...joined, eventId: selectedEvent.id }
      : joined;
    retainedSelection.current = { userId: user.id, value };
    setSelectionMessage('');
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, value); }
    catch { setSelectionMessage('加入成功，本次选择有效；下次打开页面时请重新选择。'); }
    setMessage(joined.eventId ? '已加入活动。' : '已加入团队。');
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
    setMessage('云端测试活动和两张展厅地图已就绪，可从团队的活动列表进入。');
    setReload(value => value + 1);
  }

  function teamMaps(day?: ActivityDayContext) {
    if (!client || !user || !selectedTeam || cloudConfig.status !== 'configured' ||
      (selectedTeam.membershipKind === 'event_guest' && !canManageEvent)) return null;
    const mapAccessKey = `${selectedTeam.membershipKind}:${selectedTeam.role}:${selectedEvent?.role}`;
    return <TeamVenueWorkspace key={`venues:${user.id}:${selectedTeam.id}:${mapAccessKey}`} client={client} userId={user.id} team={selectedTeam} activity={selectedEvent}
      activityDay={day} activityView={!managementOnly && Boolean(selectedEvent)} scope={`${cloudConfig.projectRef}:${user.id}:${selectedTeam.id}`} disabled={teamMapsDisabled}
      mapWorkspace={mapWorkspace} onMapWorkspaceChange={open => {
        if (open && workspaceLocation) chooseWorkspace(workspaceLocation);
        onMapWorkspaceChange(open);
      }}
      appliedMapId={lastApplied?.eventId === selectedEvent?.id ? lastApplied?.mapId : undefined}
      onMapApplied={(eventId, mapId) => setLastApplied(previous => ({ eventId, mapId, revision: (previous?.revision ?? 0) + 1 }))}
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

  const userFormalTeams = formalTeams(teams);
  const activeScope: WorkspaceScope = resolveWorkspaceScope({
    hasTaskManagement: Boolean(taskManagement),
    hasEvent: Boolean(selectedEvent),
    hasPreviewEvent: Boolean(previewEventId),
    hasTeam: teamPage && Boolean(selectedTeam),
    hasTeamMaps: Boolean(teamMapsTeamId),
    managementOnly,
  });

  const activeCalendarSummary = accessEventId && calendarSync?.eventId === accessEventId ? calendarSync.summary : null;
  const activeTaskDays = accessEventId && taskManagementDays?.eventId === accessEventId ? taskManagementDays.days : null;
  const numberedEventDays: readonly { date: string; number: number }[] = taskManagement
    ? (activeTaskDays ?? activeCalendarSummary?.numberedDays.map(item => item.date) ?? []).map((date, index) => ({
      date,
      number: index + 1,
    }))
    : activeCalendarSummary?.numberedDays ?? [];

  const storedDayChoice = accessEventId ? daySelectionByEvent[accessEventId] : undefined;
  const {
    preferredCalendarDay: preferredEventDay,
    activeEventDay,
    taskDayFilter: activeTaskDayFilter,
    fieldDay: effectiveFieldDay,
  } = resolveSharedEventDayState({
    storedChoice: storedDayChoice,
    numberedDays: numberedEventDays,
    taskManagement: Boolean(taskManagement),
    calendarActiveDay: activeCalendarSummary?.activeDay,
    hasCalendarSummary: Boolean(activeCalendarSummary),
  });
  const effectiveFieldDayNumber = effectiveFieldDay
    ? numberedEventDays.find(option => option.date === effectiveFieldDay)?.number ?? activeCalendarSummary?.activeNumber
    : activeCalendarSummary?.activeNumber;

  const activeShellMaps = shellMapsKey && shellMaps?.key === shellMapsKey ? shellMaps : null;
  const preferredMapId =
    lastApplied?.eventId === selectedEvent?.id
      ? lastApplied?.mapId
      : lastFieldMap?.teamId === selectedTeam?.id && lastFieldMap?.eventId === selectedEvent?.id
        ? lastFieldMap?.mapId
        : undefined;
  const fieldEntry = resolveEventFieldEntry(activeShellMaps?.rows ?? [], effectiveFieldDay, preferredMapId);

  const canSwitchSection = !(busy || accessDraft);

  function switchScope(next: WorkspaceScope) {
    if (!canSwitchSection) return;
    if (next === 'personal') {
      setPersonalSection('home');
      onProfile();
      return;
    }
    if (next === 'team') {
      const targetTeamId = resolveTargetTeamId(teams, selectedTeam?.id, selection);
      if (!targetTeamId) return;
      setTeamSection('events');
      onOpenWorkspace({ teamId: targetTeamId, eventId: null });
      return;
    }
    const targetEvent = resolveTargetEventSelection(events, selectedTeam?.id, selectedEvent?.id, selection);
    if (!targetEvent) return;
    onOpenWorkspace(targetEvent);
  }

  function openEventSection(section: Exclude<EventWorkspaceSection, 'tasks' | 'reconciliation'>) {
    if (!canSwitchSection || !selectedTeam || !selectedEvent) return;
    setEventSection(section);
    if (taskManagement) {
      chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
      onOpenWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
    }
  }

  function openTeamSection(section: TeamWorkspaceSection) {
    if (!canSwitchSection || !selectedTeam) return;
    if (section === 'maps') {
      onOpenTeamMaps(selectedTeam.id);
      return;
    }
    setTeamSection(section);
    if (teamMapsTeamId || selectedEvent || taskManagement) {
      onOpenWorkspace({ teamId: selectedTeam.id, eventId: null });
    }
  }

  const userDisplayName = user ? accountDisplayName(user) || user.email || '我的账号' : '正在确认…';
  const userInitial = [...userDisplayName][0] ?? 'ソ';
  const userSubtitle = selectedEvent?.role
    ? `活动${eventRoleLabels[selectedEvent.role]}`
    : selectedTeam
      ? workspaceTeamLabel(selectedTeam)
      : '个人账号';

  // Context entity picker options (Base UI Menu in left sidebar)
  const contextGroups: WorkspaceShellContextGroup[] = [];
  if (activeScope === 'event') {
    contextGroups.push({
      label: '已加入的活动',
      options: events.map(activity => {
        const hostTeam = teams.find(team => team.id === activity.team_id);
        return {
          id: `event:${activity.id}`,
          label: activity.name,
          meta: hostTeam?.name,
          badge: eventLabels[activity.status] ?? activity.status,
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: activity.id === selectedEvent?.id,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        };
      }),
    });
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: '切换团队',
        options: userFormalTeams.map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: teamRoleLabels[team.role],
          badgeTone: 'neutral',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
  } else if (activeScope === 'team') {
    contextGroups.push({
      label: '我的团队',
      options: userFormalTeams.map(team => ({
        id: `team:${team.id}`,
        label: team.name,
        badge: teamRoleLabels[team.role],
        badgeTone: 'neutral',
        selected: team.id === selectedTeam?.id,
        onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
      })),
    });
    if (selectedEvents.length > 0) {
      contextGroups.push({
        label: '当前团队活动',
        options: selectedEvents.map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          badge: eventLabels[activity.status] ?? activity.status,
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          selected: false,
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        })),
      });
    }
  } else {
    if (userFormalTeams.length > 0) {
      contextGroups.push({
        label: '我的团队',
        options: userFormalTeams.map(team => ({
          id: `team:${team.id}`,
          label: team.name,
          badge: teamRoleLabels[team.role],
          badgeTone: 'neutral',
          onSelect: () => onOpenWorkspace({ teamId: team.id, eventId: null }),
        })),
      });
    }
    if (events.length > 0) {
      contextGroups.push({
        label: '已加入的活动',
        options: events.map(activity => ({
          id: `event:${activity.id}`,
          label: activity.name,
          meta: teams.find(team => team.id === activity.team_id)?.name,
          badge: eventLabels[activity.status] ?? activity.status,
          badgeTone: activity.status === 'active' ? 'ok' : 'info',
          onSelect: () => onOpenWorkspace({ teamId: activity.team_id, eventId: activity.id }),
        })),
      });
    }
  }

  const contextEyebrow = managementOnly
    ? '跨活动地图工具'
    : activeScope === 'event'
      ? selectedTeam && selectedEvent
        ? `${selectedTeam.name} · ${eventLabels[selectedEvent.status] ?? selectedEvent.status}`
        : selectedTeam
          ? `${selectedTeam.name} · 活动预览`
          : '活动工作区'
      : activeScope === 'team'
        ? selectedTeam
          ? `团队工作区 · ${workspaceTeamLabel(selectedTeam)}`
          : '团队工作区'
        : '个人工作台 · 跨团队视角';

  const contextTitle = managementOnly
    ? selectedEvent?.name ?? selectedTeam?.name ?? '地图与模板'
    : activeScope === 'event'
      ? selectedEvent?.name ?? '活动预览'
      : activeScope === 'team'
        ? selectedTeam?.name ?? '选择团队'
        : userDisplayName;

  // Prominent Sidebar Primary CTA: "进入现场" in Event scope
  let primaryCta: WorkspaceShellPrimaryCta | undefined;
  if (!managementOnly && selectedTeam && selectedEvent && activeScope === 'event') {
    const mapsLoading = !activeShellMaps || activeShellMaps.status === 'loading';
    if (mapsLoading) {
      primaryCta = {
        title: '进入现场',
        subtitle: '正在读取当天地图…',
        icon: Zap,
        live: false,
        disabled: true,
        onClick: () => {},
      };
    } else if (fieldEntry.map) {
      const targetMap = fieldEntry.map;
      const dayPrefix = effectiveFieldDayNumber ? `第 ${effectiveFieldDayNumber} 天 · ` : '';
      const hallLabel = targetMap.hall?.name || targetMap.name;
      primaryCta = {
        title: '进入现场',
        subtitle: `${dayPrefix}${hallLabel}`,
        icon: Zap,
        live: true,
        disabled: busy,
        onClick: () => onEventField({ teamId: selectedTeam.id, eventId: selectedEvent.id, mapId: targetMap.id }),
      };
    } else {
      primaryCta = {
        title: '进入现场',
        subtitle: effectiveFieldDayNumber ? `第 ${effectiveFieldDayNumber} 天未套用地图` : '前往活动地图套用模板',
        icon: Zap,
        live: false,
        disabled: busy,
        onClick: () => openEventSection('maps'),
      };
    }
  }

  // Primary navigation list per scope (aligned with Draft PR #7 parallel 1-level nav)
  let navSectionLabel = '个人区';
  let navItems: WorkspaceShellNavItem[] = [];
  let secondaryNavLabel: string | undefined;
  let secondaryNavItems: WorkspaceShellNavItem[] | undefined;

  if (managementOnly) {
    navSectionLabel = '地图工具';
    navItems = [
      {
        id: 'legacy-maps',
        label: '地图与模板',
        icon: MapPin,
        active: true,
        onSelect: () => {},
      },
      {
        id: 'back-profile',
        label: '返回个人档案',
        icon: UserRound,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onProfile,
      },
    ];
  } else if (activeScope === 'event' && selectedTeam && selectedEvent) {
    navSectionLabel = '活动导航';
    const hasMembersView = Boolean(
      canManageEvent ||
      dayScope?.full ||
      (dayScope && dayScope.visibleDays.length > 0) ||
      (selectedTeam.membershipKind === 'member' && dayScope && !dayScope.full),
    );
    const activeTaskTab = taskManagement?.tab ?? 'tasks';
    navItems = [
      ...(canManageEvent
        ? [
          {
            id: 'event-tasks',
            label: '任务管理',
            icon: ListTodo,
            active: Boolean(taskManagement) && (activeTaskTab === 'tasks' || activeTaskTab === 'log'),
            disabled: !canSwitchSection,
            onSelect: () => {
              chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
              onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' });
            },
          },
          {
            id: 'event-reconciliation',
            label: '对照结算',
            icon: ReceiptText,
            active: Boolean(taskManagement) && activeTaskTab === 'reconciliation',
            disabled: !canSwitchSection,
            onSelect: () => {
              chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
              onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'reconciliation' });
            },
          },
          {
            id: 'event-portal',
            label: '客户分享',
            icon: Link2,
            active: !taskManagement && eventSection === 'portal',
            disabled: !canSwitchSection,
            onSelect: () => openEventSection('portal'),
          },
        ]
        : []),
      {
        id: 'event-maps',
        label: '活动地图',
        icon: MapPin,
        badge: activeShellMaps?.status === 'ready' && fieldEntry.dayMapCount > 0 ? `${fieldEntry.dayMapCount}张` : undefined,
        active: !taskManagement && eventSection === 'maps',
        disabled: !canSwitchSection,
        onSelect: () => openEventSection('maps'),
      },
      {
        id: 'event-import',
        label: canManageEvent ? '需求导入' : '当天待办',
        icon: FileInput,
        badge: demandDraft ? '草稿' : undefined,
        badgeTone: demandDraft ? 'warn' : undefined,
        active: !taskManagement && eventSection === 'import',
        disabled: !canSwitchSection,
        onSelect: () => openEventSection('import'),
      },
      ...(hasMembersView
        ? [
          {
            id: 'event-members',
            label: dayScope && !dayScope.full && !canManageEvent ? '名册与提醒' : '成员权限',
            icon: Users,
            active: !taskManagement && eventSection === 'members',
            disabled: !canSwitchSection,
            onSelect: () => openEventSection('members'),
          },
        ]
        : []),
      {
        id: 'event-schedule',
        label: '日程设定',
        icon: CalendarDays,
        badge: numberedEventDays.length > 0 ? `${numberedEventDays.length}日` : undefined,
        active: !taskManagement && eventSection === 'schedule',
        disabled: !canSwitchSection,
        onSelect: () => openEventSection('schedule'),
      },
    ];
  } else if (activeScope === 'event') {
    navSectionLabel = '活动预览';
    navItems = [
      {
        id: 'event-preview',
        label: '活动信息预览',
        icon: CalendarDays,
        active: true,
        onSelect: () => {},
      },
      ...(selectedTeam && selectedTeam.membershipKind === 'member'
        ? [
          {
            id: 'back-team',
            label: '返回团队目录',
            icon: Users,
            active: false,
            disabled: !canSwitchSection,
            onSelect: () => onOpenWorkspace({ teamId: selectedTeam.id, eventId: null }),
          },
        ]
        : []),
    ];
  } else if (activeScope === 'team' && selectedTeam) {
    navSectionLabel = '团队管理';
    navItems = [
      {
        id: 'team-events',
        label: '团队活动目录',
        icon: CalendarDays,
        badge: selectedEvents.length > 0 ? String(selectedEvents.length) : undefined,
        active: !teamMapsTeamId && teamSection === 'events',
        disabled: !canSwitchSection,
        onSelect: () => openTeamSection('events'),
      },
      {
        id: 'team-maps',
        label: '可复用地图模板库',
        icon: MapPin,
        active: Boolean(teamMapsTeamId),
        disabled: !canSwitchSection,
        onSelect: () => openTeamSection('maps'),
      },
      {
        id: 'team-members',
        label: '正式成员与合言葉',
        icon: Users,
        active: !teamMapsTeamId && teamSection === 'members',
        disabled: !canSwitchSection,
        onSelect: () => openTeamSection('members'),
      },
    ];
  } else {
    navSectionLabel = '个人区';
    navItems = [
      {
        id: 'personal-home',
        label: '个人档案与目录',
        icon: UserRound,
        badge: events.length > 0 ? `${events.length}场` : undefined,
        active: personalSection === 'home',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('home'),
      },
      {
        id: 'personal-appearance',
        label: '外观与本机偏好',
        icon: Palette,
        badge: APPEARANCE_THEME_META[appearance.theme].label,
        badgeTone: 'accent',
        active: personalSection === 'appearance',
        disabled: !canSwitchSection,
        onSelect: () => setPersonalSection('appearance'),
      },
    ];
    secondaryNavLabel = '演练与说明';
    secondaryNavItems = [
      {
        id: 'quick-demo',
        label: '手机现场演练',
        icon: Smartphone,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onDemo,
      },
      {
        id: 'quick-overview',
        label: '系统说明与工具',
        icon: LayoutDashboard,
        active: false,
        disabled: !canSwitchSection,
        onSelect: onNavigateOverview,
      },
    ];
  }

  // Topbar breadcrumbs
  const activeNavLabel = navItems.find(item => item.active)?.label ?? '工作区';
  const breadcrumbs: WorkspaceShellBreadcrumbItem[] = [];
  if (managementOnly) {
    breadcrumbs.push({ label: 'ソクバイ', onClick: onProfile });
    breadcrumbs.push({ label: '地图与模板' });
  } else if (activeScope === 'event') {
    if (selectedTeam) {
      breadcrumbs.push({
        label: selectedTeam.name,
        onClick:
          selectedTeam.membershipKind === 'member'
            ? () => onOpenWorkspace({ teamId: selectedTeam.id, eventId: null })
            : undefined,
      });
    }
    if (selectedEvent) {
      breadcrumbs.push({
        label: selectedEvent.name,
        onClick: taskManagement || eventSection === 'portal' ? () => openEventSection('maps') : undefined,
      });
    }
    breadcrumbs.push({ label: activeNavLabel });
  } else if (activeScope === 'team') {
    breadcrumbs.push({ label: '个人档案', onClick: onProfile });
    if (selectedTeam) breadcrumbs.push({ label: selectedTeam.name });
    breadcrumbs.push({ label: activeNavLabel });
  } else {
    breadcrumbs.push({ label: 'ソクバイ' });
    breadcrumbs.push({ label: activeNavLabel });
  }

  // Global Multi-Day Linked Switcher in Topbar (Event Scope)
  let topbarDays:
    | { label?: string; options: readonly WorkspaceShellDayOption[]; undatedLabel?: string }
    | undefined;
  if (
    shouldShowEventTopbarDays({
      managementOnly,
      hasSelectedEvent: Boolean(selectedEvent),
      activeScope,
      taskManagement: Boolean(taskManagement),
      eventSection,
    })
  ) {
    if (taskManagement && numberedEventDays.length > 0) {
      topbarDays = {
        label: '全域活动日程切换',
        options: [
          {
            id: 'all',
            label: '全部',
            active: !activeTaskDayFilter,
            disabled: busy,
            onSelect: () => handleSelectEventDay('all'),
          },
          ...numberedEventDays.map(option => ({
            id: option.date,
            label: `第 ${option.number} 天`,
            dateLabel: formatShellDayShortDate(option.date),
            active: activeTaskDayFilter === option.date,
            disabled: busy,
            onSelect: () => handleSelectEventDay(option.date),
          })),
        ],
      };
    } else if (!taskManagement && numberedEventDays.length > 0) {
      topbarDays = {
        label: '全域活动日程切换',
        options: numberedEventDays.map(option => ({
          id: option.date,
          label: `第 ${option.number} 天`,
          dateLabel: formatShellDayShortDate(option.date),
          active: activeEventDay === option.date,
          disabled: busy || Boolean(activeCalendarSummary?.disabled),
          onSelect: () => handleSelectEventDay(option.date),
        })),
      };
    } else if (activeCalendarSummary?.undated) {
      topbarDays = {
        options: [],
        undatedLabel: '第 1 天 · 日期待定',
      };
    }
  }

  function renderInShell(content: ReactNode, options?: { wide?: boolean }) {
    return (
      <WorkspaceShell
        brandHref="#environment"
        brandAriaLabel="ソクバイ个人档案"
        onBrandClick={() => {
          setPersonalSection('home');
          onProfile();
        }}
        navigationLocked={busy || accessDraft}
        scope={
          managementOnly
            ? undefined
            : {
              value: activeScope,
              canTeam: userFormalTeams.length > 0,
              canEvent: events.length > 0,
              onChange: switchScope,
            }
        }
        context={{
          eyebrow: contextEyebrow,
          title: contextTitle,
          groups: contextGroups,
          emptyLabel: '加入或创建团队与活动后可在此快速切换',
        }}
        primaryCta={primaryCta}
        navSectionLabel={navSectionLabel}
        navItems={navItems}
        secondaryNavLabel={secondaryNavLabel}
        secondaryNavItems={secondaryNavItems}
        user={{
          name: userDisplayName,
          subtitle: userSubtitle,
          initial: userInitial,
          avatarUrl: userAvatarUrl,
          onClick: () => {
            setPersonalSection('home');
            onProfile();
          },
        }}
        versionLabel={`v${appVersion}`}
        breadcrumbs={breadcrumbs}
        days={topbarDays}
        wide={options?.wide}
        alertMessage={navigationError || undefined}
      >
        {content}
      </WorkspaceShell>
    );
  }

  if (taskManagement) {
    const team = teams.find(candidate => candidate.id === taskManagement.teamId);
    const activity = events.find(candidate => candidate.id === taskManagement.eventId && candidate.team_id === taskManagement.teamId);
    const allowed = team && activity && isEventManager(activity.role);
    if (client && user && !loading && !readError && allowed) {
      return renderInShell(
        <Suspense fallback={<p className="environment-loading" role="status">正在打开任务管理…</p>}>
          <TaskManagementPage
            key={`${user.id}:${team.id}:${activity.id}`}
            client={client}
            userId={user.id}
            teamId={team.id}
            eventId={activity.id}
            eventName={activity.name}
            embedded
            controlledPage={taskManagement.tab ?? 'tasks'}
            onPageChange={tab => onTaskManagement({ teamId: team.id, eventId: activity.id, tab })}
            externalDay={activeTaskDayFilter}
            onDayChange={nextDay => handleSelectEventDay(nextDay || 'all')}
            onDaysLoaded={handleTaskDaysLoaded}
            onOpenPortalLinks={() => openEventSection('portal')}
            onBack={() => {
              chooseWorkspace({ teamId: team.id, eventId: activity.id });
              onCloseTaskManagement();
            }}
          />
        </Suspense>,
        { wide: true },
      );
    }
    return renderInShell(<section className="panel">
      <h1>任务管理</h1>
      {loading ? <p role="status">正在确认活动权限…</p>
        : <p role="alert">{readError || '当前账号无法管理这场活动。'}</p>}
      {readError && <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>重试</button>}
      <button type="button" className="text-button" onClick={onCloseTaskManagement}>返回活动工作区</button>
    </section>);
  }

  if (teamMapsTeamId) {
    return renderInShell(<div className="environment-page">
      {loading ? <p className="environment-loading" role="status">正在确认团队权限…</p>
        : readError ? <section className="panel">
          <p className="environment-error" role="alert">{readError}</p>
          <button type="button" className="secondary" onClick={refreshWorkspace}>重新读取</button>
        </section>
        : selectedTeam && client && user && cloudConfig.status === 'configured' ? teamMaps()
        : <p className="environment-error" role="alert">当前账号无法进入此团队的地图管理。</p>}
    </div>);
  }

  return renderInShell(<div className={`environment-page${managementOnly ? ' environment-page--management' : ''}`}>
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
      {invitation}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {message && <p className="environment-message" role="status">{message}</p>}
      {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
      {eventMessage && <p className="environment-message" role="status">{eventMessage}</p>}
      {loading || !user ? <p className="environment-loading" role="status">正在确认账号与活动权限…</p>
        : readError && !profilePage ? <section className="panel"><p className="environment-error" role="alert">{readError}</p>
          <button type="button" className="secondary" onClick={refreshWorkspace}>重新读取</button></section>
        : profilePage && client ? (
          personalSection === 'appearance' ? (
            <div className="ws-appearance-view">
              <header className="ws-section-header">
                <div>
                  <h1>外观与本机偏好</h1>
                  <p>动态 OKLCH 主题色与浅／深色彩模式保存在当前浏览器，不会写入云端数据库或影响手机现场端。</p>
                </div>
              </header>
              <div className="ws-appearance-page">
                <AppearanceSwitcher variant="panel" scene="crisp" />
                <section
                  data-ui-root=""
                  data-ui-scene="crisp"
                  className="ui-card flex flex-col gap-3.5 p-5 text-ink"
                  aria-label="双场景视觉预设与设备选项"
                >
                  <div>
                    <h2 className="text-base font-semibold tracking-tight text-ink">当前状态与双场景预设</h2>
                    <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                      同一套 OKLCH 动态主题会自动适配桌面管理与手机现场两种交互密度。
                    </p>
                  </div>
                  <div className="grid gap-2">
                    <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
                      <span className="text-ink-muted">当前主题色</span>
                      <strong className="font-semibold text-ink">
                        {APPEARANCE_THEME_META[appearance.theme].label} · {APPEARANCE_THEME_META[appearance.theme].note}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
                      <span className="text-ink-muted">色彩模式</span>
                      <strong className="font-semibold text-ink">
                        {APPEARANCE_MODE_META[appearance.mode].label}（当前：{appearance.resolvedMode === 'dark' ? '深色' : '浅色'}）
                      </strong>
                    </div>
                  </div>
                  <div className="grid gap-2.5">
                    <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-xs font-semibold text-ink">桌面／管理工作区</strong>
                        <span className="rounded-ui-pill bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-soft-fg">
                          风格 {APPEARANCE_SCENE_META.crisp.code} · {APPEARANCE_SCENE_META.crisp.label}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-ink-muted">
                        1px 精密细框、毛玻璃导航栏与清晰的多日全局对照视野。
                      </p>
                    </div>
                    <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-xs font-semibold text-ink">手机现场端（#field）</strong>
                        <span className="rounded-ui-pill bg-surface-high px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                          风格 {APPEARANCE_SCENE_META.expressive.code} · {APPEARANCE_SCENE_META.expressive.label}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-ink-muted">
                        大圆角色块与高容错单手触控，保留原有手势与三档详情抽屉骨架。
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-3">
                    <a className="text-xs font-medium text-accent hover:underline" href="#fixture">订单图片演练</a>
                    <a className="text-xs font-medium text-accent hover:underline" href="#import">需求导入演练</a>
                  </div>
                </section>
                <section className="panel col-span-full" aria-label="安装应用到设备">
                  <InstallApp />
                </section>
              </div>
            </div>
          ) : <>
            <div className="ws-profile-grid">
              <div className="ws-profile-main">
                <PersonalProfile
                  key={user.id}
                  client={client}
                  user={user}
                  onUpdated={updated => {
                    if (updated.id === verifiedUserId.current) setUser(updated);
                  }}
                  onAvatarUpdated={(updatedUserId, avatarPath, blob) => {
                    if (updatedUserId !== verifiedUserId.current) return;
                    const nextKey = avatarPath ? `${updatedUserId}:${avatarPath}` : undefined;
                    expectedAvatarKeyRef.current = nextKey;
                    if (!nextKey) {
                      replaceUserAvatar(undefined);
                      return;
                    }
                    if (blob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                      replaceUserAvatar({ key: nextKey, url: URL.createObjectURL(blob) });
                    }
                  }}
                  onBusyChange={onProfileBusy}
                  onEditChange={onProfileFormOpen}
                />
                <div className="ws-profile-actions-bar">
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy || accessDraft} onClick={refreshWorkspace}>
                    <RefreshCw size={14} aria-hidden="true" />刷新
                  </Button>
                  <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={signOut}>
                    <LogOut size={14} aria-hidden="true" />退出登录
                  </Button>
                </div>
              </div>
              <AppearanceSwitcher variant="panel" scene="crisp" />
            </div>
            {readError ? <p className="environment-error" role="alert">{readError}</p> : <ProfileDirectory key={user.id} teams={teams} events={events} disabled={busy}
              onTeam={teamId => onOpenWorkspace({ teamId, eventId: null })}
              onEvent={(teamId, eventId) => onOpenWorkspace({ teamId, eventId })} />}
            {pendingEvent && <p className="environment-message" role="status">「{pendingEvent.input.eventName}」的创建结果待核对。
              <button type="button" className="text-button" disabled={busy}
                onClick={() => onOpenWorkspace({ teamId: pendingEvent.input.teamId, eventId: null })}>返回原团队</button>
            </p>}
            <section className="panel environment-setup">
              <button type="button" className="environment-setup-toggle" disabled={busy} aria-expanded={setupOpen}
                aria-controls="workspace-setup-form" onClick={() => {
                  setSetupOpen(value => !value);
                  if (setupOpen) setSetupPassphrase('');
                  setSetupInput(current => current.displayName ? current : { ...current, displayName: accountDisplayName(user) });
                  setSetupError('');
                }}><Plus size={17} /><span>创建团队与首场活动</span><ChevronDown size={15} /></button>
              {setupOpen && <form id="workspace-setup-form" className="environment-setup-form" onSubmit={event => { event.preventDefault(); void createWorkspace(pendingAttempt ?? undefined); }}>
                <label>团队名称<input required maxLength={120} value={setupInput.teamName} onChange={event => editSetup('teamName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="例如，同一跑摊组" /></label>
                <PriorityModeSelect value={setupInput.priorityMode ?? 'three_tier'} disabled={busy || Boolean(pendingAttempt)}
                  onChange={priorityMode => setSetupInput(input => ({ ...input, priorityMode }))} />
                <label>首场活动名称<input required maxLength={200} value={setupInput.eventName} onChange={event => editSetup('eventName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="例如，冬季即売会" /></label>
                {(!pendingAttempt || pendingAttempt.input.configurePassphrase) && <ActivityCreationPassphraseField
                  value={setupPassphrase} pending={Boolean(pendingAttempt)} disabled={busy} onChange={value => {
                    if (!pendingAttempt) setupAttempt.current = null;
                    setSetupPassphrase(value);
                    setSetupError('');
                  }} />}
                {(!pendingAttempt || pendingAttempt.input.eventDays) && <ActivityDateFields dates={pendingAttempt?.input.eventDays ?? setupInput.eventDays ?? ['']}
                  hours={pendingAttempt ? pendingAttempt.input.eventHours?.map(hours => hours ?? blankDayHours) : setupHours}
                  onHoursChange={hours => { setupAttempt.current = null; setSetupHours(hours); setSetupError(''); setSetupMessage(''); }}
                  disabled={busy || Boolean(pendingAttempt)} onChange={dates => {
                    setupAttempt.current = null;
                    setSetupLocations(value => carryActivityHallSelections(value, setupInput.eventDays ?? [], dates));
                    setSetupInput(current => ({ ...current, eventDays: dates })); setSetupError(''); setSetupMessage('');
                  }} />}
                {!pendingAttempt && <ActivityLocationFields dates={setupInput.eventDays ?? []} value={setupLocations} disabled={busy}
                  onChange={value => { setupAttempt.current = null; setSetupLocations(value); setSetupError(''); }} />}
                <label>团队内显示名<input required maxLength={80} value={setupInput.displayName} onChange={event => editSetup('displayName', event.target.value)}
                  disabled={busy || Boolean(pendingAttempt)} autoComplete="nickname" /></label>
                {pendingAttempt && <p className="environment-setup-uncertain">重试会核对上次提交，保留原团队和活动资料。</p>}
                <button className="primary" disabled={busy}>{creating ? '正在创建…' : pendingAttempt ? '核对上次创建' : '建立团队与活动'}</button>
              </form>}
              {setupError && <p className="environment-error" role="alert">{setupError}</p>}
              {setupMessage && <p className="environment-message" role="status">{setupMessage}</p>}
            </section>
          </>
        ) : teamPage && client && selectedTeam ? (
          teamSection === 'events' ? <>
            <TeamDirectory key={`${user.id}:${selectedTeam.id}`} client={client} userId={user.id} team={selectedTeam}
              events={selectedEvents} disabled={busy && !directoryBusy} onRenamed={refreshWorkspace}
              onEvent={(teamId, eventId, withoutAccess) => {
                if (withoutAccess) setEvents(current => current.filter(activity => activity.team_id !== teamId || activity.id !== eventId));
                onOpenWorkspace({ teamId, eventId });
              }}
              onJoined={joined => {
                if (joined.eventId) joinedEventDestination.current = { userId: user.id, teamId: joined.teamId, eventId: joined.eventId };
                joinedByPassphrase(joined);
              }}
              onOpenMaps={() => onOpenTeamMaps(selectedTeam.id)}
              onBusyChange={onDirectoryBusy} />
            {canCreateEvent && <section className="panel environment-new-activity">
              <Button variant="secondary" size="sm" scene="crisp" disabled={busy || Boolean(pendingEvent && pendingEvent.input.teamId !== selectedTeam.id)}
                aria-expanded={eventOpen || pendingEvent?.input.teamId === selectedTeam.id} onClick={() => {
                  if (pendingEvent) return;
                  if (eventOpen) setEventPassphrase('');
                  setEventOpen(value => !value);
                }}>
                <Plus size={15} aria-hidden="true" />新建活动
              </Button>
              {(eventOpen || pendingEvent?.input.teamId === selectedTeam.id) && (!pendingEvent || pendingEvent.input.teamId === selectedTeam.id) &&
                <form className="environment-setup-form" onSubmit={event => { event.preventDefault(); void createEvent(pendingEvent ?? undefined); }}>
                  <label>活动名称<input required maxLength={200} value={pendingEvent?.input.eventName ?? eventName}
                    disabled={busy || Boolean(pendingEvent)} onChange={event => setEventName(event.currentTarget.value)} /></label>
                  <PriorityModeSelect value={pendingEvent ? pendingEvent.input.priorityMode ?? 'three_tier' : newEventPriorityMode}
                    disabled={busy || Boolean(pendingEvent)} onChange={setNewEventPriorityMode} />
                  {(!pendingEvent || pendingEvent.input.configurePassphrase) && <ActivityCreationPassphraseField
                    value={eventPassphrase} pending={Boolean(pendingEvent)} disabled={busy}
                    onChange={value => { setEventPassphrase(value); setEventError(''); }} />}
                  {(!pendingEvent || pendingEvent.input.eventDays) && <ActivityDateFields dates={pendingEvent?.input.eventDays ?? eventDates}
                    hours={pendingEvent ? pendingEvent.input.eventHours?.map(hours => hours ?? blankDayHours) : eventHours}
                    onHoursChange={setEventHours} disabled={busy || Boolean(pendingEvent)} onChange={dates => {
                      setEventLocations(value => carryActivityHallSelections(value, eventDates, dates));
                      setEventDates(dates); setEventError('');
                    }} />}
                  {!pendingEvent && <ActivityLocationFields client={client} userId={user.id} teamId={selectedTeam.id}
                    dates={eventDates} value={eventLocations} disabled={busy} onChange={value => { setEventLocations(value); setEventError(''); }} />}
                  {pendingEvent ? <p className="environment-setup-uncertain">重试会使用上次提交的举办日、展厅和成员选择。</p>
                    : <fieldset className="environment-member-selection" disabled={busy}>
                      <legend>选择参加活动的团队成员</legend>
                      <p>你会自动加入，初始身份为活动{eventRoleLabels[initialEventRole(selectedTeam.role)]}。所选成员也会沿用各自的团队角色。</p>
                      {roster?.error ? <><p className="environment-error" role="alert">{roster.error}</p>
                        <button type="button" className="text-button" onClick={() => setRosterReload(value => value + 1)}>重新读取名单</button></>
                        : !roster?.members ? <p role="status">正在读取团队成员…</p>
                          : roster.members.length === 0 ? <p>团队目前只有你。</p>
                            : <div className="environment-member-options">{roster.members.map(member => <label key={member.userId}>
                              <input type="checkbox" checked={eventMemberIds.includes(member.userId)} onChange={event => {
                                const checked = event.currentTarget.checked;
                                setEventMemberIds(ids => checked ? [...ids, member.userId] : ids.filter(id => id !== member.userId));
                              }} />
                              <span>{member.displayName}</span>
                              <small>活动{eventRoleLabels[initialEventRole(member.role)]}</small>
                            </label>)}</div>}
                    </fieldset>}
                  {eventError && <p className="environment-error" role="alert">{eventError}</p>}
                  <div className="environment-form-actions"><button type="submit" className="primary"
                    disabled={busy || (!pendingEvent && !roster?.members)}>{eventCreating ? '正在创建…' : pendingEvent ? '核对上次创建' : '建立活动'}</button>
                    {!pendingEvent && <button type="button" className="text-button" disabled={busy} onClick={() => {
                      setEventOpen(false);
                      setEventPassphrase('');
                    }}>取消</button>}</div>
                </form>}
            </section>}
          </> : <header className="environment-activity-heading panel">
            <div>
              <p>{workspaceTeamLabel(selectedTeam)}</p>
              <h1>{selectedTeam.name} · 正式成员与合言葉</h1>
            </div>
          </header>
        ) : selectedEvent && selectedTeam ? (
          canManageEvent && eventSection === 'portal' ? null : <header className="environment-activity-heading panel">
            <div>
              <p>{selectedTeam.name}</p>
              <h1>{selectedEvent.name}</h1>
              <div className="ws-activity-badges">
                <span className="workspace-directory-status" data-status={selectedEvent.status}
                  data-tone={selectedEvent.status === 'active' ? 'ok' : selectedEvent.status === 'prepared' ? 'info' : selectedEvent.status === 'settling' ? 'warn' : 'neutral'}>
                  {selectedEvent.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
                  {eventLabels[selectedEvent.status] ?? selectedEvent.status}
                </span>
                {selectedEvent.role && <span className="workspace-directory-role">{eventRoleLabels[selectedEvent.role]}</span>}
              </div>
            </div>
            {canManageEvent && <Button variant="tonal" size="sm" scene="crisp" disabled={busy}
              onClick={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id })}>
              <ClipboardList size={15} aria-hidden="true" />任务管理
            </Button>}
          </header>
        ) : previewEventId && selectedTeam && client ? <ActivityJoinPreview key={`${user.id}:${selectedTeam.id}:${previewEventId}`}
          client={client} userId={user.id} teamId={selectedTeam.id} eventId={previewEventId} disabled={busy && !directoryBusy}
          onJoined={joinedByPassphrase} onRefresh={refreshWorkspace} onBusyChange={onDirectoryBusy} />
          : <section className="panel"><h1>{teamPage ? '团队' : '活动'}</h1><p role="alert">当前账号无法进入此页面。</p></section>}
    </>}
    {!managementOnly && !loading && !readError && user && client && selectedEvent && dayScope && !dayScope.full && selectedTeam?.membershipKind === 'member' &&
      <ActivityJoinPreview key={`day:${user.id}:${selectedTeam.id}:${selectedEvent.id}`} client={client} userId={user.id}
        teamId={selectedTeam.id} eventId={selectedEvent.id} hasDayAccess disabled={busy && !directoryBusy}
        onJoined={joinedByPassphrase} onRefresh={refreshWorkspace} onBusyChange={onDirectoryBusy} />}
    {!loading && !readError && user && client && selectedTeam && (managementOnly || teamPage || selectedEvent) && cloudConfig.status === 'configured' && <>
      {teamPage && teamSection === 'members' && <TeamMembers key={`${user.id}:${selectedTeam.id}`}
        client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id}
        disabled={busy && !teamBusy} onAccessChange={refreshWorkspace} onBusyChange={onTeamBusy} />}
      {teamPage && teamSection === 'members' && canCreateEvent && <TeamRoutePermissions key={`route-perms:${user.id}:${selectedTeam.id}`}
        client={client} userId={user.id} teamId={selectedTeam.id}
        disabled={busy && !routePermsBusy} onAccessChange={refreshWorkspace} onBusyChange={onRoutePermsBusy} />}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'members' && <ActivityPassphraseSettings key={`event-access:${user.id}:${selectedEvent.id}`}
        client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} name={selectedEvent.name}
        disabled={busy && !accessBusy} draftCache={accessSettingsDraftCache.current} onBusyChange={onAccessBusy} onDraftChange={onAccessDraft} />}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'portal' && (
        <Suspense fallback={<p className="environment-loading" role="status">正在打开客户分享…</p>}>
          <CustomerPortalLinksPage
            key={`portal:${user.id}:${selectedTeam.id}:${selectedEvent.id}`}
            scope={{ client, teamId: selectedTeam.id, eventId: selectedEvent.id, userId: user.id }}
            eventName={selectedEvent.name}
            eventPriorityMode={selectedEvent.priorityMode ?? 'three_tier'}
            eventStatus={selectedEvent.status}
            onOpenTasks={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' })}
            onOpenReconciliation={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'reconciliation' })}
          />
        </Suspense>
      )}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'schedule' &&
        <EventPrioritySettings key={[user.id, selectedEvent.id].join('/')} client={client} userId={user.id}
          teamId={selectedTeam.id} eventId={selectedEvent.id} mode={selectedEvent.priorityMode ?? 'three_tier'} disabled={busy}
          onSaved={priorityMode => setEvents(rows => rows.map(row => row.id === selectedEvent.id ? { ...row, priorityMode } : row))} />}
      {selectedEvent && dayScope ? (
        <div
          hidden={!managementOnly && canManageEvent && eventSection === 'portal' && !mapWorkspace ? true : undefined}
          inert={!managementOnly && canManageEvent && eventSection === 'portal' && !mapWorkspace ? true : undefined}
        >
          <ActivityCalendar key={`${user.id}:${selectedTeam.id}:${selectedEvent.id}`} client={client} userId={user.id}
            teamId={selectedTeam.id} eventId={selectedEvent.id} name={selectedEvent.name} canEdit={canManageEvent}
            allowedDays={dayScope.full ? undefined : dayScope.days} onCalendarChange={refreshDayScope}
            compactDayNavigation={!managementOnly && dayScope.full && (selectedTeam.membershipKind !== 'event_guest' || canManageEvent)}
            selectedDay={preferredEventDay}
            onDaySelect={handleSelectEventDay}
            onCalendarSync={handleCalendarSync}
            showHeader={managementOnly || eventSection === 'schedule'}
            disabled={busy} onBusyChange={onCalendarBusy}>{day => <>
              {(managementOnly || eventSection === 'maps' || mapWorkspace) && teamMaps(day)}
              {(managementOnly ? selectedTeam.membershipKind === 'event_guest' : eventSection === 'maps') && <EventMaps key={`maps:${selectedEvent.id}:${day.date ?? ''}`}
                client={client} teamId={selectedTeam.id} eventId={selectedEvent.id} day={day.date} dayNumber={day.number}
                canManage={canManageEvent}
                preferredMapId={lastFieldMap?.teamId === selectedTeam.id && lastFieldMap.eventId === selectedEvent.id ? lastFieldMap.mapId : undefined}
                appliedMapId={lastApplied?.eventId === selectedEvent.id ? lastApplied.mapId : undefined}
                applicationRevision={lastApplied?.eventId === selectedEvent.id ? lastApplied.revision : undefined} disabled={busy} onEventField={onEventField} />}
              {!managementOnly && (eventSection === 'import' || demandDraft) && (
                <div hidden={eventSection !== 'import'} inert={eventSection !== 'import'}>
                  <CloudDemandImport key={`demand:${user.id}:${selectedEvent.id}`} client={client} userId={user.id}
                    teamId={selectedTeam.id} eventId={selectedEvent.id} eventName={selectedEvent.name} day={day.date} dayNumber={day.number} dayCount={day.count}
                    canManage={canManageEvent && ['draft', 'prepared', 'active'].includes(selectedEvent.status)} disabled={workspaceBusy || fixtureBusy}
                    onDraftChange={onDemandDraft} onBusyChange={onDemandBusy} />
                </div>
              )}
              {!managementOnly && eventSection === 'members' && dayScope.visibleDays.length > 0 && <>
                <EventDayRoster client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
                  days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
                <EventDayReminders client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
                  days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
              </>}
            </>}</ActivityCalendar>
        </div>
      ) : selectedEvent ? (
        !managementOnly && canManageEvent && eventSection === 'portal' ? null : <div className="panel environment-activity-calendar">
          {scopeRead?.key === scopeKey ? <><p role="alert">暂时无法核对活动日权限。</p>
            <button type="button" className="text-button" onClick={() => { setScopeRead(undefined); refreshDayScope(); }}>重新读取</button></>
            : <p role="status">正在读取活动日权限…</p>}
        </div>
      ) : managementOnly && teamMaps()}
      {!managementOnly && selectedEvent && eventSection === 'members' && dayScope?.full && <EventMembers key={`${user.id}:${selectedEvent.id}`} client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} onAccessChange={memberAccessChanged} onBusyChange={onMembersBusy} />}
      {!managementOnly && selectedEvent && eventSection === 'members' && dayScope?.full && dayScope.days.length > 0 && canManageEvent &&
        <EventDayAccessManager key={`day-access:${user.id}:${selectedEvent.id}`} client={client} userId={user.id} teamId={selectedTeam.id}
          eventId={selectedEvent.id} days={dayScope.days} onAccessChange={refreshDayScope} />}
      {teamPage && teamSection === 'events' && canCreateEvent && <details className="panel environment-practice"><summary>云端演练工具</summary>
        <CloudFixtureSetup key={`fixture:${user.id}:${selectedTeam.id}`} client={client} projectRef={cloudConfig.projectRef}
          userId={user.id} teamId={selectedTeam.id} teamName={selectedTeam.name} disabled={workspaceBusy || demandBusy}
          onReady={openCloudFixture} onBusyChange={onFixtureBusy} />
      </details>}
    </>}
    {profilePage && personalSection === 'home' && client && user && !loading && <JoinEventDay client={client} userId={user.id} onJoined={joinedByPassphrase} />}
    {!managementOnly && client && user && !loading && ((profilePage && personalSection === 'home') || (teamPage && teamSection === 'members' && canCreateEvent)) &&
      <TeamEventAccessPanel key={`access:${user.id}:${workspaceLocation?.eventId ?? workspaceLocation?.teamId ?? 'profile'}`}
        client={client} userId={user.id} mode={profilePage ? 'join' : 'settings'}
        settingsDraftCache={accessSettingsDraftCache.current}
        teamId={teamPage ? selectedTeam?.id : undefined}
        refreshKey={reload} disabled={busy && !accessBusy} onJoined={joinedByPassphrase}
        onBusyChange={onAccessBusy} onDraftChange={onAccessDraft} />}
    {profilePage && personalSection === 'home' && user && !loading && <details className="panel environment-practice">
      <summary>本机演练</summary>
      <p>在这台设备上练习订单导入和购买记录。</p>
      <div className="environment-home-links">
        <a className="text-button" href="#fixture">订单图片演练</a>
        <a className="text-button" href="#import">需求导入演练</a>
        <InstallApp />
      </div>
    </details>}
  </div>, { wide: !managementOnly && Boolean(selectedEvent && canManageEvent && eventSection === 'portal') });
}
