import type { TeamCreateInput } from '../../lib/team-attempt.ts';
import { teamRoleLabels, type TeamRow } from '../../lib/workspace-selection.ts';

export const foregroundRefreshInterval = 15_000;

export const workspaceTeamLabel = (team: TeamRow) => team.membershipKind === 'event_guest' ? '仅参与活动' : teamRoleLabels[team.role];

export const emptyTeamCreateInput: TeamCreateInput = { teamName: '', displayName: '' };

export function activityLocationError(code: string) {
  if (code === '23503') return '有会场或展厅已变更，请重新读取目录后选择。';
  if (code === '23505') return '该名称已存在。请选择目录中的会场或展厅，或使用其他名称。';
  return undefined;
}

export function activityCreationPassphraseError(error: { code: string; message: string }) {
  if (error.code === '23505' && error.message === 'The passphrase is already in use for this joining type. Choose another.') {
    return '该合言葉已被其他活动使用。请换一个后重试。';
  }
  if (error.code === '22023' && error.message === 'The activity creation operation was already used with different content.') {
    return '此次输入与上次提交不同。请重新输入原合言葉，或留空核对是否已创建。';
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
