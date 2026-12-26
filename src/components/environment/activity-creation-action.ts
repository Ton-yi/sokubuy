import type { SupabaseClient, User } from '@supabase/supabase-js';
import { isConflictCode } from '../../lib/conflict-code.ts';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { updateEventPriorityMode } from '../../lib/event-priority.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { operationId } from '../../lib/id.ts';
import {
  hasCustomInitialPortalDefaults,
  initializeEventStatus,
  type ActivityInitialPortalDefaults,
} from '../../lib/activity-lifecycle.ts';
// Lightweight settings writer only — never the full `customer-portal.ts` barrel.
import { updateCustomerPortalEventSettings } from '../../lib/customer-portal-event-settings.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import { uploadAndSaveDualAspectEventBanner, uploadAndSaveEventBanner } from '../../lib/event-banner.ts';
import { normalizeEventOfficialUrl, setEventOfficialUrl } from '../../lib/event-official-url.ts';
import { normalizeEventSearchKeywords, setEventSearchKeywords } from '../../lib/event-search-keywords.ts';
import {
  canClearRejectedEventAttempt,
  clearEventAttempt,
  readEventAttempt,
  saveEventAttempt,
  type EventAttempt,
  type InitialEventStatus,
} from '../../lib/event-attempt.ts';
import { saveWorkspaceSelection, type TeamRow, type WorkspaceSelection } from '../../lib/workspace-selection.ts';
import { resolveEventHours, validEventDates, type DayHours } from '../../lib/event-calendar.ts';
import { activityLocationArguments, normalizeActivityLocations, type ActivityLocationsInput } from '../../lib/activity-locations.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import { normalizeAccessPassphrase, setAccessPassphraseSlot, updateEventSlug } from '../../lib/access-passphrases.ts';
import { inspectSlugInput } from '../../lib/clean-routes.ts';
import type { TeamMember } from '../../lib/team-members.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { activityCreationPassphraseError, activityLocationError } from './environment-helpers.ts';

type Ref<T> = { current: T };

/** Render-time snapshot used by the team workspace "新建活动" submission. */
export type ActivityCreationContext = {
  client: SupabaseClient | null;
  user: User | null;
  busy: boolean;
  mutation: Ref<boolean>;
  authVersion: Ref<number>;
  mounted: Ref<boolean>;
  verifiedUserId: Ref<string | null>;
  retainedSelection: Ref<{ userId: string; value: WorkspaceSelection | null } | null>;
  selectedTeam: TeamRow | undefined;
  canCreateEvent: boolean;
  roster: { key: string; members?: TeamMember[]; error?: string } | undefined;
  eventName: string;
  eventSearchKeywords?: string;
  eventSlug?: string;
  eventOfficialUrl?: string;
  eventPassphrase: string;
  eventDayPassphrases?: Record<string, string>;
  eventDates: string[];
  eventHours: (DayHours | undefined)[];
  eventLocations: ActivityLocationsInput;
  eventMemberIds: string[];
  newEventInitialStatus: InitialEventStatus;
  newEventPriorityMode: EventPriorityMode;
  newEventPortalDefaults: ActivityInitialPortalDefaults;
  newEventBannerFile: File | null;
  newEventBannerCrop?: DualAspectBannerCrop | null;
  clearDraftFields: () => void;
  setEventName: (value: string) => void;
  setEventPassphrase: (value: string) => void;
  setEventMemberIds: (value: string[]) => void;
  setPendingEvent: (value: EventAttempt | null) => void;
  setPendingEventMinimized: (value: boolean) => void;
  setEventOpen: (value: boolean) => void;
  setEventCreating: (value: boolean) => void;
  setEventError: (value: string) => void;
  setEventMessage: (value: string) => void;
  setSelectionMessage: (value: string) => void;
  reloadRoster: () => void;
  reloadWorkspace: () => void;
  onOpenWorkspace: (location: WorkspaceSelection) => void;
};

async function requestTeamEventCreation(client: SupabaseClient, attempt: EventAttempt, passphrase: string | null) {
  const args = { p_operation_id: attempt.id, p_team_id: attempt.input.teamId, p_event_name: attempt.input.eventName };
  return attempt.input.locations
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
}

