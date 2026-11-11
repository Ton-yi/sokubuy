import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createFieldChatVenueRoom, FieldChatError, fieldChatRoomNameMax, loadFieldChatRooms,
  setFieldChatRoomName, type FieldChatRoom, type FieldChatScope,
} from '../lib/field-chat.ts';
import './field-chat-room-editor.css';

type RoomCatalog = Awaited<ReturnType<typeof loadFieldChatRooms>>;
type Props = {
  client: SupabaseClient;
  scope: Pick<FieldChatScope, 'teamId' | 'eventId' | 'userId'>;
  eventDay: string | null;
  venueId?: string;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onChange?: (room: FieldChatRoom) => void;
  catalog?: RoomCatalog;
};

export default function FieldChatRoomEditor(props: Props) {
  const { teamId, eventId, userId } = props.scope;
  return <RoomSettings key={JSON.stringify([teamId, eventId, userId, props.eventDay, props.venueId])} {...props} />;
}

function RoomSettings({ client, scope, eventDay, venueId, disabled, onBusyChange, onChange, catalog }: Props) {
  const { teamId, eventId, userId } = scope;
  const [loaded, setLoaded] = useState<RoomCatalog>();
  const [draft, setDraft] = useState<{ name: string; expectedName: string | null }>();
  const [conflicted, setConflicted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const operation = useRef<AbortController | null>(null);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;
  const needsCatalog = catalog === undefined;
  const current = catalog ?? loaded;
  const room = targetRoom(current);
  const venue = current?.venueOptions.find(option => option.id === venueId);
  const blocked = disabled || busy;

  useEffect(() => {
    if (!needsCatalog) return;
    const controller = new AbortController();
    void loadFieldChatRooms(client, { teamId, eventId, userId }, eventDay, controller.signal)
      .then(next => { if (!controller.signal.aborted) setLoaded(next); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, teamId, eventId, userId, eventDay, needsCatalog]);

  useEffect(() => () => {
    if (!operation.current) return;
    operation.current.abort();
    operation.current = null;
    busyCallback.current?.(false);
  }, []);

  function targetRoom(data?: RoomCatalog) {
    return data?.rooms.find(item => venueId ? item.kind === 'venue' && item.venueId === venueId : item.kind === 'day');
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (blocked || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    busyCallback.current?.(true);
    try { await action(controller.signal); }
    catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof FieldChatError && cause.conflict) setConflicted(true);
      setError(errorText(cause));
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
        busyCallback.current?.(false);
      }
    }
  }

  function reload() {
    void run(async signal => {
      const next = await loadFieldChatRooms(client, scope, eventDay, signal);
      if (signal.aborted) return;
      setLoaded(next);
      const latest = targetRoom(next);
      if (latest) onChange?.(latest);
      setDraft(undefined);
      setConflicted(false);
    });
  }

  function create() {
    if (!current?.canManage || !venue || !eventDay) return;
    void run(async signal => {
      const id = await createFieldChatVenueRoom(client, scope, eventDay, venue.id, signal);
      const next = await loadFieldChatRooms(client, scope, eventDay, signal);
      if (signal.aborted) return;
      const created = targetRoom(next);
      if (created?.id !== id) throw new FieldChatError('暂时无法核对新建的聊天室，请重试。');
      setLoaded(next);
      onChange?.(created);
      setNotice('场馆聊天室已创建。');
    });
  }

  const name = draft?.name ?? room?.customName ?? '';
  const stale = conflicted || Boolean(draft && draft.expectedName !== room?.customName);

  function save(value: string) {
    if (!room || !current?.canManage || stale || (value.trim() || null) === room.customName) return;
    void run(async signal => {
      const next = await setFieldChatRoomName(client, scope, room, value, signal);
      if (signal.aborted) return;
      setLoaded(previous => previous && { ...previous, rooms: previous.rooms.map(item => item.id === next.id ? next : item) });
      onChange?.(next);
      setDraft(undefined);
      setNotice(next.customName ? '聊天室名称已保存。' : '已恢复默认名称。');
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(name);
  }

  return <div className="field-chat-room-editor">
    {!current ? (!error && <p role="status">正在读取聊天室…</p>)
      : !current.canManage ? <p role="status">当前账号无法编辑聊天室。</p>
        : room ? <form onSubmit={submit} aria-label={venueId ? '编辑场馆聊天室名称' : '编辑当天聊天室名称'}>
          <label>聊天室名称<input value={name} placeholder={room.defaultLabel}
            maxLength={fieldChatRoomNameMax * 2} disabled={blocked} onChange={event => {
              setDraft({ name: event.currentTarget.value, expectedName: draft ? draft.expectedName : room.customName });
              if (!stale) setError('');
              setNotice('');
            }} /></label>
          <div className="field-chat-room-editor-actions">
            <button type="submit" className="secondary" disabled={blocked || stale || (name.trim() || null) === room.customName}>
              {busy ? '处理中…' : '保存聊天室名称'}
            </button>
            {room.customName !== null && <button type="button" className="text-button" disabled={blocked || stale} onClick={() => save('')}>恢复默认名称</button>}
          </div>
        </form>
          : venue && eventDay ? <button type="button" className="secondary" disabled={blocked} onClick={create}>
            {busy ? '正在创建…' : '创建场馆聊天室'}
          </button> : <p role="status">{venueId ? '请先将该场馆的展厅加入当天活动。' : '暂时无法打开当天聊天室。'}</p>}
    {error && <p className="field-chat-room-editor-error" role="alert">{error}</p>}
    {stale && !error && <p className="field-chat-room-editor-error" role="alert">聊天室名称已更新，请读取最新名称。</p>}
    {((!current && error) || stale) && <button type="button" className="text-button" disabled={blocked} onClick={reload}>
      {stale ? '读取最新名称' : '重新读取聊天室'}
    </button>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : '暂时无法保存聊天室设置，请重试。';
}
