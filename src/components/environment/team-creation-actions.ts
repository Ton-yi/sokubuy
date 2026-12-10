import type { SupabaseClient, User } from '@supabase/supabase-js';
import { updateEventPriorityMode } from '../../lib/event-priority.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { operationId } from '../../lib/id.ts';
import {
  clearLegacyWorkspaceAttempt,
  clearTeamAttempt,
  readTeamAttempt,
  sameTeamCreateInput,
  saveTeamAttempt,
  type LegacyWorkspaceAttempt,
  type TeamCreateAttempt,
  type TeamCreateInput,
} from '../../lib/team-attempt.ts';
import { createStandaloneTeam } from '../../lib/activity-lifecycle.ts';
import { canClearRejectedEventAttempt } from '../../lib/event-attempt.ts';
import { saveWorkspaceSelection, type WorkspaceSelection } from '../../lib/workspace-selection.ts';
import { activityLocationArguments } from '../../lib/activity-locations.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import { activityCreationPassphraseError, emptyTeamCreateInput } from './environment-helpers.ts';

type Ref<T> = { current: T };

/**
 * Render-time snapshot used by the standalone team creation and the legacy (pre-upgrade)
 * team + activity recovery. Built on every render, exactly like the closures it replaces.
 */
export type TeamCreationContext = {
  client: SupabaseClient | null;
  user: User | null;
  busy: boolean;
  mutation: Ref<boolean>;
  authVersion: Ref<number>;
  mounted: Ref<boolean>;
  verifiedUserId: Ref<string | null>;
  retainedSelection: Ref<{ userId: string; value: WorkspaceSelection | null } | null>;
  teamCreateAttempt: Ref<TeamCreateAttempt | null>;
  uncertainTeamAttempt: TeamCreateAttempt | null;
  teamCreateInput: TeamCreateInput;
  legacyRecoveryPassphrase: string;
  setUncertainTeamAttempt: (value: TeamCreateAttempt | null) => void;
  setTeamCreateInput: (value: TeamCreateInput) => void;
  setTeamCreateOpen: (value: boolean) => void;
  setTeamCreating: (value: boolean) => void;
  setTeamCreateError: (value: string) => void;
  setTeamCreateMessage: (value: string) => void;
  setLegacyWorkspaceAttempt: (value: LegacyWorkspaceAttempt | null) => void;
  setLegacyRecoveryPassphrase: (value: string) => void;
  setLegacyRecovering: (value: boolean) => void;
  setLegacyRecoveryError: (value: string) => void;
  setSelectionMessage: (value: string) => void;
  reloadWorkspace: () => void;
  onOpenWorkspace: (location: WorkspaceSelection) => void;
};

