import type { SupabaseClient } from '@supabase/supabase-js';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';

export const EVENT_SEARCH_KEYWORDS_MAX_LENGTH = 300;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/u;

export function normalizeEventSearchKeywords(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_CHARS.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > EVENT_SEARCH_KEYWORDS_MAX_LENGTH || trimmed.length > EVENT_SEARCH_KEYWORDS_MAX_LENGTH) {
    return null;
  }
  return trimmed;
}

export function isValidEventSearchKeywordsInput(raw: string | null | undefined): boolean {
  if (raw == null) return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return !CONTROL_CHARS.test(raw) && trimmed.length <= EVENT_SEARCH_KEYWORDS_MAX_LENGTH;
}

/** Split stored event search aliases into deduplicated display capsules. */
export function splitEventSearchKeywords(raw: string | null | undefined): string[] {
  const normalized = normalizeEventSearchKeywords(raw);
  if (!normalized) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of normalized.split(/[\s,，、/|;；]+/u)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push(clean);
  }
  return tokens;
}

export interface SetEventSearchKeywordsResult {
  teamId: string;
  eventId: string;
  searchKeywords: string | null;
}

export async function setEventSearchKeywords(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  searchKeywords: string | null,
  signal?: AbortSignal,
): Promise<SetEventSearchKeywordsResult> {
  if (![userId, teamId, eventId].every(isAccountId)) {
    throw new Error('请选择有效的团队与活动。');
  }
  let normalized: string | null = null;
  if (searchKeywords !== null) {
    const trimmed = searchKeywords.trim();
    if (trimmed) {
      normalized = normalizeEventSearchKeywords(trimmed);
      if (!normalized) {
        throw new Error('搜索用展会原名／别名最多 300 字符，且不能包含控制字符。');
      }
    }
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'set_event_search_keywords',
    {
      p_team_id: teamId,
      p_event_id: eventId,
      p_search_keywords: normalized,
    },
    signal,
  );
  if (error) {
    let message = '活动搜索关键词尚未确认保存，请重试。';
    if (error.code === '42501') message = '当前账号没有修改活动搜索关键词的权限。';
    if (error.code === '22023') message = '搜索关键词格式无效，最多 300 字符。';
    if (error.code === 'PGRST202' || error.code === '42883') message = '请先应用活动搜索关键词数据库迁移。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  const returned = data?.searchKeywords ?? null;
  if (
    !data
    || data.teamId !== teamId
    || data.eventId !== eventId
    || (returned !== null && typeof returned !== 'string')
    || returned !== normalized
  ) {
    throw new Error('活动搜索关键词保存结果无法核对，请刷新后重试。');
  }
  return { teamId, eventId, searchKeywords: returned };
}
