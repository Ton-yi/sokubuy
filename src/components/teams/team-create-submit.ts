import type { SupabaseClient } from '@supabase/supabase-js';
import { updateTeamSlug } from '../../lib/access-passphrases.ts';
import { createStandaloneTeam } from '../../lib/activity-lifecycle.ts';
import { inspectSlugInput, normalizeSlugInput } from '../../lib/clean-routes.ts';
import { canClearRejectedEventAttempt } from '../../lib/event-attempt.ts';
import { operationId } from '../../lib/id.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import {
  clearTeamAttempt, readTeamAttempt, sameTeamCreateInput, saveTeamAttempt, type TeamCreateAttempt,
} from '../../lib/team-attempt.ts';
import {
  describeTeamEditorError, draftFromTeamProfile, executeTeamCreateWithProfile,
  isTeamProfileFieldsDirty, isTeamSlugDirty, toSaveTeamProfileInput, type TeamEditorDraft,
} from '../../lib/team-editor-flow.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { saveTeamProfile, validateTeamProfileDraft, type TeamProfile } from '../../lib/team-profile.ts';

/** Placeholder id used only to validate a create-mode profile draft before the team exists. */
const VALIDATION_TEAM_ID = '00000000-0000-4000-8000-000000000000';

export function isTeamSlugDraftValid(slug: string): boolean {
  const status = inspectSlugInput(slug).status;
  return status === 'empty' || status === 'valid';
}

export function isCreateProfileDraftValid(draft: TeamEditorDraft): boolean {
  return isTeamSlugDraftValid(draft.slug)
    && validateTeamProfileDraft(toSaveTeamProfileInput(draft, VALIDATION_TEAM_ID, 0, false)).ok;
}

export type TeamEditSaveOutcome =
  | { ok: true; profile: TeamProfile }
  | { ok: false; profile?: TeamProfile; error: unknown; stage: 'profile' | 'slug' };

export async function submitTeamEdit(options: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  profile: TeamProfile;
  draft: TeamEditorDraft;
  baseline: TeamEditorDraft;
  signal: AbortSignal;
}): Promise<TeamEditSaveOutcome> {
  const { client, userId, teamId, draft, baseline, signal } = options;
  let current = options.profile;
  const profileDirty = isTeamProfileFieldsDirty(draft, baseline);
  const slugDirty = isTeamSlugDirty(draft, baseline);

  if (profileDirty) {
    try {
      const input = toSaveTeamProfileInput(draft, teamId, current.revision, draft.name.trim() !== current.teamName);
      const saved = await saveTeamProfile(client, userId, input, signal);
      current = { ...saved.profile, ...(saved.profile.slug !== undefined ? {} : current.slug !== undefined ? { slug: current.slug } : {}) };
    } catch (error) {
      return { ok: false, error, stage: 'profile' };
    }
  }
  if (slugDirty) {
    try {
      const nextSlug = normalizeSlugInput(draft.slug) || null;
      const updated = await updateTeamSlug(client, userId, teamId, nextSlug, signal);
      current = { ...current, slug: updated.slug };
    } catch (error) {
      return { ok: false, ...(profileDirty ? { profile: current } : {}), error, stage: 'slug' };
    }
  }
  return { ok: true, profile: current };
}

/** Reads the unverified team-create attempt persisted in sessionStorage (same key as the legacy panel). */
export function readPendingTeamAttempt(userId: string): TeamCreateAttempt | null {
  if (cloudConfig.status !== 'configured' || typeof window === 'undefined') return null;
  try { return readTeamAttempt(window.sessionStorage, cloudConfig.projectRef, userId); } catch { return null; }
}

function forgetAttempt(attempt: TeamCreateAttempt) {
  if (cloudConfig.status !== 'configured' || typeof window === 'undefined') return;
  try { clearTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt); } catch { /* Next visit can verify the same operation again. */ }
}

export type TeamCreateSubmitOutcome =
  | { kind: 'restored'; attempt: TeamCreateAttempt; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'create_failed'; attempt: TeamCreateAttempt | null; message: string }
  | { kind: 'profile_failed'; attempt: TeamCreateAttempt | null; teamId: string; duplicate: boolean; message: string }
  /** `bannerError`: the team (and the rest of the profile) exists, only the follow-up banner save failed. */
  | { kind: 'done'; teamId: string; duplicate: boolean; profileSaved: boolean; bannerError?: string };

export interface TeamCreateSubmitOptions {
  client: SupabaseClient;
  userId: string;
  draft: TeamEditorDraft;
  /** Attempt currently held by the drawer (pending recovery or an earlier ambiguous submit). */
  attempt: TeamCreateAttempt | null;
  /** Set when the team exists and only the follow-up profile save failed. */
  created: { teamId: string; duplicate: boolean } | null;
  signal: AbortSignal;
}

/**
 * Standalone team creation with the shared `TeamCreateAttempt` idempotency key, followed by the
 * optional revision-0 profile save. A failed profile save is retried without creating again.
 */
