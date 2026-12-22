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
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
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
    const t = getWorkspaceTranslator(getLocale());
    if (uncertainTeamAttempt && !retry) {
      setTeamCreateError(t('teamCreateErrPendingFirst'));
      return;
    }
    const input: TeamCreateInput = retry?.input ?? {
      teamName: teamCreateInput.teamName.trim(),
      displayName: teamCreateInput.displayName.trim(),
    };
    if (!input.teamName || !input.displayName) {
      setTeamCreateError(t('teamCreateErrNeedFields'));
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
        setTeamCreateError(t('teamCreateErrRestored'));
        return;
      }
      saveTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch (cause) {
      setTeamCreateError(cause instanceof Error ? cause.message : t('teamCreateErrStorage'));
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
        setTeamCreateMessage(created.duplicate ? t('teamCreateMsgDuplicate') : t('teamCreateMsgCreated'));
      } catch {
        setTeamCreateMessage(t('teamCreateMsgNoClear'));
      }
      teamCreateAttempt.current = null;
      setUncertainTeamAttempt(null);
      setTeamCreateInput(emptyTeamCreateInput);
      setTeamCreateOpen(false);
      retainedSelection.current = { userId: attempt.userId, value: { teamId: created.teamId, eventId: null } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage(t('envMsgTeamSelectedNoSave')); }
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
        setTeamCreateError(cause instanceof Error ? cause.message : t('teamCreateErrNetwork'));
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setTeamCreating(false);
    }
  }

  async function recoverLegacyWorkspace(attempt: LegacyWorkspaceAttempt) {
    if (!client || !user || busy || mutation.current || cloudConfig.status !== 'configured') return;
    if (attempt.userId !== user.id) return;
    const t = getWorkspaceTranslator(getLocale());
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
          setTeamCreateMessage(t('legacyMsgDeleted'));
          return;
        }
        if (canClearRejectedEventAttempt(true, result.status, result.error.code)) {
          clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
          setLegacyWorkspaceAttempt(null);
          setLegacyRecoveryPassphrase('');
        }
        const passphraseError = attempt.input.configurePassphrase ? activityCreationPassphraseError(result.error) : undefined;
        setLegacyRecoveryError(passphraseError ?? t('legacyErrUnconfirmedList'));
        return;
      }
      const value = result.data as { teamId?: unknown; eventId?: unknown; duplicate?: unknown } | null;
      if (!value || typeof value.teamId !== 'string' || typeof value.eventId !== 'string' || typeof value.duplicate !== 'boolean') {
        setLegacyRecoveryError(t('legacyErrUnconfirmed'));
        return;
      }
      if (attempt.input.priorityMode && attempt.input.priorityMode !== 'three_tier') {
        try {
          await updateEventPriorityMode(client, { teamId: value.teamId, eventId: value.eventId, userId: attempt.userId }, attempt.input.priorityMode, new AbortController().signal, attempt.id);
        } catch {
          if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
            setLegacyRecoveryError(t('legacyErrPriorityUnconfirmed'));
          }
          return;
        }
        if (!mounted.current || verifiedUserId.current !== attempt.userId || authVersion.current !== authTicket) return;
      }
      clearLegacyWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
      setLegacyWorkspaceAttempt(null);
      setLegacyRecoveryPassphrase('');
      setTeamCreateMessage(value.duplicate ? t('legacyMsgRestored') : t('legacyMsgCompleted'));
      retainedSelection.current = { userId: attempt.userId, value: { teamId: value.teamId, eventId: value.eventId } };
      try { saveWorkspaceSelection(window.localStorage, cloudConfig.projectRef, attempt.userId, retainedSelection.current.value); }
      catch { setSelectionMessage(t('legacyMsgSelectNoSave')); }
      reloadWorkspace();
      onOpenWorkspace({ teamId: value.teamId, eventId: value.eventId });
    } catch {
      if (mounted.current && verifiedUserId.current === attempt.userId && authVersion.current === authTicket) {
        setLegacyRecoveryError(t('legacyErrNetwork'));
      }
    } finally {
      mutation.current = false;
      if (mounted.current) setLegacyRecovering(false);
    }
  }

  return { createTeam, recoverLegacyWorkspace };
}
