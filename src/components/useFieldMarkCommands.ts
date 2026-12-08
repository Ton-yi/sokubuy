import { isConflictCode } from '../lib/conflict-code.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { availableFieldMarkCommands, parseFieldMarkCommandSnapshot, validateFieldMarkCommands,
  type FieldMarkCommand, type FieldMarkCommandScope, type FieldMarkCommandSnapshot } from '../lib/field-mark-commands.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import { operationId } from '../lib/id.ts';

type Scope = { teamId: string; eventId: string; userId: string };
type Update = { group: FieldMarkCommandScope; expected: string | null; revision: string; items: readonly FieldMarkCommand[] };
class CommandsAccessError extends Error {}
class CommandsMigrationPending extends Error {}
const noCommands: readonly FieldMarkCommand[] = [];
const legacyCommands = availableFieldMarkCommands(parseFieldMarkCommandSnapshot({ personal: null, shared: null, canManage: false }));

async function request(client: SupabaseClient, scope: Scope, life: AbortSignal, update?: Update) {
  return withFieldRequestDeadline(life, async signal => {
    const bearer = await mapRequestBearer(client, scope.userId, signal);
    const args = { p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId };
    const rpc = update ? client.rpc('set_field_mark_commands', { ...args, p_scope: update.group, p_expected_revision: update.expected,
      p_operation_id: update.revision, p_items: update.items }) : client.rpc('list_field_mark_commands', args);
    const { data, error } = await rpc.setHeader('Authorization', bearer).abortSignal(signal);
    await mapRequestBearer(client, scope.userId, signal);
    if (!update && error?.code === 'PGRST202') throw new CommandsMigrationPending('服务器暂未提供自定义快捷指令。');
    if (error?.code === '42501') throw new CommandsAccessError('当前账号没有这项快捷指令权限。');
    if (isConflictCode(error?.code)) throw new Error('快捷指令已在别处修改，请读取最新内容后再编辑。');
    if (error?.code === '22023') throw new Error('请核对快捷指令的名称和具体字段。');
    if (error) throw new Error(update ? '快捷指令暂时未能确认保存，请重试。' : '暂时无法读取自定义快捷指令。');
    return parseFieldMarkCommandSnapshot(data);
  });
}

export function useFieldMarkCommands(client: SupabaseClient, { userId, teamId, eventId }: Scope, enabled: boolean, visible: boolean) {
  const binding = useMemo(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const [state, setState] = useState<{ binding: typeof binding; snapshot?: FieldMarkCommandSnapshot; error?: string; useDefaults?: boolean }>();
  const session = useRef<{ binding: typeof binding; life: AbortController; sequence: number; reading: boolean; writing: boolean;
    attempt?: { key: string; id: string } } | null>(null);
  const refresh = useCallback(async () => {
    const live = session.current;
    if (!live || live.binding !== binding || live.writing || live.reading) return;
    live.reading = true;
    const sequence = ++live.sequence;
    try {
      const snapshot = await request(binding.client, binding, live.life.signal);
      if (session.current === live && live.sequence === sequence) setState({ binding, snapshot });
    } catch (cause) {
      if (session.current === live && live.sequence === sequence) setState(previous => ({
        binding, useDefaults: cause instanceof CommandsMigrationPending,
        snapshot: !(cause instanceof CommandsAccessError) && previous?.binding === binding ? previous.snapshot : undefined,
        error: cause instanceof Error ? cause.message : '暂时无法读取快捷指令。',
      }));
    } finally { if (live.sequence === sequence) live.reading = false; }
  }, [binding]);

  useEffect(() => {
    if (!enabled) { setState(undefined); return; }
    const live = { binding, life: new AbortController(), sequence: 0, reading: false, writing: false };
    session.current = live;
    void refresh();
    return () => { live.life.abort(); session.current = null; };
  }, [binding, enabled, refresh]);

  useEffect(() => {
    if (!enabled || !visible) return;
    const readVisible = () => { if (!document.hidden && navigator.onLine) void refresh(); };
    readVisible();
    const timer = window.setInterval(readVisible, 30_000);
    document.addEventListener('visibilitychange', readVisible);
    window.addEventListener('online', readVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', readVisible);
      window.removeEventListener('online', readVisible);
    };
  }, [enabled, visible, refresh]);

  async function save(group: FieldMarkCommandScope, items: readonly FieldMarkCommand[], expected: string | null) {
    const live = session.current;
    if (!enabled || !live || live.binding !== binding || live.writing) throw new Error('请稍后重试。');
    validateFieldMarkCommands(items);
    const key = JSON.stringify([group, expected, items]);
    if (live.attempt?.key !== key) live.attempt = { key, id: operationId() };
    live.writing = true;
    live.sequence++;
    live.reading = false;
    try {
      const snapshot = await request(client, binding, live.life.signal, { group, items, expected, revision: live.attempt.id });
      if (session.current !== live) throw new Error('已离开原活动。');
      live.attempt = undefined;
      setState({ binding, snapshot });
      return snapshot[group];
    } catch (cause) {
      live.writing = false;
      if (session.current === live) {
        if (cause instanceof CommandsAccessError) setState({ binding, error: cause.message });
        void refresh();
      }
      throw cause;
    } finally { live.writing = false; }
  }

  const current = enabled && state?.binding === binding ? state : undefined;
  const snapshot = current?.snapshot;
  const commands = useMemo(() => snapshot ? availableFieldMarkCommands(snapshot) : current?.useDefaults ? legacyCommands : noCommands, [snapshot, current?.useDefaults]);
  return { commands, snapshot, error: current?.error, refresh, save };
}
export type FieldMarkCommandController = ReturnType<typeof useFieldMarkCommands>;
