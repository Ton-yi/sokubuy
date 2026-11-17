import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { createFieldRefresh } from './field-refresh.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldBoothMark = { boothId: string; userId: string; markedAt: string };
type MarkScope = { teamId: string; eventId: string; userId: string; mapId: string };
type MarkChange = { boothId: string; marked: boolean };
type Snapshot = { key: string; marks: FieldBoothMark[]; busy?: boolean; error?: string };
const emptyMarks: readonly FieldBoothMark[] = [];

class BoothMarkAccessError extends Error {}

async function requestMarks(client: SupabaseClient, scope: MarkScope, signal: AbortSignal, change?: MarkChange) {
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, scope.userId, deadline);
    const args = { p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId, p_map_id: scope.mapId };
    const request = change ? client.rpc('set_field_booth_mark', {
      ...args, p_booth_id: change.boothId, p_marked: change.marked,
    }) : client.rpc('get_field_booth_marks', args);
    const { data, error } = await request.setHeader('Authorization', bearer).abortSignal(deadline);
    await mapRequestBearer(client, scope.userId, deadline);
    if (error?.code === '42501') throw new BoothMarkAccessError(change ? '当前无法标记这个摊位。' : '当前账号无法查看这张地图的摊位标记。');
    if (error?.code === '22023') throw new Error('该摊位已不在这张地图上。');
    if (error || !Array.isArray(data) || !data.every(mark => mark && typeof mark.boothId === 'string'
      && typeof mark.userId === 'string' && typeof mark.markedAt === 'string' && Number.isFinite(Date.parse(mark.markedAt)))) {
      throw new Error(change ? '暂时无法确认摊位标记，请重试。' : '暂时无法读取摊位标记。');
    }
    return data as FieldBoothMark[];
  });
}

export function useFieldBoothMarks(client: SupabaseClient, { teamId, eventId, userId, mapId }: MarkScope, enabled: boolean) {
  const scope = useMemo(() => ({ teamId, eventId, userId, mapId }), [teamId, eventId, userId, mapId]);
  const key = `${teamId}/${eventId}/${userId}/${mapId}`;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const write = useRef<AbortController>(undefined);
  const reads = useMemo(() => createFieldRefresh(async signal => {
    if (write.current || !navigator.onLine) return;
    try {
      const marks = await requestMarks(client, scope, signal);
      if (!signal.aborted) setSnapshot({ key, marks });
    } catch (cause) {
      if (!signal.aborted) setSnapshot(previous => ({ key,
        marks: previous?.key === key && !(cause instanceof BoothMarkAccessError) ? previous.marks : [],
        error: cause instanceof Error ? cause.message : '暂时无法读取摊位标记。',
      }));
    }
  }), [client, key, scope]);

  useEffect(() => {
    if (!enabled || !mapId) return;
    const readVisible = () => { if (document.visibilityState === 'visible') void reads.refresh(); };
    const timer = window.setInterval(readVisible, 8_000);
    document.addEventListener('visibilitychange', readVisible);
    window.addEventListener('online', readVisible);
    void reads.refresh();
    return () => {
      reads.stop();
      write.current?.abort();
      write.current = undefined;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', readVisible);
      window.removeEventListener('online', readVisible);
    };
  }, [enabled, mapId, reads]);

  const setMarked = useCallback(async (boothId: string, marked: boolean) => {
    if (!enabled || !mapId || write.current) return false;
    function fail(error: string) {
      setSnapshot(previous => ({ key, marks: previous?.key === key ? previous.marks : [], error }));
    }
    if (!navigator.onLine) { fail('联网后即可更新摊位标记。'); return false; }
    const controller = new AbortController();
    write.current = controller;
    reads.stop();
    setSnapshot(previous => ({ key, marks: previous?.key === key ? previous.marks : [], busy: true }));
    try {
      const marks = await requestMarks(client, scope, controller.signal, { boothId, marked });
      if (controller.signal.aborted) return false;
      setSnapshot({ key, marks });
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause instanceof Error ? cause.message : '暂时无法确认摊位标记，请重试。');
      return false;
    } finally {
      if (write.current === controller) write.current = undefined;
    }
  }, [client, enabled, key, mapId, reads, scope]);

  const current = snapshot?.key === key ? snapshot : undefined;
  return { marks: current?.marks ?? emptyMarks, busy: Boolean(enabled && current?.busy), error: current?.error, setMarked, refresh: reads.refresh };
}
