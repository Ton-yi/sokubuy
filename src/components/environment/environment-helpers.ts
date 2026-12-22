import type { TeamCreateInput } from '../../lib/team-attempt.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import { getLocale, type SupportedLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator, workspaceTeamRoleLabel } from '../../i18n/workspace.ts';

export const foregroundRefreshInterval = 15_000;

export const workspaceTeamLabel = (team: TeamRow, locale: SupportedLocale = getLocale()) =>
  team.membershipKind === 'event_guest'
    ? getWorkspaceTranslator(locale)('roleEventGuestOnly')
    : workspaceTeamRoleLabel(team.role, locale);

export const emptyTeamCreateInput: TeamCreateInput = { teamName: '', displayName: '' };

export function activityLocationError(code: string, locale: SupportedLocale = getLocale()) {
  const t = getWorkspaceTranslator(locale);
  if (code === '23503') return t('helperLocChanged');
  if (code === '23505') return t('helperLocDuplicate');
  return undefined;
}

export function activityCreationPassphraseError(error: { code: string; message: string }, locale: SupportedLocale = getLocale()) {
  const t = getWorkspaceTranslator(locale);
  if (error.code === '23505' && error.message === 'The passphrase is already in use for this joining type. Choose another.') {
    return t('helperPassphraseConflict');
  }
  if (error.code === '22023' && error.message === 'The activity creation operation was already used with different content.') {
    return t('helperPassphraseMismatch');
  }
  return undefined;
}

export function readAuthReturn() {
  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const error = query.get('error') ?? fragment.get('error');
  return { present: query.has('code') || error !== null, declined: error === 'access_denied' };
}

export function clearAuthReturn() {
  const url = new URL(window.location.href);
  for (const key of ['code', 'error', 'error_code', 'error_description']) url.searchParams.delete(key);
  if (new URLSearchParams(url.hash.slice(1)).has('error')) url.hash = '#login';
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
