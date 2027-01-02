import { readEventPreferences } from '../lib/event-preferences.ts';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import RouteErrorBoundary from './RouteErrorBoundary.tsx';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  CalendarDays,
  FileInput,
  LayoutDashboard,
  Link2,
  ListTodo,
  LogOut,
  MapPin,
  MessageCircle,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import { clearLastFieldLocation, resolveOfflineLastFieldLocation } from '../lib/field-last-location.ts';
import {
  clearLegacyWorkspaceAttempt,
  readLegacyWorkspaceAttempt,
  readTeamAttempt,
  type LegacyWorkspaceAttempt,
  type TeamCreateAttempt,
  type TeamCreateInput,
} from '../lib/team-attempt.ts';
import { isActivityStatus } from '../lib/activity-lifecycle.ts';
import type { TeamEditorTabId } from '../lib/team-editor-flow.ts';
import { readEventAttempt, type EventAttempt } from '../lib/event-attempt.ts';
import { authorizeWorkspaceSelection, eventSectionChanged, isEventManager, loadAuthorizedWorkspace, readWorkspaceSelection, saveWorkspaceSelection, type EventSectionScope, type TeamRow, type EventRow, type WorkspaceSelection } from '../lib/workspace-selection.ts';
import { clearPendingInviteToken } from '../lib/member-operations.ts';
import { defaultEventMap, loadEventMaps, type EventMapLocation } from '../lib/event-maps.ts';
import {
  clearPendingCleanRoute,
  consumePendingCleanRoute,
  savePendingCleanRoute,
  type CleanRoute,
} from '../lib/clean-routes.ts';
import { consumeLoginHash, saveLoginHash } from '../lib/login-return-hash.ts';
import { getLocale, setLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, workspaceActivityStatusLabel, workspaceEventRoleLabel } from '../i18n/workspace.ts';
import { carryActivityHallSelections } from '../lib/activity-locations.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import {
  formalTeams,
  isArchivedSwitcherEvent,
  resolveEventFieldEntry,
  resolveSharedEventDayState,
  resolveTargetEventSelection,
  resolveTargetTeamId,
  resolveWorkspaceScope,
  SIDEBAR_CONTEXT_LIMIT,
  type PersonalWorkspaceSection,
  type TaskManagementLocation,
  type TeamWorkspaceSection,
  type WorkspaceScope,
} from '../lib/workspace-shell.ts';
import { AppearanceSwitcher, Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import ActivityCalendar, { type ActivityDayContext } from './ActivityCalendar.tsx';
import { ActivitySettingsPanel } from './ActivityManagementPanel.tsx';
import EventMembers from './EventMembers.tsx';
import TeamMembers from './TeamMembers.tsx';
import TeamRoutePermissions from './TeamRoutePermissions.tsx';
import TeamMembersPageHeader from './TeamMembersPageHeader.tsx';
import { EventDayAccessManager, EventDayReminders, EventDayRoster } from './EventDayAccess.tsx';
import EventMaps from './EventMaps.tsx';
import InvitationJoin, { DirectJoinCard } from './InvitationJoin.tsx';
import LoginPage from './LoginPage.tsx';
import TeamEventAccessPanel, { ActivityPassphraseSettings } from './AccessPassphrases.tsx';
import {
  createAccessSettingsDraftCache,
  describeAccessReadFailure,
  formatAuthRestoreError,
  formatWorkspaceReadError,
  isAbortError,
  joinByScopedPassphrase,
  resolveCleanRouteTarget,
  type JoinedScopedAccess,
} from '../lib/access-passphrases.ts';
import { joinDirectoryActivity } from '../lib/workspace-directory.ts';
import { loadTeamMembers, type TeamMember } from '../lib/team-members.ts';
import {
  accountAvatarPath,
  accountDisplayName,
  accountGoogleAvatarUrl,
  loadAccountAvatar,
  syncGoogleAccountAvatar,
} from '../lib/account-profile.ts';
import { checkPlatformSuperAdmin } from '../lib/platform-super-admin.ts';
import type { TaskManagementLeaveGuard } from './TaskManagementPage.tsx';
import PersonalProfile from './PersonalProfile.tsx';
import WorkspaceShell, { type WorkspaceShellNavItem } from './WorkspaceShell.tsx';
import { CopilotWorkspaceHost, useCopilotEntryState } from './copilot/CopilotWorkspaceHost.tsx';
import type { CopilotJoinEventOutcome, CopilotJoinEventRequest, CopilotPreviewEventInfo } from './copilot/CopilotJoinGuidance.tsx';
import { createCopilotUuid } from '../lib/ai-copilot.ts';
import { navigateWorkspaceCopilot, pendingCopilotDecision, type CopilotNavAction } from '../lib/copilot-nav.ts';
import { ActivityJoinPreview, ProfileDirectory, TeamDirectory } from './WorkspaceDirectory.tsx';
import {
  clearAuthReturn,
  emptyTeamCreateInput,
  foregroundRefreshInterval,
  readAuthReturn,
  workspaceTeamLabel,
} from './environment/environment-helpers.ts';
import { useEnvironmentChildBusy } from './environment/use-environment-child-busy.ts';
import { usePendingInvitation } from './environment/use-pending-invitation.ts';
import { useActivityCreateDraft } from './environment/use-activity-create-draft.ts';
import { useEventDaySync } from './environment/use-event-day-sync.ts';
import { useShellEventMaps } from './environment/use-shell-event-maps.ts';
import { useEventDayScope } from './environment/use-event-day-scope.ts';
import { createTeamCreationActions } from './environment/team-creation-actions.ts';
import { createActivityCreationAction } from './environment/activity-creation-action.ts';
import {
  buildBreadcrumbs,
  buildContextGroups,
  buildFieldEntryCta,
  buildScopeNavigation,
  buildTopbarDays,
  leaveSuperAdminOnContextSelect,
  leaveSuperAdminOnSelect,
  resolveContextHeading,
  type EnvironmentEventSection,
  type ScopeNavigation,
} from './environment/workspace-shell-chrome.ts';
import AppearancePreferencesView from './environment/AppearancePreferencesView.tsx';
import { LegacyWorkspaceRecoveryPanel, LocalPracticeDetails, TeamCreatePanel } from './environment/ProfileHomePanels.tsx';
import { ActivityWorkspaceHeading, ManagementWorkspaceHeader } from './environment/WorkspaceHeadings.tsx';
import './environment-page.css';

const TaskManagementPage = lazy(() => import('./TaskManagementPage.tsx'));
const CustomerPortalLinksPage = lazy(() => import('./CustomerPortalLinksPage.tsx'));
const PlatformSuperAdminPanel = lazy(() => import('./PlatformSuperAdminPanel.tsx'));
const PlatformSuspendedGate = lazy(() => import('./platform-admin/PlatformSuspendedGate.tsx').then(m => ({ default: m.PlatformSuspendedGate })));
// Heavy panels that only some scopes / roles open: keep them out of the workspace entry chunk.
const TeamVenueWorkspace = lazy(() => import('./TeamVenueWorkspace.tsx'));
const CloudDemandImport = lazy(() => import('./CloudDemandImport.tsx'));
const ActivityCreatePanel = lazy(() => import('./ActivityCreatePanel.tsx'));
const CloudFixtureSetup = lazy(() => import('./CloudFixtureSetup.tsx'));
const PersonalEventsDirectory = lazy(() => import('./directory/PersonalEventsDirectory.tsx'));
// D2 team create / edit drawer (profile, gallery, dual-ratio banner and the shared passphrase draft cache).
const TeamEditorDrawer = lazy(() => import('./teams/TeamEditorDrawer.tsx'));
const FieldChatRoomManagerModal = lazy(() => import('./FieldChatRoomManagerModal.tsx'));
const TeamPriorityStyleManager = lazy(() => import('./PriorityStyleManager.tsx').then(m => ({ default: m.TeamPriorityStyleManager })));
const TeamCustomerPresetsManager = lazy(() => import('./TeamCustomerPresetsManager.tsx'));
const EventCommandOverview = lazy(() => import('./command-tower/EventCommandOverview.tsx'));
type TeamEditorRequest = { mode: 'create' } | { mode: 'edit'; teamId: string; tab?: TeamEditorTabId | undefined };

export default function EnvironmentPage({ client: providedClient, navigationError, workspaceHidden = false, onDemo, onNavigateOverview, onMapDraftLockChange, onEventField, lastFieldMap, mapWorkspace,
  onMapWorkspaceChange, taskManagement, onTaskManagement, onCloseTaskManagement, managementOnly = false,
  cleanRoute = null, onClearCleanRoute,
  pendingCopilotAction = null, onClearPendingCopilotAction,
  workspaceLocation, onOpenWorkspace, teamMapsTeamId, onOpenTeamMaps, onProfile }: {
  client?: SupabaseClient;
  navigationError?: string;
  workspaceHidden?: boolean;
  onDemo: () => void;
  onNavigateOverview: () => void;
  onMapDraftLockChange: (locked: boolean) => void;
  onEventField: (location: EventMapLocation) => void;
  lastFieldMap: EventMapLocation | null;
  mapWorkspace: boolean;
  managementOnly?: boolean;
  cleanRoute?: CleanRoute | null;
  onClearCleanRoute?: () => void;
  pendingCopilotAction?: (CopilotNavAction & { userId: string }) | null;
  onClearPendingCopilotAction?: () => void;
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
  const { locale, t } = useWorkspaceMessages();
  const appearance = useAppearance();
  const [authReturn] = useState(() => (
    typeof window !== 'undefined' && window.location.pathname.toLowerCase().startsWith('/join/')
      ? { present: false, declined: false }
      : readAuthReturn()
  ));
  const pendingAuthReturn = useRef(authReturn.present);
  const onClearCleanRouteRef = useRef(onClearCleanRoute);
  onClearCleanRouteRef.current = onClearCleanRoute;
  const resolvedCleanWorkspaceRef = useRef<string | null>(null);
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
  const [platformSuspension, setPlatformSuspension] = useState<{ reason: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [teamCreateOpen, setTeamCreateOpen] = useState(false);
  const [teamEditor, setTeamEditor] = useState<TeamEditorRequest | null>(null);
  const [chatRoomsModalOpen, setChatRoomsModalOpen] = useState(false);
  const [teamProfileReload, setTeamProfileReload] = useState(0);
  const [teamCreateInput, setTeamCreateInput] = useState<TeamCreateInput>(emptyTeamCreateInput);
  const [teamCreating, setTeamCreating] = useState(false);
  const [teamCreateError, setTeamCreateError] = useState('');
  const [teamCreateMessage, setTeamCreateMessage] = useState('');
  const [uncertainTeamAttempt, setUncertainTeamAttempt] = useState<TeamCreateAttempt | null>(null);
  const [legacyWorkspaceAttempt, setLegacyWorkspaceAttempt] = useState<LegacyWorkspaceAttempt | null>(null);
  const [legacyRecoveryPassphrase, setLegacyRecoveryPassphrase] = useState('');
  const [legacyRecovering, setLegacyRecovering] = useState(false);
  const [legacyRecoveryError, setLegacyRecoveryError] = useState('');
  const teamCreateAttempt = useRef<TeamCreateAttempt | null>(null);
  const teamCreateSectionRef = useRef<HTMLElement | null>(null);
  const previousSectionScope = useRef<EventSectionScope | null>(null);
  const pendingEventSectionRef = useRef<{
    userId: string; teamId: string; eventId: string; section: EnvironmentEventSection;
  } | null>(null);
  const copilotNavHandlerRef = useRef<((action: CopilotNavAction) => void) | null>(null);
  const copilotFieldRead = useRef<AbortController | null>(null);
  const verifiedUserId = useRef<string | null>(null);
  const setupUserId = useRef<string | null>(null);
  const silentRefreshRef = useRef<(() => Promise<{ teams: TeamRow[]; events: EventRow[] } | null>) | null>(null);
  const refreshTasksRef = useRef<((eventId: string) => void) | null>(null);
  const [previewEventInfo, setPreviewEventInfo] = useState<CopilotPreviewEventInfo | null>(null);
  const mounted = useRef(false);
  const authVersion = useRef(0);
  const mutation = useRef(false);
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [selectionMessage, setSelectionMessage] = useState('');
  const [eventOpen, setEventOpen] = useState(false);
  const {
    newEventInitialStatus, setNewEventInitialStatus, newEventPriorityMode, setNewEventPriorityMode,
    newEventPortalDefaults, setNewEventPortalDefaults, newEventBannerFile, setNewEventBannerFile,
    newEventBannerCrop, setNewEventBannerCrop,
    eventName, setEventName, eventSearchKeywords, setEventSearchKeywords, eventSlug, setEventSlug, eventOfficialUrl, setEventOfficialUrl,
    eventPassphrase, setEventPassphrase, eventDayPassphrases, setEventDayPassphrases, eventDates, setEventDates,
    eventHours, setEventHours, eventLocations, setEventLocations, eventMemberIds, setEventMemberIds,
    hasCreateDraft, clearDraftFields,
  } = useActivityCreateDraft();
  const [eventRoster, setEventRoster] = useState<{ key: string; members?: TeamMember[]; error?: string }>();
  const [rosterReload, setRosterReload] = useState(0);
  const [eventCreating, setEventCreating] = useState(false);
  const [eventError, setEventError] = useState('');
  const [eventMessage, setEventMessage] = useState('');
  const [pendingEvent, setPendingEvent] = useState<EventAttempt | null>(null);
  const [pendingEventMinimized, setPendingEventMinimized] = useState(false);
  const retainedSelection = useRef<{ userId: string; value: WorkspaceSelection | null } | null>(null);
  const joinedTeamDestination = useRef<{ userId: string; teamId: string } | null>(null);
  const joinedEventDestination = useRef<{ userId: string; teamId: string; eventId: string } | null>(null);
  const { inviteToken, setInviteToken, inviteNotice, setInviteNotice } = usePendingInvitation();
  const {
    membersBusy, teamBusy, routePermsBusy, directoryBusy, profileBusy, joinBusy, venueBusy, demandBusy, fixtureBusy,
    accessBusy, calendarBusy, superAdminBusy, mapDraftLocked, childBusy, mapEditorLocked, onMapEditorLock,
    onMembersBusy, onTeamBusy, onRoutePermsBusy, onDirectoryBusy, onProfileBusy, onJoinBusy, onVenueBusy,
    onDemandBusy, onFixtureBusy, onAccessBusy, onCalendarBusy, onSuperAdminBusy,
  } = useEnvironmentChildBusy(onMapDraftLockChange);
  const [isPlatformSuperAdmin, setIsPlatformSuperAdmin] = useState(false);
  const [superAdminOpen, setSuperAdminOpen] = useState(false);
  const copilot = useCopilotEntryState(
    client && cloudConfig.status === 'configured' && user ? client : null,
    user?.id ?? null,
    { shortcutEnabled: !workspaceHidden && !mapWorkspace },
  );
  useEffect(() => {
    if (workspaceHidden || mapWorkspace) copilot.setOpen(false);
  }, [workspaceHidden, mapWorkspace, copilot.setOpen]);
  const taskLeaveGuard = useRef<TaskManagementLeaveGuard | null>(null);
  const [accessDraft, setAccessDraft] = useState(false);
  const accessDraftOpen = useRef(false);
  const [editorAccessDraft, setEditorAccessDraft] = useState(false);
  const editorAccessDraftOpen = useRef(false);
  const teamEditorNeedsRefresh = useRef(false);
  const venueFormOpen = useRef(false);
  const profileFormOpen = useRef(false);
  const creationFormOpen = useRef(false);
  const demandDraftOpen = useRef(false);
  const [demandDraft, setDemandDraft] = useState(false);
  const mapEditorOpen = useRef(false);
  const [lastApplied, setLastApplied] = useState<{ eventId: string; mapId: string; revision: number }>();
  const onMapEditorOpen = useCallback((open: boolean) => { mapEditorOpen.current = open; }, []);
  const onVenueFormOpen = useCallback((open: boolean) => { venueFormOpen.current = open; }, []);
  const onProfileFormOpen = useCallback((open: boolean) => { profileFormOpen.current = open; }, []);
  const onDemandDraft = useCallback((open: boolean) => {
    demandDraftOpen.current = open;
    setDemandDraft(open);
  }, []);
  const onAccessDraft = useCallback((value: boolean) => {
    accessDraftOpen.current = value;
    setAccessDraft(value);
  }, []);
  const onEditorAccessDraft = useCallback((value: boolean) => {
    editorAccessDraftOpen.current = value;
    setEditorAccessDraft(value);
  }, []);

  useEffect(() => {
    mounted.current = true;
    authVersion.current += 1;
    if (!client) return () => { mounted.current = false; };
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let restoreRead: AbortController | undefined;
    let foregroundRead: AbortController | undefined;
    let silentRead: AbortController | undefined;
    let directoryReadSeq = 0;
    let lastDirectoryCheck = -Infinity;
    const workspaceClient = client;

    async function readDirectory(userId: string, current: () => boolean, signal?: AbortSignal) {
      const workspace = await loadAuthorizedWorkspace(workspaceClient, userId, signal);
      if (!current()) return null;
      setTeams(workspace.teams);
      setEvents(workspace.events);
      setPlatformSuspension(workspace.platformSuspended ? { reason: workspace.suspendReason ?? '' } : null);
      setReadError('');
      if (cloudConfig.status !== 'configured') return workspace;
      let candidate: WorkspaceSelection | null = null;
      try {
        candidate = retainedSelection.current?.userId === userId ? retainedSelection.current.value
          : readWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId);
      } catch { setSelectionMessage(getWorkspaceTranslator(getLocale())('envErrRestoreSelection')); }
      const authorized = authorizeWorkspaceSelection(candidate, workspace.teams, workspace.events);
      retainedSelection.current = { userId, value: authorized };
      setSelection(previous => previous?.teamId === authorized?.teamId && previous?.eventId === authorized?.eventId ? previous : authorized);
      if (candidate && (!authorized || candidate.eventId !== authorized.eventId)) {
        setSelectionMessage(getWorkspaceTranslator(getLocale())('envErrSelectionLost'));
        try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, authorized); }
        catch { /* The unauthorized choice stays cleared in memory. */ }
      }
      return workspace;
    }
    silentRefreshRef.current = async () => {
      const userId = verifiedUserId.current;
      if (!active || !userId) return null;
      silentRead?.abort();
      const req = new AbortController();
      silentRead = req;
      const seq = ++directoryReadSeq;
      const current = () => active && !req.signal.aborted && verifiedUserId.current === userId && seq === directoryReadSeq;
      try {
        return await withFieldRequestDeadline(req.signal, signal => readDirectory(userId, current, signal));
      } finally {
        if (silentRead === req) silentRead = undefined;
      }
    };

    // Returning from the OS file picker also fires focus. Defer background reads while editing.
    const canRefreshDirectory = () => document.visibilityState === 'visible' && !mutation.current && !Object.values(childBusy.current).some(Boolean)
      && !creationFormOpen.current && !profileFormOpen.current && !venueFormOpen.current && !mapEditorOpen.current
      && !mapEditorLocked.current && !demandDraftOpen.current && !accessDraftOpen.current && !editorAccessDraftOpen.current;
    function refreshDirectoryOnReturn() {
      const userId = verifiedUserId.current;
      const now = performance.now();
      if (!userId || foregroundRead || now - lastDirectoryCheck < foregroundRefreshInterval || !canRefreshDirectory()) return;
      const request = new AbortController();
      foregroundRead = request;
      const seq = ++directoryReadSeq;
      lastDirectoryCheck = now;
      const current = () => active && !request.signal.aborted && verifiedUserId.current === userId && seq === directoryReadSeq && canRefreshDirectory();
      void withFieldRequestDeadline(request.signal, signal => readDirectory(userId, current, signal))
        .catch(cause => {
          if (!request.signal.aborted && !isAbortError(cause)) {
            console.warn('[sokubuy] Background directory refresh failed:', describeAccessReadFailure(cause));
          }
          /* Keep the visible directory until a successful recheck or an auth transition. */
        })
        .finally(() => { if (foregroundRead === request) foregroundRead = undefined; });
    }

    async function restore(ticket: number) {
      const request = new AbortController();
      restoreRead?.abort();
      restoreRead = request;
      const current = () => active && generation === ticket && !request.signal.aborted;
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
            setError(getWorkspaceTranslator(getLocale())(authReturn.declined ? 'envErrLoginCancelled' : 'envErrAuthIncomplete'));
          } else if (result.error.name !== 'AuthSessionMissingError') {
            console.error('[sokubuy] Failed to verify auth session:', describeAccessReadFailure(result.error));
            setError(formatAuthRestoreError(result.error));
          }
          verifiedUserId.current = null;
          setUser(null);
          setIsPlatformSuperAdmin(false);
          setSuperAdminOpen(false);
          setPlatformSuspension(null);
          return;
        }
        setError('');
        const confirmed = result.data.user;
        if (confirmed && setupUserId.current !== confirmed.id) {
          setupUserId.current = confirmed.id;
          teamCreateAttempt.current = null;
          setTeamEditor(null);
          setUncertainTeamAttempt(null);
          setTeamCreateInput(emptyTeamCreateInput);
          setTeamCreateOpen(false);
          setTeamCreateError('');
          setTeamCreateMessage('');
          if (retainedSelection.current?.userId !== confirmed.id) retainedSelection.current = null;
          accessSettingsDraftCache.current.clear();
          accessSettingsDraftCache.current = createAccessSettingsDraftCache();
          setPendingEvent(null);
          setPendingEventMinimized(false);
          setLegacyWorkspaceAttempt(null);
          setLegacyRecoveryPassphrase('');
          setLegacyRecoveryError('');
          clearDraftFields();
          setEventOpen(false);
          setEventError('');
          setEventMessage('');
          setSelectionMessage('');
          if (cloudConfig.status === 'configured') {
            try {
              const legacyPending = readLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              if (legacyPending) {
                setLegacyWorkspaceAttempt(legacyPending);
                setLegacyRecoveryError(getWorkspaceTranslator(getLocale())('envErrLegacyPending'));
              }
            } catch {
              setLegacyRecoveryError(getWorkspaceTranslator(getLocale())('envErrLegacyUnreadable'));
            }
            try {
              const pending = readTeamAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              if (pending) {
                teamCreateAttempt.current = pending;
                setUncertainTeamAttempt(pending);
                setTeamCreateInput(pending.input);
                setTeamCreateOpen(true);
                setTeamCreateError(getWorkspaceTranslator(getLocale())('envErrTeamAttemptRestored'));
              }
            } catch {
              setTeamCreateError(getWorkspaceTranslator(getLocale())('envErrTeamStorageUnavailable'));
            }
            try {
              const pending = readEventAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              setPendingEvent(pending);
              setPendingEventMinimized(false);
              if (pending) { setEventName(pending.input.eventName); setEventOpen(true); }
            } catch {
              setEventError(getWorkspaceTranslator(getLocale())('envErrEventStorageUnavailable'));
            }
          }
        }
        verifiedUserId.current = confirmed?.id ?? null;
        setUser(confirmed);
        if (!confirmed) {
          setPlatformSuspension(null);
          return;
        }
        lastDirectoryCheck = performance.now();
        const workspace = await readDirectory(confirmed.id, current, request.signal);
        if (workspace && !workspace.platformSuspended && current() && !cleanRoute &&
          (wasAuthReturn || window.location.hash === '#login')) {
          try {
            const hash = consumeLoginHash(window.sessionStorage);
            if (hash && ['', '#', '#login', '#environment'].includes(window.location.hash)) window.location.hash = hash;
          } catch { /* Storage can be disabled. Stay on the authenticated workspace. */ }
        }
      } catch (cause) {
        if (!current() || isAbortError(cause)) return;
        console.error('[sokubuy] Failed to load workspace directory:', describeAccessReadFailure(cause));
        if (!verifiedUserId.current) {
          setError(formatAuthRestoreError(cause));
        } else {
          setReadError(formatWorkspaceReadError(cause));
          setSelection(null);
        }
      } finally {
        if (restoreRead === request) restoreRead = undefined;
        if (current()) setLoading(false);
      }
    }

    setLoading(true);
    setError('');
    setReadError('');
    setUser(null);
    setIsPlatformSuperAdmin(false);
    setSuperAdminOpen(false);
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
      restoreRead?.abort();
      restoreRead = undefined;
      foregroundRead?.abort();
      foregroundRead = undefined;
      if (event === 'SIGNED_OUT') {
        clearLastFieldLocation();
        accessSettingsDraftCache.current.clear();
        accessSettingsDraftCache.current = createAccessSettingsDraftCache();
        if (cloudConfig.status === 'configured') {
          try { clearPendingInviteToken(window.sessionStorage, cloudConfig.projectRef); } catch { /* Clear the visible invitation even if storage is unavailable. */ }
        }
        try {
          clearPendingCleanRoute(window.sessionStorage);
          consumeLoginHash(window.sessionStorage);
        } catch { /* Clear pending routes on explicit sign-out. */ }
        onClearCleanRouteRef.current?.();
        setInviteToken(null);
        setInviteNotice('');
        if (setupUserId.current && cloudConfig.status === 'configured') {
          try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, setupUserId.current, null); } catch { /* The view is cleared even if browser storage is unavailable. */ }
        }
        retainedSelection.current = null;
        setupUserId.current = null;
        teamCreateAttempt.current = null;
        setTeamEditor(null);
        setUncertainTeamAttempt(null);
        setTeamCreateInput(emptyTeamCreateInput);
        setTeamCreateOpen(false);
        setTeamCreateError('');
        setTeamCreateMessage('');
        setPendingEvent(null);
        setPendingEventMinimized(false);
        setEventOpen(false);
        clearDraftFields();
        setEventError('');
        setEventMessage('');
        setSelectionMessage('');
      }
      setSelection(null);
      setLoading(true);
      setUser(null);
      setIsPlatformSuperAdmin(false);
      setSuperAdminOpen(false);
      setTeams([]);
      setEvents([]);
      setError('');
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
      silentRefreshRef.current = null;
      generation += 1;
      if (timer) clearTimeout(timer);
      restoreRead?.abort();
      foregroundRead?.abort();
      silentRead?.abort();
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
      if (!signOutError) clearLastFieldLocation();
      if (!mounted.current) return;
      if (signOutError) setError(t('envErrSignOutFailed'));
      else setMessage(t('envMsgSignedOut'));
    } catch {
      if (mounted.current) setError(t('envErrSignOutFailed'));
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  function editTeamCreate(field: 'teamName' | 'displayName', value: string) {
    teamCreateAttempt.current = null;
    setTeamCreateInput(current => ({ ...current, [field]: value }));
    setTeamCreateError('');
    setTeamCreateMessage('');
  }

  // "创建团队" opens the D2 drawer. It reuses an unverified TeamCreateAttempt, so retrying never creates twice.
  function openStandaloneTeamCreate() {
    if (!user || busy) return;
    teamEditorNeedsRefresh.current = false;
    setTeamCreateError('');
    setTeamCreateMessage('');
    setTeamEditor({ mode: 'create' });
  }

  const editingTeamId = teamEditor?.mode === 'edit' ? teamEditor.teamId : null;
  const editingTeam = editingTeamId ? teams.find(team => team.id === editingTeamId && team.membershipKind !== 'event_guest') ?? null : null;

  function openTeamEditor(teamId: string, tab?: TeamEditorTabId) {
    if (!user || busy) return;
    teamEditorNeedsRefresh.current = false;
    setTeamEditor({ mode: 'edit', teamId, tab });
  }

  function handleDrawerTeamCreated(result: { teamId: string; duplicate: boolean; profileSaved: boolean }) {
    if (!user) return;
    teamCreateAttempt.current = null;
    setUncertainTeamAttempt(null);
    setTeamCreateInput(emptyTeamCreateInput);
    setTeamCreateOpen(false);
    setTeamCreateError('');
    setTeamCreateMessage('');
    retainedSelection.current = { userId: user.id, value: { teamId: result.teamId, eventId: null } };
    if (cloudConfig.status === 'configured') {
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, retainedSelection.current.value); }
      catch { setSelectionMessage(t('envMsgTeamSelectedNoSave')); }
    }
    setTeamProfileReload(value => value + 1);
    refreshWorkspace();
    onOpenWorkspace({ teamId: result.teamId, eventId: null });
  }

  function dismissLegacyWorkspaceAttempt() {
    if (!legacyWorkspaceAttempt || cloudConfig.status !== 'configured') return;
    clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, legacyWorkspaceAttempt);
    setLegacyWorkspaceAttempt(null);
    setLegacyRecoveryPassphrase('');
    setLegacyRecoveryError('');
  }

  const pendingTeamAttempt = uncertainTeamAttempt?.userId === user?.id ? uncertainTeamAttempt : null;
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
  const teamMapsExternalBusy = submitting || teamCreating || legacyRecovering || eventCreating || membersBusy || teamBusy || routePermsBusy || directoryBusy || joinBusy || venueBusy || accessBusy || calendarBusy || profileBusy || superAdminBusy;
  const workspaceBusy = teamMapsExternalBusy || mapDraftLocked;
  const busy = workspaceBusy || demandBusy || fixtureBusy;
  // Do not feed the map editor's own dirty lock (`mapDraftLocked`) back into `TeamVenueWorkspace`,
  // otherwise dirty templates disable the editor's "save and apply/update" action.
  const teamMapsDisabled = teamMapsExternalBusy || demandBusy || fixtureBusy;
  const accessTeamId = selectedTeam?.id;
  const accessEventId = selectedEvent?.id;
  useEffect(() => {
    setChatRoomsModalOpen(false);
  }, [accessTeamId, accessEventId, managementOnly]);
  const accessUserId = user?.id;
  const refreshWorkspace = useCallback(() => setReload(value => value + 1), []);
  const refreshDirectorySilently = useCallback(() => {
    void silentRefreshRef.current?.().catch(() => {});
  }, []);
  useEffect(() => {
    if (!previewEventId) setPreviewEventInfo(null);
    else if (previewEventInfo && previewEventInfo.eventId !== previewEventId) setPreviewEventInfo(null);
  }, [previewEventId, previewEventInfo]);
  const { createTeam, recoverLegacyWorkspace } = createTeamCreationActions({
    client, user, busy, mutation, authVersion, mounted, verifiedUserId, retainedSelection, teamCreateAttempt, uncertainTeamAttempt,
    teamCreateInput, legacyRecoveryPassphrase, setUncertainTeamAttempt, setTeamCreateInput, setTeamCreateOpen, setTeamCreating,
    setTeamCreateError, setTeamCreateMessage, setLegacyWorkspaceAttempt, setLegacyRecoveryPassphrase, setLegacyRecovering,
    setLegacyRecoveryError, setSelectionMessage, reloadWorkspace: refreshWorkspace, onOpenWorkspace,
  });

  // Workspace Shell navigation & multi-day synchronization state
  const [personalSection, setPersonalSection] = useState<PersonalWorkspaceSection>('home');
  const [teamSection, setTeamSection] = useState<Exclude<TeamWorkspaceSection, 'maps'>>('events');
  const [teamMembersSubTab, setTeamMembersSubTab] = useState<'members' | 'customers' | 'priorities'>('members');
  const pendingEventForSelectedTeam = Boolean(pendingEvent && selectedTeam && pendingEvent.input.teamId === selectedTeam.id);
  const createModalOpen = Boolean(
    teamPage && teamSection === 'events' && canCreateEvent && selectedTeam
    && (pendingEvent ? (pendingEventForSelectedTeam && !pendingEventMinimized) : eventOpen),
  );
  // An open team editor also defers background directory reads (returning from the file picker fires focus).
  creationFormOpen.current = teamCreateOpen || createModalOpen || teamEditor !== null;

  function resetCreateDraft() {
    clearDraftFields();
    setEventMemberIds([]);
    setEventError('');
  }
  const [eventSection, setEventSection] = useState<EnvironmentEventSection>('overview');
  // An explicit reload temporarily clears the authorized rows. Only a route or account change resets the tab.
  const sectionUserId = accessUserId ?? (loading ? setupUserId.current : null);
  const [taskInitialFilter, setTaskInitialFilter] = useState<{ assigneeId?: string; boothCode?: string; nonce: number } | null>(null);
  const { daySelectionByEvent, calendarSync, taskManagementDays, handleCalendarSync, handleSelectEventDay, setDaySelectionForEvent, handleTaskDaysLoaded } = useEventDaySync(accessEventId);

  useEffect(() => {
    setPersonalSection('home');
  }, [sectionUserId]);

  useEffect(() => {
    setIsPlatformSuperAdmin(false);
    setSuperAdminOpen(false);
    if (!client || !accessUserId) return;
    const controller = new AbortController();
    void checkPlatformSuperAdmin(client, accessUserId, controller.signal)
      .then(allowed => {
        if (!controller.signal.aborted && verifiedUserId.current === accessUserId) {
          setIsPlatformSuperAdmin(allowed);
          if (!allowed) setSuperAdminOpen(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && verifiedUserId.current === accessUserId) {
          setIsPlatformSuperAdmin(false);
          setSuperAdminOpen(false);
        }
      });
    return () => controller.abort();
  }, [client, accessUserId, reload]);

  useEffect(() => {
    setTeamSection('events');
    setTeamMembersSubTab('members');
  }, [sectionUserId, currentSelection?.teamId]);

  useEffect(() => {
    const scope = {
      userId: sectionUserId ?? null, teamId: currentSelection?.teamId ?? null,
      eventId: currentSelection?.eventId ?? null, managementOnly,
    };
    if (!eventSectionChanged(previousSectionScope.current, scope, loading)) return;
    previousSectionScope.current = scope;
    const requested = pendingEventSectionRef.current;
    pendingEventSectionRef.current = null;
    setEventSection(requested && requested.userId === scope.userId && requested.teamId === scope.teamId
      && requested.eventId === scope.eventId ? requested.section : 'overview');
    setTaskInitialFilter(null);
    demandDraftOpen.current = false;
    setDemandDraft(false);
  }, [sectionUserId, currentSelection?.teamId, currentSelection?.eventId, managementOnly, loading]);

  useEffect(() => {
    if (!loading && eventSection === 'portal' && !canManageEvent) {
      setEventSection('overview');
    }
  }, [eventSection, canManageEvent, loading]);

  useEffect(() => {
    if (pendingEvent && selectedTeam && pendingEvent.input.teamId === selectedTeam.id) {
      setTeamSection('events');
    }
  }, [pendingEvent, selectedTeam]);

  const activeShellMaps = useShellEventMaps({
    client, userId: accessUserId, teamId: accessTeamId, eventId: accessEventId, managementOnly, loading, readError, reload,
    appliedRevision: lastApplied?.eventId === accessEventId ? lastApplied?.revision : undefined,
  });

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

  // A slow map lookup must not move the user away from a later selection or a different account.
  useEffect(() => () => copilotFieldRead.current?.abort(), [
    accessUserId, accessTeamId, accessEventId, workspaceHidden, mapWorkspace, taskManagement?.tab, eventSection, teamSection, personalSection,
  ]);

  useEffect(() => {
    if (!pendingCopilotAction || workspaceHidden || loading) return;
    const decision = pendingCopilotDecision(pendingCopilotAction, {
      userId: platformSuspension ? undefined : accessUserId, selectedEventId: accessEventId,
      mapsStatus: activeShellMaps?.status, blocked: busy || !!readError || accessDraft || editorAccessDraft,
    });
    if (decision === 'wait') return;
    onClearPendingCopilotAction?.();
    if (decision === 'navigate') copilotNavHandlerRef.current?.(pendingCopilotAction);
  }, [pendingCopilotAction, workspaceHidden, loading, platformSuspension, accessUserId, accessEventId, activeShellMaps?.status, busy, readError, accessDraft, editorAccessDraft, onClearPendingCopilotAction]);

  const rosterKey = user && selectedTeam && canCreateEvent ? `${user.id}:${selectedTeam.id}` : '';
  const roster = eventRoster?.key === rosterKey ? eventRoster : undefined;
  useEffect(() => {
    setEventOpen(false);
    setPendingEventMinimized(false);
    clearDraftFields();
    setEventMemberIds([]);
    setEventError('');
  }, [rosterKey]);
  useEffect(() => {
    if (!teamPage) setEventPassphrase('');
  }, [teamPage]);
  useEffect(() => {
    if (!createModalOpen || !teamPage || !client || !accessUserId || !accessTeamId || !rosterKey || pendingEvent) return;
    let active = true;
    setEventRoster(previous => previous?.key === rosterKey && previous.members ? previous : { key: rosterKey });
    void loadTeamMembers(client, accessUserId, accessTeamId).then(value => {
      if (!active) return;
      const members = value.members.filter(member => member.userId !== accessUserId);
      setEventRoster({ key: rosterKey, members });
      setEventMemberIds(ids => ids.filter(id => members.some(member => member.userId === id)));
    }).catch(cause => {
      if (active) setEventRoster({ key: rosterKey, error: cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('envErrRosterLoadFailed') });
    });
    return () => { active = false; };
  }, [createModalOpen, teamPage, client, accessUserId, accessTeamId, rosterKey, rosterReload, pendingEvent]);

  const { scopeKey, scopeRead, setScopeRead, dayScope, refreshDayScope } = useEventDayScope({
    client, userId: accessUserId, teamId: accessTeamId, eventId: accessEventId, loading,
  });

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
    catch { setSelectionMessage(t('envMsgSelectionNoSave')); }
  }

  const createEvent = createActivityCreationAction({
    client, user, busy, mutation, authVersion, mounted, verifiedUserId, retainedSelection, selectedTeam, canCreateEvent, roster,
    eventName, eventSearchKeywords, eventSlug, eventOfficialUrl, eventPassphrase, eventDayPassphrases, eventDates, eventHours, eventLocations, eventMemberIds, newEventInitialStatus, newEventPriorityMode,
    newEventPortalDefaults, newEventBannerFile, newEventBannerCrop, clearDraftFields, setEventName, setEventPassphrase, setEventMemberIds, setPendingEvent,
    setPendingEventMinimized, setEventOpen, setEventCreating, setEventError, setEventMessage, setSelectionMessage,
    reloadRoster: () => setRosterReload(value => value + 1), reloadWorkspace: refreshWorkspace, onOpenWorkspace,
  });

  function dismissInvitation() {
    setInviteNotice('');
    if (cloudConfig.status === 'configured') {
      try { clearPendingInviteToken(window.sessionStorage, cloudConfig.projectRef, inviteToken ?? undefined); }
      catch { setInviteNotice(t('envMsgInviteDismissNoClear')); }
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
    catch { setSelectionMessage(t('envMsgJoinedEventNoSave')); }
    if (inviteToken === acceptedToken) dismissInvitation();
    setMessage(t('envMsgJoinedEventLoadingRoster'));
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
    catch { setSelectionMessage(t('envMsgJoinedNoSave')); }
    setMessage(joined.eventId ? t('envMsgJoinedEvent') : t('envMsgJoinedTeam'));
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
    setSelectionMessage(t('envMsgEventAccessChanged'));
    setReload(value => value + 1);
  }

  function openCloudFixture(eventId: string) {
    if (!mounted.current || !user || verifiedUserId.current !== user.id || !selectedTeam || cloudConfig.status !== 'configured') return;
    const value = { teamId: selectedTeam.id, eventId };
    retainedSelection.current = { userId: user.id, value };
    try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, value); }
    catch { setSelectionMessage(t('envMsgTestEventNoSave')); }
    setMessage(t('envMsgTestEventReady'));
    setReload(value => value + 1);
  }

  function teamMaps(day?: ActivityDayContext) {
    if (!client || !user || !selectedTeam || cloudConfig.status !== 'configured' ||
      (selectedTeam.membershipKind === 'event_guest' && !canManageEvent)) return null;
    const mapAccessKey = `${selectedTeam.membershipKind}:${selectedTeam.role}:${selectedEvent?.role}`;
    return <RouteErrorBoundary variant="panel" resetKey={`venues:${user.id}:${selectedTeam.id}:${mapAccessKey}`}><Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingMapWorkspace')}</p>}>
      <TeamVenueWorkspace key={`venues:${user.id}:${selectedTeam.id}:${mapAccessKey}`} client={client} userId={user.id} team={selectedTeam} activity={selectedEvent}
        activityDay={day} activityView={!managementOnly && Boolean(selectedEvent)} scope={`${cloudConfig.projectRef}:${user.id}:${selectedTeam.id}`} disabled={teamMapsDisabled}
        hasCompletedHistory={Boolean(selectedEvent && selectedEvents.some(e => e.id !== selectedEvent.id && (e.status === 'closed' || e.status === 'archived')))}
        onOpenTasks={selectedEvent ? () => { if (canManageEvent) onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' }); else openEventSection('import'); } : undefined}
        onOpenMembers={selectedEvent ? () => openEventSection('members') : undefined}
        mapWorkspace={mapWorkspace} onMapWorkspaceChange={open => {
          if (open && workspaceLocation) chooseWorkspace(workspaceLocation);
          onMapWorkspaceChange(open);
        }}
        appliedMapId={lastApplied?.eventId === selectedEvent?.id ? lastApplied?.mapId : undefined}
        onMapApplied={(eventId, mapId) => setLastApplied(previous => ({ eventId, mapId, revision: (previous?.revision ?? 0) + 1 }))}
        onBusyChange={onVenueBusy} onVenueFormOpen={onVenueFormOpen} onMapOpen={onMapEditorOpen} onMapLock={onMapEditorLock} />
    </Suspense></RouteErrorBoundary>;
  }

  useEffect(() => {
    if (cleanRoute?.lang) setLocale(cleanRoute.lang);
  }, [cleanRoute?.lang]);

  const prepareAuthRedirect = useCallback(() => {
    try {
      if (cleanRoute) {
        consumeLoginHash(window.sessionStorage);
        savePendingCleanRoute(window.sessionStorage, cleanRoute.lang ? { ...cleanRoute, lang: getLocale() } : cleanRoute);
      } else if (window.location.hash !== '#login') {
        consumeLoginHash(window.sessionStorage);
        saveLoginHash(window.sessionStorage, window.location.hash);
      }
    } catch { /* Best-effort save before OAuth/signup redirect. */ }
  }, [cleanRoute]);

  const openFieldForEvent = useCallback(async (
    activeClient: SupabaseClient,
    teamId: string,
    eventId: string,
    preferredDay?: string | null,
    controller: AbortController = new AbortController(),
  ) => {
    try {
      const maps = await withFieldRequestDeadline(
        controller.signal,
        signal => loadEventMaps(activeClient, teamId, eventId, signal, false, { includeOrder: true }),
      );
      if (!mounted.current || controller.signal.aborted) return;
      const dayMatch = preferredDay ? maps.find(item => item.event_day === preferredDay) : undefined;
      const chosen = preferredDay ? dayMatch : defaultEventMap(maps);
      if (chosen) {
        onEventField({ teamId, eventId, mapId: chosen.id });
        return;
      }
      const tr = getWorkspaceTranslator(getLocale());
      if (preferredDay) {
        setDaySelectionForEvent(eventId, preferredDay);
        setMessage(tr('envMsgEnteredEventDayUnmapped', { day: preferredDay }));
      } else {
        setMessage(tr('envMsgEnteredEventUnmapped'));
      }
      onOpenWorkspace({ teamId, eventId });
    } catch {
      if (!mounted.current || controller.signal.aborted) return;
      if (preferredDay) setDaySelectionForEvent(eventId, preferredDay);
      onOpenWorkspace({ teamId, eventId });
    }
  }, [onEventField, onOpenWorkspace, setDaySelectionForEvent]);

  useEffect(() => {
    if (!cleanRoute || cleanRoute.kind !== 'workspace' || !user || !client || loading || readError || platformSuspension) return;
    const key = `${user.id}:${cleanRoute.teamKey}:${cleanRoute.eventKey ?? ''}:${cleanRoute.openField ? 'field' : 'ws'}`;
    if (resolvedCleanWorkspaceRef.current === key) return;
    const controller = new AbortController();
    const targetRoute = cleanRoute;

    void resolveCleanRouteTarget(client, user.id, {
      teamKey: targetRoute.teamKey,
      eventKey: targetRoute.eventKey,
      dayKey: null,
    }, controller.signal).catch(() => {
      const matchedTeam = teams.find(t => t.id === targetRoute.teamKey || t.slug === targetRoute.teamKey);
      if (!matchedTeam) return { found: false as const };
      if (!targetRoute.eventKey) {
        return {
          found: true as const,
          scope: 'team' as const,
          teamId: matchedTeam.id,
          teamSlug: matchedTeam.slug ?? null,
          teamName: matchedTeam.name,
          eventId: null,
          eventSlug: null,
          eventName: null,
          eventDay: null,
          dayIndex: null,
        };
      }
      const matchedEvent = events.find(e => e.team_id === matchedTeam.id && (e.id === targetRoute.eventKey || e.slug === targetRoute.eventKey));
      if (!matchedEvent) return { found: false as const };
      return {
        found: true as const,
        scope: 'event' as const,
        teamId: matchedTeam.id,
        teamSlug: matchedTeam.slug ?? null,
        teamName: matchedTeam.name,
        eventId: matchedEvent.id,
        eventSlug: matchedEvent.slug ?? null,
        eventName: matchedEvent.name,
        eventDay: null,
        dayIndex: null,
      };
    }).then(async resolved => {
      if (controller.signal.aborted || verifiedUserId.current !== user.id) return;
      // Mark resolved & consume pending clean route only after non-aborted completion so
      // effect cancellations (e.g. avatar sync updating `user`) can cleanly retry.
      resolvedCleanWorkspaceRef.current = key;
      try { consumePendingCleanRoute(window.sessionStorage); } catch { /* Ignore storage unavailability. */ }
      onClearCleanRouteRef.current?.();
      if (!resolved.found) {
        setSelectionMessage(getWorkspaceTranslator(getLocale())('envErrCleanRouteUnavailable'));
        return;
      }
      const nextSelection: WorkspaceSelection = { teamId: resolved.teamId, eventId: resolved.eventId };
      retainedSelection.current = { userId: user.id, value: nextSelection };
      if (cloudConfig.status === 'configured') {
        try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, nextSelection); } catch { /* Ignore storage error. */ }
      }
      if (resolved.eventId && resolved.eventDay) {
        setDaySelectionForEvent(resolved.eventId, resolved.eventDay);
      }
      if (targetRoute.openField && resolved.eventId) {
        await openFieldForEvent(client, resolved.teamId, resolved.eventId, resolved.eventDay);
        return;
      }
      onOpenWorkspace(nextSelection);
    });
    return () => controller.abort();
  }, [cleanRoute, user, client, loading, readError, teams, events, openFieldForEvent, onOpenWorkspace, setDaySelectionForEvent]);

  function dismissCleanJoin() {
    try { clearPendingCleanRoute(window.sessionStorage); } catch { /* Ignore storage unavailability. */ }
    onClearCleanRoute?.();
  }

  async function handleDirectJoined(result: JoinedScopedAccess, options: { redirect?: 'field' }) {
    if (!user || verifiedUserId.current !== user.id) return;
    try { clearPendingCleanRoute(window.sessionStorage); } catch { /* Ignore storage unavailability. */ }
    onClearCleanRoute?.();
    const value: WorkspaceSelection = { teamId: result.teamId, eventId: result.eventId };
    retainedSelection.current = { userId: user.id, value };
    if (result.eventId && result.eventDay) {
      setDaySelectionForEvent(result.eventId, result.eventDay);
    }
    setSelectionMessage('');
    if (cloudConfig.status === 'configured') {
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, value); }
      catch { setSelectionMessage(t('envMsgJoinedNoSave')); }
    }
    setMessage(t('envMsgJoinedNamed', { name: result.eventName ?? result.teamName }));
    setReload(v => v + 1);
    if (options.redirect === 'field' && result.eventId && client) {
      await openFieldForEvent(client, result.teamId, result.eventId, result.eventDay);
      return;
    }
    if (result.eventId) {
      joinedEventDestination.current = { userId: user.id, teamId: result.teamId, eventId: result.eventId };
      onOpenWorkspace(value);
    } else {
      joinedTeamDestination.current = { userId: user.id, teamId: result.teamId };
      onOpenWorkspace(value);
    }
  }

  const invitation = <>
    {inviteNotice && <p className="environment-error" role="alert">{inviteNotice}</p>}
    {cleanRoute?.kind === 'join' && (
      <DirectJoinCard
        key={`direct-join:${user?.id ?? 'signed-out'}:${cleanRoute.scope}:${cleanRoute.teamKey}:${cleanRoute.eventKey ?? ''}:${cleanRoute.dayKey ?? ''}`}
        client={client}
        userId={user?.id ?? null}
        route={cleanRoute}
        defaultDisplayName={user ? accountDisplayName(user) : undefined}
        onJoined={handleDirectJoined}
        onDismiss={dismissCleanJoin}
        onBusyChange={onJoinBusy}
      />
    )}
    {client && cloudConfig.status === 'configured' && <InvitationJoin key={user?.id ?? 'signed-out'} client={client} projectRef={cloudConfig.projectRef} userId={user?.id ?? null} token={inviteToken} onJoined={joinedActivity} onDismiss={dismissInvitation} onBusyChange={onJoinBusy} />}
  </>;
  if (!user && (!loading || !setupUserId.current)) {
    const offlineResumeField = !loading && error
      ? resolveOfflineLastFieldLocation({
          projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local',
          environment: cloudConfig.environment,
        })
      : null;
    return <LoginPage client={client} loading={loading} restoreError={error} notice={message}
      invitation={invitation} onRetry={() => setReload(value => value + 1)} onDemo={onDemo}
      onOpenOfflineField={offlineResumeField ? () => onEventField(offlineResumeField) : undefined}
      onBeforeAuthRedirect={prepareAuthRedirect} />;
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

  const preferredMapId =
    lastApplied?.eventId === selectedEvent?.id
      ? lastApplied?.mapId
      : lastFieldMap?.teamId === selectedTeam?.id && lastFieldMap?.eventId === selectedEvent?.id
        ? lastFieldMap?.mapId
        : undefined;
  const fieldEntry = resolveEventFieldEntry(activeShellMaps?.rows ?? [], effectiveFieldDay, preferredMapId);

  const anyAccessDraft = accessDraft || editorAccessDraft;
  const canSwitchSection = !(busy || anyAccessDraft);

  function switchScope(next: WorkspaceScope) {
    if (!canSwitchSection) return;
    setSuperAdminOpen(false);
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

  function openEventSection(section: EnvironmentEventSection) {
    if (!canSwitchSection || !selectedTeam || !selectedEvent) return;
    if (section === 'schedule' && eventSection !== 'schedule') refreshDirectorySilently();
    setSuperAdminOpen(false);
    setEventSection(section);
    if (taskManagement) {
      chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
      onOpenWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
    }
  }

  function openTeamSection(section: TeamWorkspaceSection) {
    if (!canSwitchSection || !selectedTeam) return;
    setSuperAdminOpen(false);
    if (section === 'maps') {
      onOpenTeamMaps(selectedTeam.id);
      return;
    }
    setTeamSection(section);
    if (section === 'members') setTeamMembersSubTab('members');
    if (teamMapsTeamId || selectedEvent || taskManagement) {
      onOpenWorkspace({ teamId: selectedTeam.id, eventId: null });
    }
  }

  const userDisplayName = user ? accountDisplayName(user) || user.email || t('envMyAccountFallback') : t('envCheckingAccount');
  const userInitial = [...userDisplayName][0] ?? 'ソ';
  const userSubtitle = selectedEvent?.role
    ? t('roleEventPrefix', { role: workspaceEventRoleLabel(selectedEvent.role, locale) })
    : selectedTeam
      ? workspaceTeamLabel(selectedTeam, locale)
      : t('envPersonalAccountSubtitle');

  function viewAllDirectory(target: 'personal' | 'team') {
    if (!canSwitchSection) return;
    setSuperAdminOpen(false);
    if (target === 'team' && selectedTeam) {
      openTeamSection('events');
      return;
    }
    const openAllEvents = events.length > 0 && (
      activeScope === 'event'
      || events.length > SIDEBAR_CONTEXT_LIMIT
      || events.some(isArchivedSwitcherEvent)
    );
    setPersonalSection(openAllEvents ? 'events' : 'home');
    onProfile();
  }

  const { groups: contextGroups, footerAction: contextFooterAction } = buildContextGroups({
    activeScope, teams, events, userFormalTeams, selectedTeam, selectedEvent, selectedEvents, onOpenWorkspace,
    onViewAllDirectory: viewAllDirectory, locale,
  });
  const { eyebrow: contextEyebrow, title: contextTitle } = resolveContextHeading({ managementOnly, activeScope, selectedTeam, selectedEvent, userDisplayName, locale });
  const primaryCta = buildFieldEntryCta({
    managementOnly, activeScope, selectedTeam, selectedEvent, shellMaps: activeShellMaps, fieldEntry,
    fieldDayNumber: effectiveFieldDayNumber, busy, onEventField, onOpenMaps: () => openEventSection('maps'), locale,
  });

  // Primary navigation list per scope (aligned with Draft PR #7 parallel 1-level nav).
  // The opened-activity section list lives here, next to the section renderers it drives.
  let navigation: ScopeNavigation;
  if (!managementOnly && activeScope === 'event' && selectedTeam && selectedEvent) {
    const hasMembersView = Boolean(
      canManageEvent ||
      dayScope?.full ||
      (dayScope && dayScope.visibleDays.length > 0) ||
      (selectedTeam.membershipKind === 'member' && dayScope && !dayScope.full),
    );
    const activeTaskTab = taskManagement?.tab ?? 'tasks';
    const openEventTasks = () => {
      setTaskInitialFilter(null);
      chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
      onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' });
    };
    navigation = {
      sectionLabel: t('shellNavSectionEvent'),
      items: [
        {
          id: 'event-overview',
          label: t('shellNavEventOverview'),
          icon: LayoutDashboard,
          active: !taskManagement && eventSection === 'overview',
          disabled: !canSwitchSection,
          onSelect: () => openEventSection('overview'),
        },
        ...(canManageEvent
          ? [
            {
              id: 'event-tasks',
              label: locale === 'zh-CN' ? '任务管理' : t('shellNavTasks'),
              icon: ListTodo,
              active: Boolean(taskManagement) && (activeTaskTab === 'tasks' || activeTaskTab === 'log'),
              disabled: !canSwitchSection,
              onSelect: openEventTasks,
            },
          ]
          : []),
        {
          id: 'event-chat-rooms',
          label: locale === 'zh-CN' ? '聊天室' : t('shellNavChat'),
          icon: MessageCircle,
          active: chatRoomsModalOpen,
          disabled: !canSwitchSection || !client || !user || cloudConfig.status !== 'configured',
          onSelect: () => setChatRoomsModalOpen(true),
        },
        ...(canManageEvent
          ? [
            {
              id: 'event-reconciliation',
              label: t('shellNavSettlement'),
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
              ...(locale !== 'zh-CN' ? { label: t('shellNavPortal') } : {}),
              icon: Link2,
              active: !taskManagement && eventSection === 'portal',
              disabled: !canSwitchSection,
              onSelect: () => openEventSection('portal'),
            },
          ]
          : []),
        {
          id: 'event-maps',
          label: t('shellNavEventMaps'),
          icon: MapPin,
          badge: activeShellMaps?.status === 'ready' && fieldEntry.dayMapCount > 0 ? t('shellNavMapCountBadge', { count: fieldEntry.dayMapCount }) : undefined,
          active: !taskManagement && eventSection === 'maps',
          disabled: !canSwitchSection,
          onSelect: () => openEventSection('maps'),
        },
        {
          id: 'event-import',
          label: canManageEvent ? t('shellNavDemandImport') : t('shellNavDayTodo'),
          icon: FileInput,
          badge: demandDraft ? t('shellNavDraftBadge') : undefined,
          badgeTone: demandDraft ? 'warn' : undefined,
          active: !taskManagement && eventSection === 'import',
          disabled: !canSwitchSection,
          onSelect: () => openEventSection('import'),
        },
        ...(hasMembersView
          ? [
            {
              id: 'event-members',
              label: dayScope && !dayScope.full && !canManageEvent ? t('shellNavRosterAndReminders') : t('shellNavMemberPermissions'),
              icon: Users,
              active: !taskManagement && eventSection === 'members',
              disabled: !canSwitchSection,
              onSelect: () => openEventSection('members'),
            },
          ]
          : []),
        {
          id: 'event-schedule',
          label: t('shellNavScheduleAndSettings'),
          icon: CalendarDays,
          badge: numberedEventDays.length > 0 ? t('shellNavDayCountBadge', { count: numberedEventDays.length }) : undefined,
          active: !taskManagement && eventSection === 'schedule',
          disabled: !canSwitchSection,
          onSelect: () => openEventSection('schedule'),
        },
      ],
    };
  } else {
    navigation = buildScopeNavigation({
      managementOnly, activeScope, selectedTeam, selectedEvents, events, teamMapsTeamId, teamSection, personalSection,
      appearanceTheme: appearance.theme, canSwitchSection, onProfile, onOpenWorkspace, openTeamSection, setPersonalSection,
      onDemo, onNavigateOverview, locale,
    });
  }
  const { sectionLabel: navSectionLabel, items: navItems, secondaryLabel: secondaryNavLabel, secondaryItems: secondaryNavItems } = navigation;

  // Topbar breadcrumbs and the global multi-day linked switcher (event scope)
  const showingSuperAdmin = Boolean(superAdminOpen && isPlatformSuperAdmin && client && user && !loading);
  const activeNavLabel = navItems.find(item => item.active)?.label ?? t('shellNavFallbackActive');
  const leaveSuperAdminToProfile = () => {
    setSuperAdminOpen(false);
    setPersonalSection('home');
    onProfile();
  };
  const breadcrumbs = buildBreadcrumbs({
    showingSuperAdmin, managementOnly, activeScope, selectedTeam, selectedEvent, taskManagement: Boolean(taskManagement), eventSection,
    activeNavLabel, onLeaveSuperAdmin: leaveSuperAdminToProfile, onProfile, onOpenWorkspace, onOpenEventMaps: () => openEventSection('overview'), locale,
  });
  const topbarDays = buildTopbarDays({
    showingSuperAdmin, managementOnly, hasSelectedEvent: Boolean(selectedEvent), activeScope, taskManagement: Boolean(taskManagement),
    eventSection, numberedDays: numberedEventDays, taskDayFilter: activeTaskDayFilter, activeEventDay, busy,
    calendarDisabled: Boolean(activeCalendarSummary?.disabled), undated: Boolean(activeCalendarSummary?.undated), onSelectDay: handleSelectEventDay, locale,
  });

  const closeSuperAdmin = () => setSuperAdminOpen(false);
  const shellNavItems: WorkspaceShellNavItem[] = showingSuperAdmin ? leaveSuperAdminOnSelect(navItems, closeSuperAdmin) : navItems;
  const shellSecondaryNavItems: WorkspaceShellNavItem[] | undefined = secondaryNavItems && showingSuperAdmin
    ? leaveSuperAdminOnSelect(secondaryNavItems, closeSuperAdmin)
    : secondaryNavItems;
  const shellContextGroups = showingSuperAdmin ? leaveSuperAdminOnContextSelect(contextGroups, closeSuperAdmin) : contextGroups;

  const bottomNavItem: WorkspaceShellNavItem | undefined = isPlatformSuperAdmin && user && !loading
    ? {
      id: 'platform-super-admin',
      label: t('shellNavSuperAdmin'),
      icon: ShieldCheck,
      active: showingSuperAdmin,
      disabled: !canSwitchSection,
      onSelect: () => {
        if (!canSwitchSection) return;
        const open = () => setSuperAdminOpen(true);
        if (taskLeaveGuard.current) taskLeaveGuard.current(t('shellNavSuperAdmin'), open);
        else open();
      },
    }
    : undefined;

  const copilotEvents = events.map(activity => ({
    id: activity.id,
    teamId: activity.team_id,
    name: activity.name,
    canManage: isEventManager(activity.role),
    priorityMode: activity.priorityMode,
    joined: true,
    teamSlug: activity.teamSlug ?? null,
    eventSlug: activity.slug ?? null,
  }));

  async function handleCopilotJoinEvent(request: CopilotJoinEventRequest): Promise<CopilotJoinEventOutcome> {
    if (!client || !user) return { ok: false, reason: 'error' };
    const controller = new AbortController();
    try {
      if (request.mode === 'direct') {
        await withFieldRequestDeadline(controller.signal, signal =>
          joinDirectoryActivity(client, user.id, request.teamId, request.eventId, signal));
      } else {
        const displayName = request.displayName?.trim() || accountDisplayName(user) || user.email || 'Member';
        const res = await withFieldRequestDeadline(controller.signal, signal =>
          joinByScopedPassphrase(client, user.id, {
            scope: 'event',
            passphrase: request.passphrase,
            displayName,
            operationId: createCopilotUuid(),
            teamKey: request.teamSlug ?? request.teamId,
            eventKey: request.eventSlug ?? request.eventId,
          }, signal));
        if (!res.ok) {
          return { ok: false, reason: res.reason === 'rate_limited' ? 'rate_limited' : 'invalid' };
        }
      }
      if (verifiedUserId.current !== user.id) return { ok: false, reason: 'error' };
      const nextChoice = { teamId: request.teamId, eventId: request.eventId };
      retainedSelection.current = { userId: user.id, value: nextChoice };
      if (cloudConfig.status === 'configured') {
        try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, user.id, nextChoice); } catch { /* ignore */ }
      }
      let refreshed: Awaited<ReturnType<NonNullable<typeof silentRefreshRef.current>>> = null;
      try {
        refreshed = await silentRefreshRef.current?.() ?? null;
      } catch {
        // Join already succeeded on server; keep flowing with fallback metadata rather than falsely reporting join failure.
      }
      if (verifiedUserId.current !== user.id) return { ok: false, reason: 'error' };
      const joinedRow = refreshed?.events.find(item => item.id === request.eventId && item.team_id === request.teamId)
        ?? events.find(item => item.id === request.eventId && item.team_id === request.teamId);
      setPreviewEventInfo(null);
      return {
        ok: true,
        event: {
          id: request.eventId,
          teamId: request.teamId,
          name: joinedRow?.name ?? previewEventInfo?.name ?? request.eventId,
          canManage: joinedRow ? isEventManager(joinedRow.role) : (previewEventInfo?.joinRole ? isEventManager(previewEventInfo.joinRole) : false),
          priorityMode: joinedRow?.priorityMode,
          joined: true,
        },
      };
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : undefined;
      return { ok: false, reason: 'error', message: msg };
    }
  }

  function handleCopilotOpenDemandImport(teamId: string, eventId: string) {
    if (!canSwitchSection) return;
    setSuperAdminOpen(false);
    if (selectedEvent?.id === eventId) {
      openEventSection('import');
    } else if (accessUserId) {
      pendingEventSectionRef.current = { userId: accessUserId, teamId, eventId, section: 'import' };
      onOpenWorkspace({ teamId, eventId });
    }
  }

  function handleCopilotNavigate(action: CopilotNavAction) {
    if (!canSwitchSection) return;
    copilotFieldRead.current?.abort();
    navigateWorkspaceCopilot(action, {
      events: copilotEvents, selectedEventId: selectedEvent?.id, taskManagement,
      leaveGuard: taskLeaveGuard.current ? (label, proceed) => {
        copilot.setOpen(false);
        taskLeaveGuard.current?.(label, proceed);
      } : null,
    }, target => {
      if (target.kind === 'unavailable') {
        setSelectionMessage(t('envErrCleanRouteUnavailable'));
        return;
      }
      if (target.kind === 'directory') return leaveSuperAdminToProfile();
      const { teamId, eventId } = target;
      setSuperAdminOpen(false);
      if (target.kind === 'task_management') {
        chooseWorkspace({ teamId, eventId });
        setTaskInitialFilter(null);
        onTaskManagement({ teamId, eventId, tab: target.tab });
        return;
      }
      if (target.kind === 'field') {
        copilot.setOpen(false);
        if (eventId === selectedEvent?.id && fieldEntry.map?.id) {
          onEventField({ teamId, eventId, mapId: fieldEntry.map.id });
          return;
        }
        if (client && (eventId !== selectedEvent?.id || !activeShellMaps || activeShellMaps.status === 'loading')) {
          const request = new AbortController();
          copilotFieldRead.current = request;
          void openFieldForEvent(client, teamId, eventId, eventId === selectedEvent?.id ? effectiveFieldDay : undefined, request);
          return;
        }
        openEventSection('maps');
        return;
      }
      if (selectedEvent?.id === eventId && !managementOnly) {
        openEventSection(target.section);
      } else {
        if (!accessUserId) return;
        pendingEventSectionRef.current = { userId: accessUserId, teamId, eventId, section: target.section };
        onOpenWorkspace({ teamId, eventId });
      }
    });
  }
  copilotNavHandlerRef.current = handleCopilotNavigate;

  const copilotAvailable = Boolean(client && user && !loading && cloudConfig.status === 'configured');

  function renderInShell(content: ReactNode, options?: { wide?: boolean }) {
    return (
      <WorkspaceShell
        brandHref="#environment"
        brandAriaLabel={t('shellBrandAriaProfile')}
        onBrandClick={leaveSuperAdminToProfile}
        navigationLocked={busy || anyAccessDraft}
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
          groups: shellContextGroups,
          emptyLabel: t('shellContextEmptyHint'),
          footerAction: contextFooterAction,
        }}
        primaryCta={showingSuperAdmin ? undefined : primaryCta}
        navSectionLabel={navSectionLabel}
        navItems={shellNavItems}
        secondaryNavLabel={secondaryNavLabel}
        secondaryNavItems={shellSecondaryNavItems}
        bottomNavItem={bottomNavItem}
        copilotSidebarTrigger={copilotAvailable ? {
          open: copilot.open,
          desktopPinned: copilot.desktopEntryMode === 'sidebar',
          disabled: !canSwitchSection,
          onOpen: () => copilot.setOpen(true),
        } : undefined}
        user={{
          name: userDisplayName,
          subtitle: userSubtitle,
          initial: userInitial,
          avatarUrl: userAvatarUrl,
          onClick: leaveSuperAdminToProfile,
        }}
        versionLabel={`v${appVersion}`}
        breadcrumbs={breadcrumbs}
        days={topbarDays}
        wide={options?.wide}
        alertMessage={navigationError || undefined}
        floatingOverlay={copilotAvailable && client && user ? (
          <CopilotWorkspaceHost
            client={client}
            userId={user.id}
            open={copilot.open}
            onOpen={() => copilot.setOpen(true)}
            onClose={() => copilot.setOpen(false)}
            desktopEntryMode={copilot.desktopEntryMode}
            onChangeDesktopEntryMode={copilot.changeDesktopEntryMode}
            activeTeamId={selectedTeam?.id ?? null}
            activeEventId={selectedEvent?.id ?? null}
            previewEventId={previewEventId ?? null}
            previewEvent={previewEventId ? previewEventInfo : null}
            events={copilotEvents}
            isMapEditorRoute={mapWorkspace || workspaceHidden}
            showDesktopModeToggle
            onNavigate={handleCopilotNavigate}
            onTasksMutated={result => {
              if (verifiedUserId.current !== user.id) return;
              refreshTasksRef.current?.(result.eventId);
              refreshDirectorySilently();
            }}
            onJoinEvent={handleCopilotJoinEvent}
            onOpenDemandImport={handleCopilotOpenDemandImport}
          />
        ) : undefined}
      >
        {chatRoomsModalOpen && !managementOnly && client && user && selectedTeam && selectedEvent && cloudConfig.status === 'configured'
          ? <>
            {content}
            <RouteErrorBoundary variant="panel" resetKey={`chat-rooms:${user.id}:${selectedTeam.id}:${selectedEvent.id}`}>
              <Suspense fallback={null}>
                <FieldChatRoomManagerModal
                  open={chatRoomsModalOpen}
                  onOpenChange={setChatRoomsModalOpen}
                  client={client}
                  scope={{ teamId: selectedTeam.id, eventId: selectedEvent.id, userId: user.id }}
                  eventName={selectedEvent.name}
                  disabled={busy}
                  initialEventDay={activeEventDay}
                />
              </Suspense>
            </RouteErrorBoundary>
          </>
          : content}
      </WorkspaceShell>
    );
  }

  if (platformSuspension) {
    return (
      <main data-ui-root="" data-ui-scene="crisp" className="environment-page" style={{ padding: '48px 16px' }}>
        <Suspense fallback={<p className="environment-loading" role="status">{t('envCheckingAccountAndEvent')}</p>}>
          <PlatformSuspendedGate
            reason={platformSuspension.reason}
            busy={submitting || loading}
            onRefresh={refreshWorkspace}
            onSignOut={() => { void signOut(); }}
          />
        </Suspense>
      </main>
    );
  }

  if (showingSuperAdmin && client && user) {
    return renderInShell(
      <RouteErrorBoundary variant="panel" resetKey={`super-admin:${user.id}`}>
        <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingSuperAdmin')}</p>}>
          <PlatformSuperAdminPanel
            key={`super-admin:${user.id}`}
            client={client}
            userId={user.id}
            onBusyChange={onSuperAdminBusy}
          />
        </Suspense>
      </RouteErrorBoundary>,
      { wide: true },
    );
  }

  if (taskManagement) {
    const team = teams.find(candidate => candidate.id === taskManagement.teamId);
    const activity = events.find(candidate => candidate.id === taskManagement.eventId && candidate.team_id === taskManagement.teamId);
    const allowed = team && activity && isEventManager(activity.role);
    if (client && user && !loading && !readError && allowed) {
      return renderInShell(
        <RouteErrorBoundary variant="panel" resetKey={`tasks:${user.id}:${team.id}:${activity.id}:${taskManagement.tab ?? 'tasks'}`}>
        <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingTasks')}</p>}>
          <TaskManagementPage
            key={`${user.id}:${team.id}:${activity.id}`}
            client={client}
            userId={user.id}
            teamId={team.id}
            teamName={team.name}
            eventId={activity.id}
            eventName={activity.name}
            mapBoothHyphenated={activity.mapBoothHyphenated}
            eventSearchKeywords={activity.searchKeywords ?? null}
            onEventSearchKeywordsSaved={refreshDirectorySilently}
            priorityDisplayStyle={activity.priorityDisplayStyle}
            leaveGuard={taskLeaveGuard}
            refreshTasksRef={refreshTasksRef}
            embedded
            controlledPage={taskManagement.tab ?? 'tasks'}
            onPageChange={tab => onTaskManagement({ teamId: team.id, eventId: activity.id, tab })}
            externalDay={activeTaskDayFilter}
            onDayChange={nextDay => handleSelectEventDay(nextDay || 'all')}
            onDaysLoaded={handleTaskDaysLoaded}
            onOpenPortalLinks={() => openEventSection('portal')}
            initialFilter={taskInitialFilter}
            onBack={() => {
              chooseWorkspace({ teamId: team.id, eventId: activity.id });
              onCloseTaskManagement();
            }}
          />
        </Suspense>
        </RouteErrorBoundary>,
        { wide: true },
      );
    }
    return renderInShell(<section className="panel">
      <h1>{t('shellNavTasks')}</h1>
      {loading ? <p role="status">{t('envCheckingEventAccess')}</p>
        : <p role="alert">{readError || t('envErrCannotManageEvent')}</p>}
      {readError && <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>{t('commonRetry')}</button>}
      <button type="button" className="text-button" onClick={onCloseTaskManagement}>{t('envBackToEventWorkspace')}</button>
    </section>);
  }

  if (teamMapsTeamId) {
    return renderInShell(<div className="environment-page">
      {loading ? <p className="environment-loading" role="status">{t('envCheckingTeamAccess')}</p>
        : readError ? <section className="panel">
          <p className="environment-error" role="alert">{readError}</p>
          <button type="button" className="secondary" onClick={refreshWorkspace}>{t('commonReload')}</button>
        </section>
        : selectedTeam && client && user && cloudConfig.status === 'configured' ? teamMaps()
        : <p className="environment-error" role="alert">{t('envErrCannotOpenTeamMaps')}</p>}
    </div>);
  }

  return renderInShell(<div className={`environment-page${managementOnly ? ' environment-page--management' : ''}`}>
    {mapWorkspace && !loading && !selectedTeam && <p className="environment-message" role="status">
      {t('envSelectTeamBeforeMapEditor')} <button type="button" className="text-button" onClick={() => onMapWorkspaceChange(false)}>{t('envBackToMapsAndTemplates')}</button>
    </p>}
    {managementOnly && <ManagementWorkspaceHeader busy={busy} loading={loading} teams={teams} selectedTeamId={selection?.teamId}
      selectedTeam={selectedTeam} selectedEvent={selectedEvent} selectedEvents={selectedEvents} readError={readError} error={error}
      message={message} selectionMessage={selectionMessage} mapDraftLocked={mapDraftLocked} onChooseWorkspace={chooseWorkspace}
      onRefresh={refreshWorkspace} />}
    {!managementOnly && <>
      {invitation}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {message && <p className="environment-message" role="status">{message}</p>}
      {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
      {eventMessage && <p className="environment-message" role="status">{eventMessage}</p>}
      {loading || !user ? <p className="environment-loading" role="status">{t('envCheckingAccountAndEvent')}</p>
        : readError && !profilePage ? <section className="panel"><p className="environment-error" role="alert">{readError}</p>
          <button type="button" className="secondary" onClick={refreshWorkspace}>{t('commonReload')}</button></section>
        : profilePage && client ? (
          personalSection === 'appearance' ? <AppearancePreferencesView appearance={appearance} />
          : personalSection === 'events' ? (
            readError ? <section className="panel"><p className="environment-error" role="alert">{readError}</p>
              <button type="button" className="secondary" onClick={refreshWorkspace}>{t('commonReload')}</button></section>
            : <RouteErrorBoundary variant="panel" resetKey={`personal-events:${user.id}`}>
              <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingPersonalEvents')}</p>}>
                <PersonalEventsDirectory
                  key={`personal-events:${user.id}`}
                  client={client}
                  userId={user.id}
                  teams={teams}
                  events={events}
                  disabled={busy && !directoryBusy}
                  onEvent={(teamId, eventId) => onOpenWorkspace({ teamId, eventId })}
                  onBackHome={() => setPersonalSection('home')}
                  onBusyChange={onDirectoryBusy}
                />
              </Suspense>
            </RouteErrorBoundary>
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
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy || anyAccessDraft} onClick={refreshWorkspace}>
                    <RefreshCw size={14} aria-hidden="true" />{t('commonRefresh')}
                  </Button>
                  <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={signOut}>
                    <LogOut size={14} aria-hidden="true" />{t('envSignOut')}
                  </Button>
                </div>
              </div>
              <AppearanceSwitcher variant="panel" scene="crisp" />
            </div>
            {readError ? <p className="environment-error" role="alert">{readError}</p> : <ProfileDirectory key={user.id} teams={teams} events={events} disabled={busy}
              {...(client ? { client } : {})} userId={user.id}
              onCreateTeam={openStandaloneTeamCreate}
              onEditTeam={teamId => openTeamEditor(teamId)}
              onViewAllEvents={() => setPersonalSection('events')}
              onTeam={teamId => onOpenWorkspace({ teamId, eventId: null })}
              onEvent={(teamId, eventId) => onOpenWorkspace({ teamId, eventId })} />}
            {pendingEvent && <p className="environment-message" role="status">{t('envPendingEventInline', { name: pendingEvent.input.eventName })}
              <button type="button" className="text-button" disabled={busy}
                onClick={() => onOpenWorkspace({ teamId: pendingEvent.input.teamId, eventId: null })}>{t('envBackToOriginalTeam')}</button>
            </p>}
            {legacyWorkspaceAttempt && legacyWorkspaceAttempt.userId === user.id && (
              <LegacyWorkspaceRecoveryPanel attempt={legacyWorkspaceAttempt} passphrase={legacyRecoveryPassphrase}
                onPassphraseChange={setLegacyRecoveryPassphrase} error={legacyRecoveryError} recovering={legacyRecovering} busy={busy}
                onRecover={() => void recoverLegacyWorkspace(legacyWorkspaceAttempt)} onDismiss={dismissLegacyWorkspaceAttempt} />
            )}
            {/* Legacy inline form stays only for verifying a restored, unconfirmed create attempt (and its messages). */}
            {(pendingTeamAttempt || teamCreateError || teamCreateMessage) && <TeamCreatePanel sectionRef={teamCreateSectionRef} open={teamCreateOpen && Boolean(pendingTeamAttempt)} input={teamCreateInput} pendingAttempt={pendingTeamAttempt}
              creating={teamCreating} busy={busy} error={teamCreateError} message={teamCreateMessage}
              onToggle={() => {
                if (!pendingTeamAttempt) { openStandaloneTeamCreate(); return; }
                setTeamCreateOpen(value => !value);
                setTeamCreateInput(current => current.displayName ? current : { ...current, displayName: accountDisplayName(user) });
                setTeamCreateError('');
              }}
              onEdit={editTeamCreate}
              onSubmit={() => { void createTeam(pendingTeamAttempt ?? undefined); }}
              onCancel={() => { setTeamCreateOpen(false); setTeamCreateError(''); }} />}
          </>
        ) : teamPage && client && selectedTeam ? (
          teamSection === 'events' ? <>
            {pendingEvent && pendingEventForSelectedTeam && pendingEventMinimized && (
              <div className="activity-panel-recovery activity-pending-banner" role="status">
                <span>{t('envPendingEventBanner', { name: pendingEvent.input.eventName })}</span>
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
                  onClick={() => setPendingEventMinimized(false)}>
                  {t('envContinueVerifyCreate')}
                </Button>
              </div>
            )}
            {pendingEvent && !pendingEventForSelectedTeam && (
              <div className="activity-panel-recovery activity-pending-banner" role="status">
                <span>{t('envPendingOtherTeamEvent', { name: pendingEvent.input.eventName })}</span>
                <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
                  onClick={() => onOpenWorkspace({ teamId: pendingEvent.input.teamId, eventId: null })}>
                  {t('envBackToOriginalTeamVerify')}
                </Button>
              </div>
            )}
            <TeamDirectory key={`${user.id}:${selectedTeam.id}`} client={client} userId={user.id} team={selectedTeam}
              events={selectedEvents} disabled={busy && !directoryBusy} onRenamed={refreshWorkspace}
              onEditTeam={tab => openTeamEditor(selectedTeam.id, tab)}
              profileReloadToken={teamProfileReload}
              canCreateEvent={canCreateEvent}
              createEventOpen={createModalOpen}
              hasCreateDraft={!pendingEvent && hasCreateDraft}
              hasPendingCreate={pendingEventForSelectedTeam}
              onToggleCreateEvent={() => {
                if (pendingEvent) {
                  if (pendingEventForSelectedTeam) {
                    setPendingEventMinimized(false);
                  } else {
                    onOpenWorkspace({ teamId: pendingEvent.input.teamId, eventId: null });
                  }
                  return;
                }
                if (eventOpen) {
                  setEventPassphrase('');
                  setEventError('');
                }
                setEventOpen(value => !value);
              }}
              onEventsMutated={refreshWorkspace}
              onOpenPortalLinks={eventId => {
                pendingEventSectionRef.current = { userId: user.id, teamId: selectedTeam.id, eventId, section: 'portal' };
                onOpenWorkspace({ teamId: selectedTeam.id, eventId });
              }}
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
            {canCreateEvent && (!pendingEvent || pendingEventForSelectedTeam) && (
              // The wizard is a modal: nothing is visible while its chunk loads.
              <RouteErrorBoundary variant="panel" resetKey={`create-event:${selectedTeam.id}`}>
              <Suspense fallback={null}>
                <ActivityCreatePanel
                  open={createModalOpen}
                  onOpenChange={next => {
                    if (next) {
                      if (pendingEvent) setPendingEventMinimized(false);
                      else setEventOpen(true);
                    } else if (!eventCreating) {
                      if (pendingEvent) {
                        setPendingEventMinimized(true);
                      } else {
                        setEventOpen(false);
                        setEventPassphrase('');
                        setEventError('');
                      }
                    }
                  }}
                  teamName={selectedTeam.name}
                  teamSlug={selectedTeam.slug ?? null}
                  client={client}
                  userId={user.id}
                  teamId={selectedTeam.id}
                  teamRole={selectedTeam.role}
                  busy={busy}
                  creating={eventCreating}
                  pendingEvent={pendingEvent}
                  eventName={pendingEvent?.input.eventName ?? eventName}
                  onEventNameChange={value => { setEventName(value); setEventError(''); }}
                  searchKeywords={pendingEvent?.input.searchKeywords ?? eventSearchKeywords}
                  onSearchKeywordsChange={value => { setEventSearchKeywords(value); setEventError(''); }}
                  eventSlug={pendingEvent?.input.eventSlug ?? eventSlug}
                  onEventSlugChange={value => { setEventSlug(value); setEventError(''); }}
                  officialUrl={pendingEvent?.input.officialUrl ?? eventOfficialUrl}
                  onOfficialUrlChange={value => { setEventOfficialUrl(value); setEventError(''); }}
                  bannerFile={newEventBannerFile}
                  onBannerFileChange={setNewEventBannerFile}
                  bannerCrop={newEventBannerCrop}
                  onBannerCropChange={setNewEventBannerCrop}
                  initialStatus={pendingEvent?.input.initialStatus ?? newEventInitialStatus}
                  onInitialStatusChange={setNewEventInitialStatus}
                  priorityMode={pendingEvent ? pendingEvent.input.priorityMode ?? 'three_tier' : newEventPriorityMode}
                  onPriorityModeChange={setNewEventPriorityMode}
                  portalDefaults={pendingEvent?.input.portalDefaults ?? newEventPortalDefaults}
                  onPortalDefaultsChange={setNewEventPortalDefaults}
                  passphrase={eventPassphrase}
                  onPassphraseChange={value => { setEventPassphrase(value); setEventError(''); }}
                  dayPassphrases={eventDayPassphrases}
                  onDayPassphrasesChange={value => { setEventDayPassphrases(value); setEventError(''); }}
                  dates={pendingEvent?.input.eventDays ?? eventDates}
                  onDatesChange={dates => {
                    setEventLocations(value => carryActivityHallSelections(value, eventDates, dates));
                    setEventDates(dates);
                    setEventError('');
                  }}
                  hours={pendingEvent ? pendingEvent.input.eventHours?.map(hours => hours ?? { openTime: '', closeTime: '' }) ?? [] : eventHours}
                  onHoursChange={setEventHours}
                  locations={pendingEvent?.input.locations ?? eventLocations}
                  onLocationsChange={value => { setEventLocations(value); setEventError(''); }}
                  memberIds={pendingEvent?.input.memberIds ?? eventMemberIds}
                  onMemberIdsChange={setEventMemberIds}
                  roster={roster}
                  onReloadRoster={() => setRosterReload(value => value + 1)}
                  hasDraft={!pendingEvent && hasCreateDraft}
                  onResetDraft={resetCreateDraft}
                  error={eventError}
                  onSubmit={() => { void createEvent(pendingEvent ?? undefined); }}
                  onCancel={() => {
                    if (eventCreating) return;
                    if (pendingEvent) {
                      setPendingEventMinimized(true);
                    } else {
                      setEventOpen(false);
                      setEventPassphrase('');
                      setEventError('');
                    }
                  }}
                />
              </Suspense>
              </RouteErrorBoundary>
            )}
          </> : <>
            <TeamMembersPageHeader teamLabel={workspaceTeamLabel(selectedTeam)} teamName={selectedTeam.name}
              canManage={canCreateEvent && cloudConfig.status === 'configured'}
              hideGuide={selectedTeam.membershipKind !== 'event_guest'} />
            {teamSection === 'members' && selectedTeam.membershipKind !== 'event_guest' && (
              <div className="team-members-subnav">
                <SegmentedControl scene="crisp" aria-label={t('teamSubNavAria')} value={teamMembersSubTab}
                  disabled={!canSwitchSection} onValueChange={value => setTeamMembersSubTab(value)}>
                  <SegmentedControlItem value="members">{t('teamSubTabMembers')}</SegmentedControlItem>
                  <SegmentedControlItem value="customers">{t('teamSubTabCustomers')}</SegmentedControlItem>
                  <SegmentedControlItem value="priorities">{t('teamSubTabPriorities')}</SegmentedControlItem>
                </SegmentedControl>
              </div>
            )}
          </>
        ) : selectedEvent && selectedTeam ? (
          (canManageEvent && eventSection === 'portal') || (!managementOnly && eventSection === 'overview') ? null : <ActivityWorkspaceHeading teamName={selectedTeam.name} event={selectedEvent}
            canManage={canManageEvent} busy={busy}
            onOpenTasks={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id })}
            onOpenChatRooms={client && user && cloudConfig.status === 'configured' ? () => setChatRoomsModalOpen(true) : undefined} />
        ) : previewEventId && selectedTeam && client ? <ActivityJoinPreview key={`${user.id}:${selectedTeam.id}:${previewEventId}`}
          client={client} userId={user.id} teamId={selectedTeam.id} eventId={previewEventId} disabled={busy && !directoryBusy}
          onJoined={joinedByPassphrase} onRefresh={refreshWorkspace} onBusyChange={onDirectoryBusy}
          onPreviewLoaded={({ teamId: loadedTeamId, teamName, teamSlug, activity }) => setPreviewEventInfo({
            teamId: loadedTeamId, eventId: activity.id, name: activity.name, teamName, teamSlug,
            eventSlug: activity.slug ?? null, canJoinDirectly: activity.canJoin, joinRole: activity.joinRole,
          })} />
          : <section className="panel"><h1>{teamPage ? t('shellScopeTeam') : t('shellScopeEvent')}</h1><p role="alert">{t('envErrCannotEnterPage')}</p></section>}
    </>}
    {!managementOnly && !loading && !readError && user && client && selectedEvent && dayScope && !dayScope.full && selectedTeam?.membershipKind === 'member' &&
      <ActivityJoinPreview key={`day:${user.id}:${selectedTeam.id}:${selectedEvent.id}`} client={client} userId={user.id}
        teamId={selectedTeam.id} eventId={selectedEvent.id} hasDayAccess disabled={busy && !directoryBusy}
        onJoined={joinedByPassphrase} onRefresh={refreshWorkspace} onBusyChange={onDirectoryBusy} />}
    {!loading && !readError && user && client && selectedTeam && (managementOnly || teamPage || selectedEvent) && cloudConfig.status === 'configured' && <>
      {teamPage && teamSection === 'members' && teamMembersSubTab === 'members' && <TeamMembers key={`${user.id}:${selectedTeam.id}`}
        client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id}
        disabled={busy && !teamBusy} onAccessChange={refreshWorkspace} onBusyChange={onTeamBusy} />}
      {teamPage && teamSection === 'members' && teamMembersSubTab === 'members' && canCreateEvent && <TeamRoutePermissions key={`route-perms:${user.id}:${selectedTeam.id}`}
        client={client} userId={user.id} teamId={selectedTeam.id}
        disabled={busy && !routePermsBusy} onAccessChange={refreshWorkspace} onBusyChange={onRoutePermsBusy} />}
      {teamPage && teamSection === 'members' && teamMembersSubTab === 'customers' && selectedTeam.membershipKind !== 'event_guest' && (
        <RouteErrorBoundary variant="panel" resetKey={`customer-presets:${user.id}:${selectedTeam.id}`}>
          <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingCustomerPresets')}</p>}>
            <TeamCustomerPresetsManager
              key={`customer-presets:${user.id}:${selectedTeam.id}`}
              client={client}
              userId={user.id}
              teamId={selectedTeam.id}
              canManage={canCreateEvent}
              disabled={busy}
            />
          </Suspense>
        </RouteErrorBoundary>
      )}
      {teamPage && teamSection === 'members' && teamMembersSubTab === 'priorities' && selectedTeam.membershipKind !== 'event_guest' && (
        <RouteErrorBoundary variant="panel" resetKey={`priority-styles:${user.id}:${selectedTeam.id}`}>
          <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingPriorityStyles')}</p>}>
            <TeamPriorityStyleManager
              key={`priority-styles:${user.id}:${selectedTeam.id}`}
              client={client}
              userId={user.id}
              teamId={selectedTeam.id}
              canManage={canCreateEvent}
              disabled={busy}
              onStylesChanged={refreshWorkspace}
            />
          </Suspense>
        </RouteErrorBoundary>
      )}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'members' && <ActivityPassphraseSettings key={`event-access:${user.id}:${selectedEvent.id}`}
        client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} name={selectedEvent.name}
        teamSlug={selectedTeam.slug ?? selectedEvent.teamSlug ?? null} eventSlug={selectedEvent.slug ?? null}
        disabled={busy && !accessBusy} draftCache={accessSettingsDraftCache.current} onBusyChange={onAccessBusy} onDraftChange={onAccessDraft} />}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'portal' && (
        <RouteErrorBoundary variant="panel" resetKey={`portal:${user.id}:${selectedTeam.id}:${selectedEvent.id}`}>
        <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingPortal')}</p>}>
          <CustomerPortalLinksPage
            key={`portal:${user.id}:${selectedTeam.id}:${selectedEvent.id}`}
            scope={{ client, teamId: selectedTeam.id, eventId: selectedEvent.id, userId: user.id }}
            eventName={selectedEvent.name}
            eventPriorityMode={selectedEvent.priorityMode ?? 'three_tier'}
            eventPriorityDisplayStyle={selectedEvent.priorityDisplayStyle}
            eventStatus={selectedEvent.status}
            onOpenTasks={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' })}
            onOpenReconciliation={() => onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'reconciliation' })}
          />
        </Suspense>
        </RouteErrorBoundary>
      )}
      {!managementOnly && selectedEvent && canManageEvent && eventSection === 'schedule' && (
        <section className="panel" aria-label={t('envEventSettingsAria')}>
          <ActivitySettingsPanel
            key={[user.id, selectedEvent.id].join('/')}
            client={client}
            userId={user.id}
            teamId={selectedTeam.id}
            event={{
              id: selectedEvent.id,
              name: selectedEvent.name,
              ...(selectedEvent.slug !== undefined ? { slug: selectedEvent.slug } : {}),
              teamSlug: selectedTeam.slug ?? selectedEvent.teamSlug ?? null,
              status: selectedEvent.status,
              storedStatus: isActivityStatus(selectedEvent.storedStatus) ? selectedEvent.storedStatus : undefined,
              startsAt: selectedEvent.starts_at,
              effectiveStartsAt: selectedEvent.effectiveStartsAt,
              effectiveEndsAt: selectedEvent.effectiveEndsAt,
              ...readEventPreferences(selectedEvent),
              priorityMode: selectedEvent.priorityMode ?? 'three_tier',
              ...(selectedEvent.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: selectedEvent.priorityDisplayStyle } : {}),
              ...(selectedEvent.bannerPath !== undefined ? { bannerPath: selectedEvent.bannerPath } : {}),
              ...(selectedEvent.bannerCrop !== undefined ? { bannerCrop: selectedEvent.bannerCrop } : {}),
              ...(selectedEvent.officialUrl !== undefined ? { officialUrl: selectedEvent.officialUrl } : {}),
              ...(selectedEvent.searchKeywords !== undefined ? { searchKeywords: selectedEvent.searchKeywords } : {}),
              canManage: canManageEvent,
              canManageLifecycle: canManageEvent,
            }}
            disabled={busy}
            showScheduleEditor={false}
            onUpdated={refreshDirectorySilently}
            onDeleted={() => {
              setEventMessage(t('envMsgEventDeleted'));
              refreshWorkspace();
              onOpenWorkspace({ teamId: selectedTeam.id, eventId: null });
            }}
            onOpenPortalLinks={() => openEventSection('portal')}
            onBusyChange={onCalendarBusy}
          />
        </section>
      )}
      {selectedEvent && dayScope ? (
        <div
          hidden={!managementOnly && canManageEvent && eventSection === 'portal' && !mapWorkspace ? true : undefined}
          inert={!managementOnly && canManageEvent && eventSection === 'portal' && !mapWorkspace ? true : undefined}
        >
          <ActivityCalendar key={`${user.id}:${selectedTeam.id}:${selectedEvent.id}`} client={client} userId={user.id}
            teamId={selectedTeam.id} eventId={selectedEvent.id} name={selectedEvent.name} canEdit={canManageEvent}
            allowedDays={dayScope.full ? undefined : dayScope.days} onCalendarChange={() => { refreshDayScope(); refreshWorkspace(); }}
            compactDayNavigation={!managementOnly && dayScope.full && (selectedTeam.membershipKind !== 'event_guest' || canManageEvent)}
            selectedDay={preferredEventDay}
            onDaySelect={handleSelectEventDay}
            onCalendarSync={handleCalendarSync}
            showHeader={managementOnly || eventSection === 'schedule'}
            disabled={busy} onBusyChange={onCalendarBusy}>{day => <>
              {!managementOnly && eventSection === 'overview' && (
                <RouteErrorBoundary variant="panel" resetKey={`overview:${user.id}:${selectedTeam.id}:${selectedEvent.id}:${day.date ?? ''}`}>
                  <Suspense fallback={<p className="environment-loading" role="status">{t('commonLoading')}</p>}>
                    <EventCommandOverview
                      mapBoothHyphenated={selectedEvent.mapBoothHyphenated}
                      deferralLists={readEventPreferences(selectedEvent).deferralLists}
                      client={client}
                      userId={user.id}
                      teamId={selectedTeam.id}
                      eventId={selectedEvent.id}
                      eventName={selectedEvent.name}
                      teamName={selectedTeam.name}
                      eventStatusLabel={workspaceActivityStatusLabel(selectedEvent.status, locale)}
                      canManageEvent={canManageEvent}
                      selectedDay={day.date}
                      dayNumber={day.number}
                      numberedDays={day.numberedDays}
                      openTime={day.openTime}
                      closeTime={day.closeTime}
                      dayChangeDisabled={day.dayChangeDisabled}
                      maps={activeShellMaps?.status === 'ready' ? activeShellMaps.rows : []}
                      hasCompletedHistory={selectedEvents.some(e => e.id !== selectedEvent.id && (e.status === 'closed' || e.status === 'archived'))}
                      onOpenMembers={() => openEventSection('members')}
                      priorityMode={selectedEvent.priorityMode ?? 'three_tier'}
                      priorityDisplayStyle={selectedEvent.priorityDisplayStyle}
                      onSelectDay={day.onDayChange}
                      onOpenTasks={opts => {
                        chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
                        if (day.date) setDaySelectionForEvent(selectedEvent.id, day.date);
                        if (opts?.assigneeId || opts?.boothCode) {
                          setTaskInitialFilter({ assigneeId: opts.assigneeId, boothCode: opts.boothCode, nonce: Date.now() });
                        } else {
                          setTaskInitialFilter(null);
                        }
                        if (canManageEvent) {
                          onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'tasks' });
                        } else {
                          openEventSection('import');
                        }
                      }}
                      onOpenReconciliation={canManageEvent ? () => {
                        chooseWorkspace({ teamId: selectedTeam.id, eventId: selectedEvent.id });
                        onTaskManagement({ teamId: selectedTeam.id, eventId: selectedEvent.id, tab: 'reconciliation' });
                      } : undefined}
                      onOpenMaps={() => openEventSection('maps')}
                      onOpenSchedule={() => openEventSection('schedule')}
                      onOpenPortal={canManageEvent ? () => openEventSection('portal') : undefined}
                      onOpenField={opts => {
                        const targetMapId = opts?.mapId ?? fieldEntry.map?.id ?? null;
                        if (!targetMapId) {
                          openEventSection('maps');
                          return;
                        }
                        onEventField({
                          teamId: selectedTeam.id,
                          eventId: selectedEvent.id,
                          mapId: targetMapId,
                          ...(opts?.taskId ? { taskId: opts.taskId, taskReferenceKind: 'booth' as const } : {}),
                        });
                      }}
                    />
                  </Suspense>
                </RouteErrorBoundary>
              )}
              {(managementOnly || eventSection === 'maps' || mapWorkspace) && teamMaps(day)}
              {(managementOnly ? selectedTeam.membershipKind === 'event_guest' : eventSection === 'maps') && <EventMaps key={`maps:${selectedEvent.id}:${day.date ?? ''}`}
                client={client} teamId={selectedTeam.id} eventId={selectedEvent.id} day={day.date} dayNumber={day.number}
                canManage={canManageEvent}
                preferredMapId={lastFieldMap?.teamId === selectedTeam.id && lastFieldMap.eventId === selectedEvent.id ? lastFieldMap.mapId : undefined}
                appliedMapId={lastApplied?.eventId === selectedEvent.id ? lastApplied.mapId : undefined}
                applicationRevision={lastApplied?.eventId === selectedEvent.id ? lastApplied.revision : undefined} disabled={busy} onEventField={onEventField} />}
              {!managementOnly && (eventSection === 'import' || demandDraft) && (
                <div hidden={eventSection !== 'import'} inert={eventSection !== 'import'}>
                  <RouteErrorBoundary variant="panel" resetKey={`demand:${user.id}:${selectedEvent.id}`}>
                  <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingDemandImport')}</p>}>
                    <CloudDemandImport key={`demand:${user.id}:${selectedEvent.id}`} client={client} userId={user.id}
                      teamId={selectedTeam.id} eventId={selectedEvent.id} eventName={selectedEvent.name} day={day.date} dayNumber={day.number} dayCount={day.count}
                      canManage={canManageEvent && ['draft', 'prepared', 'active'].includes(selectedEvent.status)} disabled={workspaceBusy || fixtureBusy}
                      onDraftChange={onDemandDraft} onBusyChange={onDemandBusy} />
                  </Suspense>
                  </RouteErrorBoundary>
                </div>
              )}
              {!managementOnly && eventSection === 'members' && dayScope.visibleDays.length > 0 && <>
                <EventDayRoster client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
                  days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
                <EventDayReminders mapBoothHyphenated={selectedEvent.mapBoothHyphenated} deferralLists={readEventPreferences(selectedEvent).deferralLists}
                  client={client} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id}
                  days={day.calendarDays} activeDay={day.date} visibleDays={dayScope.visibleDays} />
              </>}
            </>}</ActivityCalendar>
        </div>
      ) : selectedEvent ? (
        !managementOnly && canManageEvent && eventSection === 'portal' ? null : <div className="panel environment-activity-calendar">
          {scopeRead?.key === scopeKey ? <><p role="alert">{t('envErrDayScopeRead')}</p>
            <button type="button" className="text-button" onClick={() => { setScopeRead(undefined); refreshDayScope(); }}>{t('commonReload')}</button></>
            : <p role="status">{t('envLoadingDayScope')}</p>}
        </div>
      ) : managementOnly && teamMaps()}
      {!managementOnly && selectedEvent && eventSection === 'members' && dayScope?.full && <EventMembers key={`${user.id}:${selectedEvent.id}`} client={client} projectRef={cloudConfig.projectRef} userId={user.id} teamId={selectedTeam.id} eventId={selectedEvent.id} onAccessChange={memberAccessChanged} onBusyChange={onMembersBusy} />}
      {!managementOnly && selectedEvent && eventSection === 'members' && dayScope?.full && dayScope.days.length > 0 && canManageEvent &&
        <EventDayAccessManager key={`day-access:${user.id}:${selectedEvent.id}`} client={client} userId={user.id} teamId={selectedTeam.id}
          eventId={selectedEvent.id} eventName={selectedEvent.name} days={dayScope.days} onAccessChange={refreshDayScope} />}
      {teamPage && teamSection === 'events' && canCreateEvent && <details className="panel environment-practice"><summary>{t('envCloudRehearsalTools')}</summary>
        <RouteErrorBoundary variant="panel" resetKey={`fixture:${user.id}:${selectedTeam.id}`}>
        <Suspense fallback={<p className="environment-loading" role="status">{t('envLoadingRehearsalTools')}</p>}>
          <CloudFixtureSetup key={`fixture:${user.id}:${selectedTeam.id}`} client={client} projectRef={cloudConfig.projectRef}
            userId={user.id} teamId={selectedTeam.id} teamName={selectedTeam.name} disabled={workspaceBusy || demandBusy}
            onReady={openCloudFixture} onBusyChange={onFixtureBusy} />
        </Suspense>
        </RouteErrorBoundary>
      </details>}
    </>}
    {!managementOnly && client && user && !loading && ((profilePage && personalSection === 'home') || (teamPage && teamSection === 'members' && teamMembersSubTab === 'members' && canCreateEvent)) &&
      <TeamEventAccessPanel key={`access:${user.id}:${workspaceLocation?.eventId ?? workspaceLocation?.teamId ?? 'profile'}`}
        client={client} userId={user.id} mode={profilePage ? 'join' : 'settings'}
        settingsDraftCache={accessSettingsDraftCache.current}
        teamId={teamPage ? selectedTeam?.id : undefined}
        refreshKey={reload} disabled={busy && !accessBusy} onJoined={joinedByPassphrase}
        defaultDisplayName={profilePage && user ? accountDisplayName(user) : undefined}
        onBusyChange={onAccessBusy} onDraftChange={onAccessDraft} />}
    {profilePage && personalSection === 'home' && user && !loading && <LocalPracticeDetails />}
    {!managementOnly && teamEditor && client && user ? (
      <RouteErrorBoundary variant="panel" resetKey={`team-editor:${user.id}:${teamEditor.mode === 'edit' ? teamEditor.teamId : 'new'}`}>
        <Suspense fallback={null}>
          <TeamEditorDrawer open mode={teamEditor.mode} client={client} userId={user.id}
            team={editingTeam}
            initialTab={teamEditor.mode === 'edit' ? teamEditor.tab : undefined}
            defaultDisplayName={accountDisplayName(user)}
            accessSettingsDraftCache={accessSettingsDraftCache.current}
            pendingAttempt={teamEditor.mode === 'create' ? pendingTeamAttempt : null}
            onOpenChange={open => {
              if (!open) {
                setTeamEditor(null);
                onEditorAccessDraft(false);
                if (teamEditorNeedsRefresh.current) {
                  teamEditorNeedsRefresh.current = false;
                  refreshWorkspace();
                }
              }
            }}
            onAccessDraftChange={onEditorAccessDraft}
            onCreated={handleDrawerTeamCreated}
            onSaved={saved => {
              teamEditorNeedsRefresh.current = true;
              setTeams(current => current.map(row => (row.id === saved.teamId && row.membershipKind !== 'event_guest' ? {
                ...row,
                name: saved.teamName,
                ...(saved.slug !== undefined ? { slug: saved.slug } : {}),
                shortCode: saved.shortCode,
                summary: saved.summary,
                palette: saved.palette,
                bannerMotif: saved.bannerMotif,
                iconInitial: saved.iconInitial,
                iconPath: saved.iconPath,
                bannerPath: saved.bannerPath,
                bannerCrop: saved.bannerCrop,
                galleryCount: saved.gallery.length,
                profileRevision: saved.revision,
                memberCount: saved.memberCount,
                totalEventCount: saved.totalEventCount,
                activeEventCount: saved.activeEventCount,
              } : row)));
              setTeamProfileReload(value => value + 1);
            }}
            onPassphraseSaved={() => { teamEditorNeedsRefresh.current = true; }} />
        </Suspense>
      </RouteErrorBoundary>
    ) : null}
  </div>, { wide: !managementOnly && (Boolean(selectedEvent && eventSection === 'overview') || Boolean(selectedEvent && canManageEvent && eventSection === 'portal') || Boolean(profilePage && personalSection === 'events') || Boolean(teamPage && teamSection === 'events')) });
}
