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
import { normalizeAccessPassphrase } from '../../lib/access-passphrases.ts';
import type { TeamMember } from '../../lib/team-members.ts';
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
  eventOfficialUrl?: string;
  eventPassphrase: string;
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
  eventName, eventOfficialUrl = '', eventPassphrase, eventDates, eventHours, eventLocations, eventMemberIds, newEventInitialStatus,
  newEventPriorityMode, newEventPortalDefaults, newEventBannerFile, newEventBannerCrop = null, clearDraftFields, setEventName, setEventPassphrase,
  setEventMemberIds, setPendingEvent, setPendingEventMinimized, setEventOpen, setEventCreating, setEventError,
  setEventMessage, setSelectionMessage, reloadRoster, reloadWorkspace, onOpenWorkspace,
}: ActivityCreationContext) {
  return async function createEvent(retry?: EventAttempt) {
    if (!client || !user || cloudConfig.status !== 'configured' || busy || mutation.current) return;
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
      const trimmedOfficialUrl = eventOfficialUrl.trim();
      let normalizedOfficialUrl: string | undefined;
      if (!retry && trimmedOfficialUrl) {
        const checkedUrl = normalizeEventOfficialUrl(trimmedOfficialUrl);
        if (!checkedUrl) {
          setEventError('请填写有效的活动官方网址（以 http:// 或 https:// 开头，不含空格与账号密码）。');
          return;
        }
        normalizedOfficialUrl = checkedUrl;
      }
      const customPortalDefaults = hasCustomInitialPortalDefaults(newEventPortalDefaults) ? newEventPortalDefaults : undefined;
      attempt = retry ?? { id: operationId(), userId, input: { teamId: selectedTeam!.id, eventName: eventName.trim(),
        ...(normalizedOfficialUrl ? { officialUrl: normalizedOfficialUrl } : {}),
        ...(newEventInitialStatus !== 'draft' ? { initialStatus: newEventInitialStatus } : {}),
        priorityMode: newEventPriorityMode,
        ...(customPortalDefaults ? { portalDefaults: customPortalDefaults, portalDefaultsOpId: operationId() } : {}),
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
            setEventError('团队成员已有变化。请核对重新读取的名单后提交。');
            reloadRoster();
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
      if (attempt.input.initialStatus === 'prepared') {
        try {
          await initializeEventStatus(client, userId, {
            teamId: value.teamId,
            eventId: value.eventId,
            operationId: attempt.id,
            initialStatus: 'prepared',
          });
        } catch {
          if (current()) setEventError('活动已建立。初始状态尚未确认，可核对上次创建以重试，或稍后在活动设置中调整。');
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
          if (current()) setEventError('活动已建立。默认客户分享规则尚未确认，可核对上次创建以重试，或稍后在活动设置中保存。');
          return;
        }
        if (!current()) return;
      }
      let extraNotice = '';
      if (attempt.input.officialUrl) {
        try {
          await setEventOfficialUrl(client, userId, value.teamId, value.eventId, attempt.input.officialUrl, AbortSignal.timeout(30_000));
        } catch {
          extraNotice += '官方网址尚未保存成功，可稍后在「活动管理 → 基本信息」补填。';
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
          extraNotice += '横幅图片尚未上传成功，可稍后在「活动管理 → 基本信息」补传。';
        }
        if (!current()) return;
      }
      // Resets name, officialUrl, passphrase, initial status, priority mode, portal defaults, banner, dates, hours and halls.
      clearDraftFields();
      try { clearEventAttempt(window.sessionStorage, cloudConfig.projectRef, attempt); }
      catch { setEventMessage('活动已建立；浏览器暂时无法清除进度，下次进入可核对同一次操作。'); }
      setPendingEvent(null);
      setPendingEventMinimized(false);
      setEventOpen(false);
      setEventMemberIds([]);
      setEventMessage(`${value.duplicate ? '已找到上次建立的活动。' : '活动已建立。'}${extraNotice}`);
      retainedSelection.current = { userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新活动，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      reloadWorkspace();
      onOpenWorkspace({ teamId: value.teamId, eventId: value.eventId });
    } catch {
      if (current()) setEventError('连接中断，创建结果尚未确认。请重试上次内容。');
    } finally {
      mutation.current = false;
      if (mounted.current) setEventCreating(false);
    }
  };
}
