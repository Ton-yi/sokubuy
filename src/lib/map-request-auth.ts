import type { SupabaseClient } from '@supabase/supabase-js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Pin each request to its initiating account, then recheck after asynchronous work before using its result. */
export async function mapRequestBearer(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (!uuid.test(userId)) throw new Error('请选择有效的登录账号。');
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  const session = data.session;
  if (error || session?.user.id !== userId || session.user.is_anonymous === true ||
    typeof session.access_token !== 'string' || !session.access_token.trim()) {
    throw new Error('登录账号已变化，请重新确认登录后操作地图。');
  }
  return `Bearer ${session.access_token}`;
}