/** Replays the RPC an older build used to create a team together with its first activity. */
async function requestLegacyWorkspaceCreation(client: SupabaseClient, attempt: LegacyWorkspaceAttempt, passphrase: string | null) {
  const args = {
    p_operation_id: attempt.id,
    p_team_name: attempt.input.teamName,
    p_event_name: attempt.input.eventName,
    p_display_name: attempt.input.displayName,
  };
  return attempt.input.locations
    ? await client.rpc(
        attempt.input.configurePassphrase ? 'create_team_and_event_with_halls_and_passphrase' : 'create_team_and_event_with_halls',
        {
          ...args,
          p_days: attempt.input.eventDays,
          p_hours: attempt.input.eventHours,
          ...activityLocationArguments(attempt.input.locations),
          ...(attempt.input.configurePassphrase ? { p_passphrase: passphrase } : {}),
        },
      ).setHeader('Authorization', await mapRequestBearer(client, attempt.userId))
    : attempt.input.membershipMode === 'selected'
      ? await client.rpc('create_team_and_event_selected', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
      : attempt.input.eventHours
        ? await client.rpc('create_team_and_event_with_schedule', { ...args, p_days: attempt.input.eventDays, p_hours: attempt.input.eventHours })
        : attempt.input.eventDays
          ? await client.rpc('create_team_and_event_with_days', { ...args, p_days: attempt.input.eventDays })
          : await client.rpc('create_team_and_event', args);
}

export function createTeamCreationActions({
  client, user, busy, mutation, authVersion, mounted, verifiedUserId, retainedSelection, teamCreateAttempt,
  uncertainTeamAttempt, teamCreateInput, legacyRecoveryPassphrase, setUncertainTeamAttempt, setTeamCreateInput,
  setTeamCreateOpen, setTeamCreating, setTeamCreateError, setTeamCreateMessage, setLegacyWorkspaceAttempt,
  setLegacyRecoveryPassphrase, setLegacyRecovering, setLegacyRecoveryError, setSelectionMessage, reloadWorkspace, onOpenWorkspace,
}: TeamCreationContext) {
  async function createTeam(retry?: TeamCreateAttempt) {
    if (!client || !user || busy || mutation.current) return;
    if (uncertainTeamAttempt && !retry) {
      setTeamCreateError('请先核对上次提交的结果，再创建其他团队。');
      return;
    }
    const input: TeamCreateInput = retry?.input ?? {
      teamName: teamCreateInput.teamName.trim(),
      displayName: teamCreateInput.displayName.trim(),
    };
    if (!input.teamName || !input.displayName) {
      setTeamCreateError('请填写团队名称和你在团队内的显示名。');
      return;
    }
    const previous = teamCreateAttempt.current;
    const attempt = retry ?? (previous?.userId === user.id && sameTeamCreateInput(previous.input, input)
      ? previous
      : { id: operationId(), userId: user.id, input });
    if (attempt.userId !== user.id || cloudConfig.status !== 'configured') return;
    try {
      const persisted = readTeamAttempt(window.sessionStorage, cloudConfig.projectRef, user.id);
      if (persisted && !uncertainTeamAttempt && persisted.id !== attempt.id) {
        teamCreateAttempt.current = persisted;
        setUncertainTeamAttempt(persisted);
        setTeamCreateInput(persisted.input);
        setTeamCreateError('已恢复上次尚未核对的创建进度。请先核对上次内容，再决定是否另建团队。');
        return;
      }
      saveTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch (cause) {
      setTeamCreateError(cause instanceof Error ? cause.message : '浏览器暂时无法保存创建进度，请允许本站使用会话存储后重试。');
      return;
    }
    teamCreateAttempt.current = attempt;
    mutation.current = true;
    const authTicket = authVersion.current;
    setTeamCreating(true);
    setTeamCreateError('');
    setTeamCreateMessage('');
    try {
      const created = await createStandaloneTeam(client, attempt.userId, {
        operationId: attempt.id,
        teamName: attempt.input.teamName,
        displayName: attempt.input.displayName,
      });
      if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      try {
        clearTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
        setTeamCreateMessage(created.duplicate ? '已找到上次建立的团队。' : '团队已建立，进入团队后即可创建活动。');
      } catch {
        setTeamCreateMessage('团队已建立。浏览器暂时无法清除创建进度，下次进入时可再核对同一次操作。');
      }
      teamCreateAttempt.current = null;
      setUncertainTeamAttempt(null);
      setTeamCreateInput(emptyTeamCreateInput);
      setTeamCreateOpen(false);
      retainedSelection.current = { userId: attempt.userId, value: { teamId: created.teamId, eventId: null } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中新团队，但浏览器未能保存选择，下次打开页面时请重新选择。'); }
      reloadWorkspace();
      onOpenWorkspace({ teamId: created.teamId, eventId: null });
    } catch (cause) {
      if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
        const rpcCode = cause && typeof cause === 'object' && 'code' in cause ? String((cause as { code?: unknown }).code ?? '') : '';
        const rpcStatus = cause && typeof cause === 'object' && 'status' in cause ? Number((cause as { status?: unknown }).status ?? 0) : 0;
        if (canClearRejectedEventAttempt(Boolean(retry), rpcStatus, rpcCode)) {
          clearTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          teamCreateAttempt.current = null;
          setUncertainTeamAttempt(null);
        } else {
          setUncertainTeamAttempt(attempt);
        }
        setTeamCreateError(cause instanceof Error ? cause.message : '连接中断，创建结果尚未确认。请重试上次内容以核对结果。');
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setTeamCreating(false);
    }
  }

  async function recoverLegacyWorkspace(attempt: LegacyWorkspaceAttempt) {
    if (!client || !user || busy || mutation.current || cloudConfig.status !== 'configured') return;
    if (attempt.userId !== user.id) return;
    let passphrase: string | null = null;
    if (attempt.input.configurePassphrase && legacyRecoveryPassphrase.trim()) {
      passphrase = legacyRecoveryPassphrase.trim();
    }
    mutation.current = true;
    const authTicket = authVersion.current;
    setLegacyRecovering(true);
    setLegacyRecoveryError('');
    try {
      const result = await requestLegacyWorkspaceCreation(client, attempt, passphrase);
      if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      if (result.error) {
        if (result.error.code === '23514' && /deleted/i.test(result.error.message)) {
          clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setLegacyWorkspaceAttempt(null);
          setLegacyRecoveryPassphrase('');
          setTeamCreateMessage('上次旧版创建对应的活动已被删除，已清理待恢复记录。');
          return;
        }
        if (canClearRejectedEventAttempt(true, result.status, result.error.code)) {
          clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setLegacyWorkspaceAttempt(null);
          setLegacyRecoveryPassphrase('');
        }
        const passphraseError = attempt.input.configurePassphrase ? activityCreationPassphraseError(result.error) : undefined;
        setLegacyRecoveryError(passphraseError ?? '暂未能确认旧版创建结果，请稍后重试或查看已有团队列表。');
        return;
      }
      const value = result.data as { teamId?: unknown; eventId?: unknown; duplicate?: unknown } | null;
      if (!value || typeof value.teamId !== 'string' || typeof value.eventId !== 'string' || typeof value.duplicate !== 'boolean') {
        setLegacyRecoveryError('暂未能确认旧版创建结果，请稍后重试。');
        return;
      }
      if (attempt.input.priorityMode && attempt.input.priorityMode !== 'three_tier') {
        try {
          await updateEventPriorityMode(client, { teamId: value.teamId, eventId: value.eventId, userId: attempt.userId }, attempt.input.priorityMode, new AbortController().signal, attempt.id);
        } catch {
          if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
            setLegacyRecoveryError('旧版团队与活动已核对完成，但优先级模式尚未确认，可点击核对以重试。');
          }
          return;
        }
        if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      }
      clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
      setLegacyWorkspaceAttempt(null);
      setLegacyRecoveryPassphrase('');
      setTeamCreateMessage(value.duplicate ? '已核对并恢复升级前的团队与活动。' : '已补齐完成升级前的团队与活动创建。');
      retainedSelection.current = { userId: attempt.userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage('已选中恢复的活动，但浏览器未能保存选择。'); }
      reloadWorkspace();
      onOpenWorkspace({ teamId: value.teamId, eventId: value.eventId });
    } catch {
      if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
        setLegacyRecoveryError('网络波动，暂未能核对旧版创建结果，请重试。');
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setLegacyRecovering(false);
    }
  }

  return { createTeam, recoverLegacyWorkspace };
}
