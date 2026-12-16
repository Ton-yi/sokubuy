import type { SupabaseClient } from '@supabase/supabase-js';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';

export const EVENT_OFFICIAL_URL_MIN_LENGTH = 10;
export const EVENT_OFFICIAL_URL_MAX_LENGTH = 1000;

const CONTROL_OR_SURROGATE = /[\u0000-\u001F\u007F\uD800-\uDFFF]/u;
const INVALID_URL_CHARS = /[\s\u3000\u0000-\u001F\u007F\uD800-\uDFFF\\]/u;
const AUTHORITY_CHECK = /^https?:\/\/([^/?#]+)(?:[/?#]|$)/i;
const PORT_RE = /^[1-9][0-9]{0,4}$/;
const HOST_DNS_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?)$/i;
const HOST_IPV4_RE = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;

/**
 * Validates and normalizes an event's official website URL.
 * Mirrors Postgres `private.event_official_url_valid(text)` in strict parity:
 * http(s), valid ASCII DNS / punycode / IPv4 host + optional port 1..65535,
 * no whitespace/control/backslash, no embedded credentials, 10–1000 chars.
 */
export function normalizeEventOfficialUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_OR_SURROGATE.test(raw)) return null;
  const trimmed = raw.replace(/^[ \u3000]+|[ \u3000]+$/g, '');
  if (
    trimmed.length < EVENT_OFFICIAL_URL_MIN_LENGTH
    || trimmed.length > EVENT_OFFICIAL_URL_MAX_LENGTH
    || INVALID_URL_CHARS.test(trimmed)
  ) {
    return null;
  }
  const authorityMatch = AUTHORITY_CHECK.exec(trimmed);
  if (!authorityMatch) return null;
  const authority = authorityMatch[1];
  if (!authority || authority.includes('@')) return null;

  const colonIdx = authority.indexOf(':');
  let host = authority;
  if (colonIdx >= 0) {
    host = authority.slice(0, colonIdx);
    const portText = authority.slice(colonIdx + 1);
    if (!PORT_RE.test(portText)) return null;
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  if (!host || host.length > 253) return null;
  if (!HOST_DNS_RE.test(host) && !HOST_IPV4_RE.test(host)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || !parsed.hostname) return null;

  return trimmed;
}

export function isValidEventOfficialUrl(value: unknown): value is string {
  return typeof value === 'string' && normalizeEventOfficialUrl(value) === value;
}

export interface SetEventOfficialUrlResult {
  teamId: string;
  eventId: string;
  officialUrl: string | null;
}

export async function setEventOfficialUrl(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  officialUrl: string | null,
  signal?: AbortSignal,
): Promise<SetEventOfficialUrlResult> {
  if (![userId, teamId, eventId].every(isAccountId)) {
    throw new Error('请选择有效的团队与活动。');
  }
  let normalized: string | null = null;
  if (officialUrl !== null) {
    const trimmed = officialUrl.trim();
    if (trimmed) {
      normalized = normalizeEventOfficialUrl(trimmed);
      if (!normalized) {
        throw new Error('请填写有效的官方网址（以 http:// 或 https:// 开头，不含空格与账号密码，最多 1000 字符）。');
      }
    }
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'set_event_official_url',
    {
      p_team_id: teamId,
      p_event_id: eventId,
      p_official_url: normalized,
    },
    signal,
  );
  if (error) {
    let message = '活动官方网址尚未确认保存，请重试。';
    if (error.code === '42501') message = '当前账号没有修改活动官方网址的权限。';
    if (error.code === '22023') message = '官方网址格式无效，请检查后重试。';
    if (error.code === 'PGRST202' || error.code === '42883') message = '请先应用活动官方网址数据库迁移。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  const returnedUrl = data?.officialUrl;
  if (
    !data
    || data.teamId !== teamId
    || data.eventId !== eventId
    || (returnedUrl !== null && !isValidEventOfficialUrl(returnedUrl))
    || returnedUrl !== normalized
  ) {
    throw new Error('活动官方网址保存结果无法核对，请刷新后重试。');
  }
  return { teamId, eventId, officialUrl: returnedUrl };
}