export function createActivityCreationAction({
  client, user, busy, mutation, authVersion, mounted, verifiedUserId, retainedSelection, selectedTeam, canCreateEvent, roster,
  eventName, eventSearchKeywords = '', eventSlug = '', eventOfficialUrl = '', eventPassphrase, eventDayPassphrases = {}, eventDates, eventHours, eventLocations, eventMemberIds, newEventInitialStatus,
  newEventPriorityMode, newEventPortalDefaults, newEventBannerFile, newEventBannerCrop = null, clearDraftFields, setEventName, setEventPassphrase,
  setEventMemberIds, setPendingEvent, setPendingEventMinimized, setEventOpen, setEventCreating, setEventError,
  setEventMessage, setSelectionMessage, reloadRoster, reloadWorkspace, onOpenWorkspace,
}: ActivityCreationContext) {
  return async function createEvent(retry?: EventAttempt) {
    if (!client || !user || cloudConfig.status !== 'configured' || busy || mutation.current) return;
    const t = getWorkspaceTranslator(getLocale());
    const userId = user.id;
    const authTicket = authVersion.current;
    let attempt: EventAttempt;
    let passphrase: string | null = null;
    try {
      const persisted = readEventAttempt(window.sessionStorage, cloudConfig.projectRef, userId);
      if (persisted && !retry) {
        setPendingEvent(persisted);
        setPendingEventMinimized(false);
        setEventName(persisted.input.eventName);
        setEventPassphrase('');
        setEventOpen(true);
        setEventError(t('actCreateErrPending'));
        return;
      }
      if (retry && persisted && persisted.id !== retry.id) throw new Error(t('actCreateErrChanged'));
      if (!retry && (!selectedTeam || !canCreateEvent || !eventName.trim())) {
        setEventError(t('actCreateErrNeedTeamAndName')); return;
      }
      if (!retry && !validEventDates(eventDates)) { setEventError(t('actCreateErrInvalidDates')); return; }
      if (!retry && !roster?.members) { setEventError(t('actCreateErrNeedRoster')); return; }
      if ((!retry || retry.input.configurePassphrase) && eventPassphrase.trim()) passphrase = normalizeAccessPassphrase(eventPassphrase);
      const trimmedSearchKeywords = eventSearchKeywords.trim();
      let normalizedSearchKeywords: string | undefined;
      if (!retry && trimmedSearchKeywords) {
        const checkedKeywords = normalizeEventSearchKeywords(trimmedSearchKeywords);
        if (!checkedKeywords) {
          setEventError(t('actSearchKeywordsTooLong'));
          return;
        }
        normalizedSearchKeywords = checkedKeywords;
      }
      const trimmedOfficialUrl = eventOfficialUrl.trim();
      let normalizedOfficialUrl: string | undefined;
      if (!retry && trimmedOfficialUrl) {
        const checkedUrl = normalizeEventOfficialUrl(trimmedOfficialUrl);
        if (!checkedUrl) {
          setEventError(t('actCreateErrInvalidUrl'));
          return;
        }
        normalizedOfficialUrl = checkedUrl;
      }
      const customPortalDefaults = hasCustomInitialPortalDefaults(newEventPortalDefaults) ? newEventPortalDefaults : undefined;
      const slugDraftCheck = inspectSlugInput(eventSlug);
      const validEventSlug = !retry && slugDraftCheck.status === 'valid' && slugDraftCheck.normalized ? slugDraftCheck.normalized : undefined;
      const requestedDayPassphraseDays = !retry
        ? eventDates.filter(day => Boolean(day && eventDayPassphrases[day]?.trim()))
        : [];
      attempt = retry ?? { id: operationId(), userId, input: { teamId: selectedTeam!.id, eventName: eventName.trim(),
        ...(normalizedSearchKeywords ? { searchKeywords: normalizedSearchKeywords } : {}),
        ...(normalizedOfficialUrl ? { officialUrl: normalizedOfficialUrl } : {}),
        ...(newEventInitialStatus !== 'draft' ? { initialStatus: newEventInitialStatus } : {}),
        priorityMode: newEventPriorityMode,
        ...(customPortalDefaults ? { portalDefaults: customPortalDefaults, portalDefaultsOpId: operationId() } : {}),
        eventDays: [...eventDates], eventHours: resolveEventHours(eventHours, eventDates.length), memberIds: [...eventMemberIds].sort(),
        locations: normalizeActivityLocations(eventLocations, eventDates), ...(passphrase ? { configurePassphrase: true } : {}),
        ...(validEventSlug ? { eventSlug: validEventSlug } : {}),
        ...(requestedDayPassphraseDays.length > 0 ? { configureDayPassphraseDays: requestedDayPassphraseDays } : {}) } };
      if (attempt.userId !== userId) return;
      saveEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch (cause) {
      setEventError(cause instanceof Error ? cause.message : t('actCreateErrSaveProgress'));
      return;
    }
    mutation.current = true;
    setPendingEvent(attempt);
    setPendingEventMinimized(false);
    setEventCreating(true);
    setEventError('');
    setEventMessage('');
    const current = () => mounted.current && verifiedUserId.current === userId && authVersion.current === authTicket;
    try {
      const result = await requestTeamEventCreation(client, attempt, passphrase);
      if (!current()) return;
      if (result.error) {
        const passphraseError = attempt.input.configurePassphrase ? activityCreationPassphraseError(result.error) : undefined;
        if (canClearRejectedEventAttempt(Boolean(retry), result.status, result.error.code)) {
          // A definite first response rejects this attempt. A replay failure cannot prove an earlier lost response did not commit.
          clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setPendingEvent(null);
          if (isConflictCode(result.error.code)) {
            setEventError(t('actCreateErrRosterChanged'));
            reloadRoster();
          } else {
            setEventError(passphraseError ?? (result.error.code === '42501' ? t('actCreateErrNoPerm')
              : ['PGRST202', '42883'].includes(result.error.code) ? t('actCreateErrRpcUnavailable')
                : activityLocationError(result.error.code) ?? t('actCreateErrNotCreated')));
          }
        } else setEventError(passphraseError ?? (result.error.code === '42501' ? t('actCreateErrNoVerifyPerm') : t('actCreateErrUncertain')));
        return;
      }
      const value = result.data;
      if (attempt.input.configurePassphrase && passphrase === null && value === null) {
        setEventError(t('actCreateErrPassphraseNeeded'));
        return;
      }
      if (!value || value.teamId !== attempt.input.teamId || typeof value.eventId !== 'string' || !value.eventId || typeof value.duplicate !== 'boolean') {
        setEventError(t('actCreateErrUnconfirmed')); return;
      }
      if (attempt.input.priorityMode && attempt.input.priorityMode !== 'three_tier') {
        try {
          await updateEventPriorityMode(client, { teamId: value.teamId, eventId: value.eventId, userId }, attempt.input.priorityMode, new AbortController().signal, attempt.id);
        } catch {
          if (current()) setEventError(t('actCreateErrPriorityUnconfirmed'));
          return;
        }
        if (!current()) return;
      }
      if (attempt.input.initialStatus === 'prepared') {
        try {
          await initializeEventStatus(client, userId, {
            teamId: value.teamId,
            eventId: value.eventId,
            operationId: attempt.id,
            initialStatus: 'prepared',
          });
        } catch {
          if (current()) setEventError(t('actCreateErrStatusUnconfirmed'));
          return;
        }
        if (!current()) return;
      }
      if (attempt.input.portalDefaults) {
        try {
          const portal = attempt.input.portalDefaults;
          await updateCustomerPortalEventSettings(
            { client, teamId: value.teamId, eventId: value.eventId, userId },
            {
              expectedRevision: 0,
              defaultAccessMode: portal.defaultAccessMode,
              defaultExpiryDays: portal.defaultExpiryDays,
              allowRealtimeImport: portal.allowRealtimeImport,
              cutoffLocked: portal.cutoffLocked,
              fieldPolicy: portal.fieldPolicy,
              notice: { enabled: false, title: '', body: '', images: [] },
              ...(portal.intakeDefaults ? { intakeDefaults: portal.intakeDefaults } : {}),
            },
            attempt.input.portalDefaultsOpId ?? operationId(),
            new AbortController().signal,
          );
        } catch {
          if (current()) setEventError(t('actCreateErrPortalUnconfirmed'));
          return;
        }
        if (!current()) return;
      }
      let extraNotice = '';
      if (attempt.input.searchKeywords) {
        try {
          await setEventSearchKeywords(client, userId, value.teamId, value.eventId, attempt.input.searchKeywords, AbortSignal.timeout(30_000));
        } catch {
          extraNotice += t('actCreateWarnKeywordsFailed');
        }
        if (!current()) return;
      }
      if (attempt.input.officialUrl) {
        try {
          await setEventOfficialUrl(client, userId, value.teamId, value.eventId, attempt.input.officialUrl, AbortSignal.timeout(30_000));
        } catch {
          extraNotice += t('actCreateWarnUrlFailed');
        }
        if (!current()) return;
      }
      if (newEventBannerFile) {
        // The activity already exists: a banner failure must not roll back or repeat the creation.
        try {
          if (newEventBannerCrop) {
            await uploadAndSaveDualAspectEventBanner(
              client, userId, value.teamId, value.eventId, newEventBannerFile, newEventBannerCrop, AbortSignal.timeout(60_000),
            );
          } else {
            await uploadAndSaveEventBanner(client, userId, value.teamId, value.eventId, newEventBannerFile, AbortSignal.timeout(60_000));
          }
        } catch {
          extraNotice += t('actCreateWarnBannerFailed');
        }
        if (!current()) return;
      }
      const locale = getLocale();
      const slugToSave = attempt.input.eventSlug ?? null;
      if (slugToSave) {
        try {
          await updateEventSlug(client, userId, value.teamId, value.eventId, slugToSave, AbortSignal.timeout(30_000));
        } catch {
          extraNotice += locale === 'ja'
            ? '（短縮URLの保存に失敗しました。イベント設定から再設定できます）'
            : locale === 'en'
              ? ' (Short link could not be saved; you can retry in event settings.)'
              : '（活动短路径保存失败，可在活动设置中重新保存）';
        }
        if (!current()) return;
      }
      const targetDayPassphraseDays = attempt.input.configureDayPassphraseDays ?? [];
      const failedDays: string[] = [];
      const missingDaysAfterReload: string[] = [];
      for (const day of targetDayPassphraseDays) {
        const rawCode = eventDayPassphrases[day]?.trim();
        if (!rawCode) {
          missingDaysAfterReload.push(day);
          continue;
        }
        try {
          const normalizedDayCode = normalizeAccessPassphrase(rawCode);
          await setAccessPassphraseSlot(
            client,
            userId,
            {
              teamId: value.teamId,
              eventId: value.eventId,
              eventDay: day,
              joinRole: 'member',
              expectedRevision: 0,
              enabled: true,
              passphrase: normalizedDayCode,
              operationId: operationId(),
            },
            AbortSignal.timeout(30_000),
          );
        } catch {
          failedDays.push(day);
        }
        if (!current()) return;
      }
      if (missingDaysAfterReload.length > 0) {
        const joinedMissing = missingDaysAfterReload.join(', ');
        extraNotice += locale === 'ja'
          ? `（再読み込みにより未設定となった日別合言葉：${joinedMissing}。イベント設定から設定してください）`
          : locale === 'en'
            ? ` (Per-day passphrases for ${joinedMissing} were cleared on reload; please set them in event settings.)`
            : `（页面重载后以下按日暗号尚未写入：${joinedMissing}，请在活动设置中补充设定）`;
      }
      if (failedDays.length > 0) {
        const joinedDays = failedDays.join(', ');
        extraNotice += locale === 'ja'
          ? `（日別合言葉の保存に失敗した日程：${joinedDays}。イベント設定から再設定できます）`
          : locale === 'en'
            ? ` (Per-day passphrase failed for ${joinedDays}; you can retry in event settings.)`
            : `（按日暗号保存失败：${joinedDays}，可在活动设置中补充设置）`;
      }
      // Resets name, officialUrl, passphrase, initial status, priority mode, portal defaults, banner, dates, hours and halls.
      clearDraftFields();
      try { clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt); }
      catch { setEventMessage(t('actCreateMsgNoClear')); }
      setPendingEvent(null);
      setPendingEventMinimized(false);
      setEventOpen(false);
      setEventMemberIds([]);
      setEventMessage(`${value.duplicate ? t('actCreateMsgFoundDuplicate') : t('actCreateMsgCreated')}${extraNotice}`);
      retainedSelection.current = { userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, retainedSelection.current.value); }
      catch { setSelectionMessage(t('actCreateMsgSelectNoSave')); }
      reloadWorkspace();
      onOpenWorkspace({ teamId: value.teamId, eventId: value.eventId });
    } catch {
      if (current()) setEventError(t('actCreateErrNetwork'));
    } finally {
      mutation.current = false;
      if (mounted.current) setEventCreating(false);
    }
  };
}
