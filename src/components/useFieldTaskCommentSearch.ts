import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';

type SearchScope = { teamId: string; eventId: string; userId: string; day: string | null };
type SearchResult = { key: string; matches: ReadonlyMap<string, readonly string[]>; error?: boolean };
const emptyMatches: SearchResult['matches'] = new Map();

async function searchComments(client: SupabaseClient, { teamId, eventId, userId, day }: SearchScope, query: string, signal: AbortSignal) {
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('search_field_task_comments', {
    p_team_id: teamId, p_event_id: eventId, p_day: day, p_query: query,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  if (error || !Array.isArray(data)) throw new Error('评论搜索暂不可用。');
  const matches = new Map<string, string[]>();
  for (const entry of data) {
    if (!entry || typeof entry.taskId !== 'string' || !Array.isArray(entry.terms) ||
      !entry.terms.every((term: unknown) => typeof term === 'string')) throw new Error('评论搜索结果暂不可用。');
    matches.set(entry.taskId, entry.terms);
  }
  return matches;
}

export function useFieldTaskCommentSearch(client: SupabaseClient, { teamId, eventId, userId, day }: SearchScope, query: string, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<SearchResult>();
  const retry = useCallback(() => setAttempt(previous => previous + 1), []);
  const active = enabled && Boolean(query);
  const key = JSON.stringify([teamId, eventId, userId, day, query]);

  useEffect(() => {
    if (!active) return;
    const channel = client.channel(`field-comment-search:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_task_comments', filter: `event_id=eq.${eventId}` }, retry)
      .subscribe(status => { if (status === 'SUBSCRIBED') retry(); });
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      void client.removeChannel(channel);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [active, client, eventId, retry]);

  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      void withFieldRequestDeadline(request.signal, signal => searchComments(client, { teamId, eventId, userId, day }, query, signal))
        .then(matches => { if (!request.signal.aborted) setResult({ key, matches }); })
        .catch(() => { if (!request.signal.aborted) setResult({ key, matches: emptyMatches, error: true }); });
    }, 220);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [active, attempt, client, day, eventId, key, query, teamId, userId]);

  const current = active && result?.key === key ? result : undefined;
  return { matches: current?.matches ?? emptyMatches, loading: active && !current, error: current?.error, retry };
}