export async function submitTeamCreate({ client, userId, draft, attempt: held, created, signal }: TeamCreateSubmitOptions): Promise<TeamCreateSubmitOutcome> {
  const locale = getLocale();
  const t = getWorkspaceTranslator(locale);
  const input = { teamName: draft.name.trim(), displayName: draft.displayName.trim() };
  let attempt = held;
  const replay = Boolean(held && held.userId === userId && sameTeamCreateInput(held.input, input));
  if (!created) {
    if (!input.teamName || !input.displayName) return { kind: 'blocked', message: t('teamCreateErrNeedFields') };
    if (cloudConfig.status !== 'configured' || typeof window === 'undefined') {
      return { kind: 'blocked', message: t('teamSubmitNoCloudErr') };
    }
    attempt = replay && held ? held : { id: operationId(), userId, input };
    try {
      const persisted = readTeamAttempt(window.sessionStorage, cloudConfig.projectRef, userId);
      if (persisted && persisted.id !== attempt.id) {
        return { kind: 'restored', attempt: persisted, message: t('teamCreateErrRestored') };
      }
      saveTeamAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch (cause) {
      return { kind: 'blocked', message: describeTeamEditorError(cause, t('teamCreateErrStorage')) };
    }
  }

  // A new banner master is saved in a follow-up revision, so its failure never costs the team or the rest of the profile.
  const bannerFile = draft.bannerFile;
  const core: TeamEditorDraft = bannerFile ? { ...draft, bannerFile: null, bannerPath: null, bannerCrop: null } : draft;
  const fixed = attempt;
  const result = await executeTeamCreateWithProfile({
    input: { ...core, attemptId: fixed?.id ?? '', teamName: fixed?.input.teamName ?? input.teamName, displayName: fixed?.input.displayName ?? input.displayName },
    existingTeamId: created?.teamId ?? null,
    existingDuplicate: created?.duplicate ?? false,
    createTeam: async id => {
      if (!fixed) throw new Error(t('teamSubmitInvalidAttemptErr'));
      return createStandaloneTeam(client, userId, { operationId: id, teamName: fixed.input.teamName, displayName: fixed.input.displayName }, signal);
    },
    saveProfile: (teamId, revision) => saveTeamProfile(client, userId, toSaveTeamProfileInput(core, teamId, revision, false), signal),
  });

  if (!result.ok && result.phase === 'create_team') {
    const error = result.error as { code?: unknown; status?: unknown } | null;
    const code = error && typeof error === 'object' ? String(error.code ?? '') : '';
    const status = error && typeof error === 'object' ? Number(error.status ?? 0) : 0;
    if (fixed && canClearRejectedEventAttempt(replay, status, code)) {
      forgetAttempt(fixed);
      return { kind: 'create_failed', attempt: null, message: describeTeamEditorError(result.error, t('teamSubmitCreateFailedErr')) };
    }
    return { kind: 'create_failed', attempt: fixed, message: describeTeamEditorError(result.error, t('teamCreateErrNetwork')) };
  }
  // The team exists now: the create attempt is verified and can be released.
  if (fixed) forgetAttempt(fixed);
  if (!result.ok) {
    return {
      kind: 'profile_failed', attempt: null, teamId: result.teamId, duplicate: result.duplicate,
      message: t('teamSubmitProfileFailedMsg', { reason: describeTeamEditorError(result.error, t('teamSubmitNetworkShort')) }),
    };
  }
  const done = { kind: 'done' as const, teamId: result.teamId, duplicate: result.duplicate, profileSaved: result.profileSaved };
  const followUpErrors: string[] = [];
  const requestedSlug = normalizeSlugInput(draft.slug);
  if (requestedSlug) {
    try {
      await updateTeamSlug(client, userId, result.teamId, requestedSlug, signal);
    } catch (cause) {
      const reason = describeTeamEditorError(cause, t('teamSubmitSlugFallback')).replace(/[。.\s]+$/u, '');
      followUpErrors.push(t('teamSubmitSlugFollowUp', { reason }));
    }
  }
  let profileSaved = result.profileSaved;
  if (bannerFile) {
    // Rebase on the saved profile (remote paths, next revision) so icon / gallery files are not uploaded twice.
    const saved = result.profile;
    const base = saved ? draftFromTeamProfile(saved) : core;
    try {
      await saveTeamProfile(client, userId, toSaveTeamProfileInput(
        { ...base, bannerFile, bannerPath: null, bannerCrop: draft.bannerCrop }, result.teamId, saved ? saved.revision : 0, false,
      ), signal);
      profileSaved = true;
    } catch (cause) {
      const reason = describeTeamEditorError(cause, t('teamSubmitNetworkShort')).replace(/[。.\s]+$/u, '');
      followUpErrors.push(t('teamSubmitBannerFollowUp', { reason }));
    }
  }
  if (followUpErrors.length > 0) {
    return { ...done, profileSaved, bannerError: t('teamSubmitFollowUpSummary', { errors: followUpErrors.join(locale === 'ja' ? '、' : locale === 'en' ? '; ' : '；') }) };
  }
  return { ...done, profileSaved };
}
