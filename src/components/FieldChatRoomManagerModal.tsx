import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Archive,
  ArchiveRestore,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Lock,
  MapPin,
  MessageCircle,
  MessagesSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  createFieldChatRoom,
  FieldChatError,
  fieldChatRoomNameMax,
  listEventFieldChatRooms,
  reorderFieldChatRooms,
  updateFieldChatRoom,
  type EventFieldChatRoomsSnapshot,
  type FieldChatEventHallOption,
  type FieldChatEventRoom,
  type FieldChatScope,
} from '../lib/field-chat.ts';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
} from '../ui/index.ts';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import './field-chat-room-manager.css';

export type FieldChatRoomManagerModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: SupabaseClient;
  scope: Pick<FieldChatScope, 'teamId' | 'eventId' | 'userId'>;
  eventName?: string;
  disabled?: boolean;
  onRoomsChanged?: () => void;
  initialEventDay?: string | null;
};

type Failure = { message: string; conflict: boolean };
type MutationOutcome = { notice: string; snapshot?: EventFieldChatRoomsSnapshot };

const mobileQuery = '(max-width: 859px)';
const noticeTimeoutMs = 5000;
const refreshKey = 'refresh';
const archiveExplanation = '归档后将保留全部历史消息，仅从现场切换菜单中隐藏';

function readMobileLayout(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(mobileQuery).matches;
}

function useIsMobileLayout(): boolean {
  const [mobile, setMobile] = useState<boolean>(readMobileLayout);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(mobileQuery);
    const sync = () => setMobile(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return mobile;
}

function countChars(value: string): number {
  return [...value.trim()].length;
}

function toFailure(error: unknown): Failure {
  if (error instanceof FieldChatError) {
    const fallback = error.denied
      ? '当前账号没有管理此活动聊天室的权限。'
      : '聊天室操作未完成，请稍后重试。';
    const message = error.message || fallback;
    return {
      message: error.conflict ? `${message}（列表可能已被其他成员修改，请刷新后重试）` : message,
      conflict: error.conflict,
    };
  }
  if (error instanceof Error && error.message) return { message: error.message, conflict: false };
  return { message: '聊天室操作未完成，请检查网络后重试。', conflict: false };
}

function dayLabel(day: string, eventDays: readonly string[], spaced: boolean): string {
  const index = eventDays.indexOf(day);
  if (index < 0) return day;
  return spaced ? `第 ${index + 1} 天 · ${day}` : `第${index + 1}天 · ${day}`;
}

function findDuplicateHallNames(snapshot: EventFieldChatRoomsSnapshot | null): Set<string> {
  const venuesByName = new Map<string, Set<string>>();
  const add = (name: string, venue: string) => {
    const venues = venuesByName.get(name) ?? new Set<string>();
    venues.add(venue);
    venuesByName.set(name, venues);
  };
  snapshot?.hallOptions.forEach(hall => add(hall.name, hall.venueName));
  snapshot?.rooms.forEach(room => {
    if (room.hallName) add(room.hallName, room.hallVenueName ?? '');
  });
  const duplicates = new Set<string>();
  venuesByName.forEach((venues, name) => {
    if (venues.size > 1) duplicates.add(name);
  });
  return duplicates;
}

function hallOptionLabel(hall: FieldChatEventHallOption, duplicates: ReadonlySet<string>): string {
  return duplicates.has(hall.name) ? `${hall.name}（${hall.venueName}）` : hall.name;
}

function roomHallLabel(room: FieldChatEventRoom, duplicates: ReadonlySet<string>): string {
  if (!room.hallName) return '';
  return duplicates.has(room.hallName) && room.hallVenueName
    ? `${room.hallName}（${room.hallVenueName}）`
    : room.hallName;
}

function sortActiveRooms(rooms: readonly FieldChatEventRoom[]): FieldChatEventRoom[] {
  return rooms
    .map((room, index) => ({ room, index }))
    .filter(entry => !entry.room.archivedAt)
    .sort((a, b) => a.room.sortOrder - b.room.sortOrder || a.index - b.index)
    .map(entry => entry.room);
}

type RoomBadgesProps = {
  room: FieldChatEventRoom;
  eventDays: readonly string[];
  duplicates: ReadonlySet<string>;
  countText: string;
};

function RoomBadges({ room, eventDays, duplicates, countText }: RoomBadgesProps) {
  const hallText = roomHallLabel(room, duplicates);
  return (
    <ul className="fcrm-badges" aria-label="聊天室范围">
      {room.kind === 'main' && (
        <li className="fcrm-badge fcrm-badge--accent">
          <MessagesSquare size={12} aria-hidden="true" />主聊天室
        </li>
      )}
      {hallText && (
        <li className="fcrm-badge fcrm-badge--hall">
          <MapPin size={12} aria-hidden="true" />{hallText}
        </li>
      )}
      <li className="fcrm-badge fcrm-badge--day">
        <CalendarDays size={12} aria-hidden="true" />
        {room.eventDay === null ? '全活动共用' : dayLabel(room.eventDay, eventDays, false)}
      </li>
      {room.kind === 'venue' && (
        <li className="fcrm-badge fcrm-badge--venue">
          <Building2 size={12} aria-hidden="true" />场馆
        </li>
      )}
      <li className="fcrm-badge fcrm-badge--count">
        <MessageCircle size={12} aria-hidden="true" />{countText}
      </li>
    </ul>
  );
}

export default function FieldChatRoomManagerModal({
  open,
  onOpenChange,
  client,
  scope,
  eventName,
  disabled = false,
  onRoomsChanged,
  initialEventDay = null,
}: FieldChatRoomManagerModalProps) {
  const uid = useId();
  const isMobile = useIsMobileLayout();
  const rpcScope = useMemo<FieldChatScope>(
    () => ({ teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId }),
    [scope.teamId, scope.eventId, scope.userId],
  );

  const [snapshot, setSnapshot] = useState<EventFieldChatRoomsSnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [formName, setFormName] = useState('');
  const [formHall, setFormHall] = useState('');
  const [formDay, setFormDay] = useState('');
  const [formHint, setFormHint] = useState<string | null>(null);
  const [formAttempted, setFormAttempted] = useState(false);

  const sessionRef = useRef<AbortController | null>(null);
  const busyRef = useRef<string | null>(null);
  const seededRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const createFirstFieldRef = useRef<HTMLSelectElement>(null);
  const createNameRef = useRef<HTMLInputElement>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const onRoomsChangedRef = useRef(onRoomsChanged);
  onRoomsChangedRef.current = onRoomsChanged;

  const fetchSnapshot = useCallback(
    (signal: AbortSignal) => listEventFieldChatRooms(client, rpcScope, { includeArchived: true }, signal),
    [client, rpcScope],
  );

  const refresh = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || busyRef.current !== null) return;
    const { signal } = session;
    busyRef.current = refreshKey;
    setBusy(refreshKey);
    setError(null);
    setNotice(null);
    try {
      const next = await fetchSnapshot(signal);
      if (!signal.aborted) setSnapshot(next);
    } catch (caught) {
      if (!signal.aborted) setError(toFailure(caught));
    } finally {
      if (sessionRef.current === session) {
        busyRef.current = null;
        setBusy(null);
      }
    }
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!open) return undefined;
    const session = new AbortController();
    sessionRef.current = session;
    busyRef.current = null;
    seededRef.current = false;
    setBusy(null);
    setError(null);
    setNotice(null);
    setEditingId(null);
    setConfirmArchiveId(null);
    setArchivedOpen(false);
    setCreateOpen(false);
    setFormName('');
    setFormHall('');
    setFormHint(null);
    setFormAttempted(false);
    setSnapshot(prev => (prev && prev.teamId === rpcScope.teamId && prev.eventId === rpcScope.eventId ? prev : null));
    void refresh();
    return () => {
      session.abort();
      if (sessionRef.current === session) sessionRef.current = null;
      busyRef.current = null;
    };
  }, [open, refresh, rpcScope]);

  const eventDays = useMemo<string[]>(() => snapshot?.eventDays ?? [], [snapshot]);
  const hallOptions = useMemo<FieldChatEventHallOption[]>(() => snapshot?.hallOptions ?? [], [snapshot]);
  const activeRooms = useMemo(() => sortActiveRooms(snapshot?.rooms ?? []), [snapshot]);
  const archivedRooms = useMemo(() => (snapshot?.rooms ?? []).filter(room => Boolean(room.archivedAt)), [snapshot]);
  const duplicates = useMemo(() => findDuplicateHallNames(snapshot), [snapshot]);
  const defaultDay = initialEventDay && eventDays.includes(initialEventDay) ? initialEventDay : '';

  useEffect(() => {
    if (!open || !snapshot || seededRef.current) return;
    seededRef.current = true;
    setFormDay(defaultDay);
  }, [open, snapshot, defaultDay]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), noticeTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!editingId) return;
    const input = renameInputRef.current;
    input?.focus({ preventScroll: true });
    input?.select();
  }, [editingId]);

  useEffect(() => {
    if (!confirmArchiveId) return;
    rootRef.current
      ?.querySelector<HTMLButtonElement>('[data-fcrm-confirm-cancel]')
      ?.focus({ preventScroll: true });
  }, [confirmArchiveId]);

  useEffect(() => {
    if (createOpen) createFirstFieldRef.current?.focus({ preventScroll: true });
  }, [createOpen]);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target || editingId || confirmArchiveId) return;
    pendingFocusRef.current = null;
    rootRef.current
      ?.querySelector<HTMLButtonElement>(`[data-fcrm-focus="${target}"]`)
      ?.focus({ preventScroll: true });
  }, [editingId, confirmArchiveId]);

  const canManage = snapshot?.canManage === true;
  const canMutate = canManage && !disabled;
  const locked = busy !== null;
  const loading = busy === refreshKey;

  async function mutate(
    key: string,
    action: (signal: AbortSignal) => Promise<MutationOutcome>,
    onSuccess?: () => void,
  ): Promise<void> {
    const session = sessionRef.current;
    if (!session || busyRef.current !== null) return;
    const { signal } = session;
    busyRef.current = key;
    setBusy(key);
    setError(null);
    setNotice(null);
    let changed = false;
    try {
      const outcome = await action(signal);
      changed = true;
      const next = outcome.snapshot ?? (await fetchSnapshot(signal));
      if (signal.aborted) return;
      setSnapshot(next);
      setNotice(outcome.notice);
      onSuccess?.();
    } catch (caught) {
      if (signal.aborted) return;
      const failure = toFailure(caught);
      if (changed) {
        onSuccess?.();
        setError({ message: `修改已保存，但刷新列表失败：${failure.message}`, conflict: failure.conflict });
      } else {
        setError(failure);
      }
    } finally {
      if (sessionRef.current === session) {
        busyRef.current = null;
        setBusy(null);
      }
      if (changed) onRoomsChangedRef.current?.();
    }
  }

  function close() {
    onOpenChange(false);
  }

  function moveRoom(room: FieldChatEventRoom, index: number, delta: -1 | 1) {
    const target = index + delta;
    const ids = activeRooms.map(item => item.id);
    const current = ids[index];
    const swapped = ids[target];
    if (current === undefined || swapped === undefined) return;
    ids[index] = swapped;
    ids[target] = current;
    const archived = (snapshot?.rooms ?? []).filter(item => Boolean(item.archivedAt));
    pendingFocusRef.current = null;
    void mutate(`reorder:${room.id}`, async signal => {
      const result = await reorderFieldChatRooms(client, rpcScope, ids, signal);
      const archivedIds = new Set(archived.map(item => item.id));
      return {
        snapshot: {
          ...result,
          rooms: [...result.rooms.filter(item => !item.archivedAt && !archivedIds.has(item.id)), ...archived],
        },
        notice: `已将「${room.label}」${delta < 0 ? '上移' : '下移'}`,
      };
    });
  }

  function startEdit(room: FieldChatEventRoom) {
    setNotice(null);
    setError(null);
    setConfirmArchiveId(null);
    setEditName(room.customName ?? room.label);
    setEditingId(room.id);
  }

  function cancelEdit(roomId: string) {
    pendingFocusRef.current = `edit-${roomId}`;
    setEditingId(null);
  }

  function saveRename(room: FieldChatEventRoom, override?: string) {
    const trimmed = (override ?? editName).trim();
    const plainCustom = room.kind === 'custom' && room.hallId === null;
    if (!trimmed && plainCustom) return;
    if (countChars(trimmed) > fieldChatRoomNameMax) return;
    const unchanged = trimmed ? trimmed === room.label && trimmed === (room.customName ?? room.label) : room.customName === null;
    if (override === undefined && unchanged) {
      cancelEdit(room.id);
      return;
    }
    void mutate(`rename:${room.id}`, async signal => {
      const updated = await updateFieldChatRoom(client, rpcScope, {
        roomId: room.id,
        name: trimmed,
        expectedUpdatedAt: room.updatedAt ?? null,
      }, signal);
      return {
        notice: trimmed ? `已重命名为「${updated.label}」` : `已恢复默认名称「${updated.label}」`,
      };
    }, () => {
      pendingFocusRef.current = `edit-${room.id}`;
      setEditingId(null);
    });
  }

  function onRenameKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, roomId: string) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelEdit(roomId);
  }

  function startArchive(room: FieldChatEventRoom) {
    setNotice(null);
    setError(null);
    setEditingId(null);
    setConfirmArchiveId(room.id);
  }

  function cancelArchive(roomId: string) {
    pendingFocusRef.current = `archive-${roomId}`;
    setConfirmArchiveId(null);
  }

  function confirmArchive(room: FieldChatEventRoom) {
    if (room.kind === 'main') return;
    void mutate(`archive:${room.id}`, async signal => {
      await updateFieldChatRoom(client, rpcScope, {
        roomId: room.id,
        archived: true,
        expectedUpdatedAt: room.updatedAt ?? null,
      }, signal);
      return { notice: `已归档「${room.label}」，历史消息已保留` };
    }, () => setConfirmArchiveId(null));
  }

  function restoreRoom(room: FieldChatEventRoom) {
    void mutate(`restore:${room.id}`, async signal => {
      await updateFieldChatRoom(client, rpcScope, {
        roomId: room.id,
        archived: false,
        expectedUpdatedAt: room.updatedAt ?? null,
      }, signal);
      return { notice: `已恢复「${room.label}」` };
    });
  }

  function changeFormDay(next: string) {
    setFormDay(next);
    if (next && formHall) {
      const hall = hallOptions.find(option => option.id === formHall);
      if (!hall || !hall.eventDays.includes(next)) {
        setFormHall('');
        setFormHint('所选日期未配置该展厅，已重置为不绑定展厅');
        return;
      }
    }
    setFormHint(null);
  }

  function resetCreateForm() {
    setFormName('');
    setFormHall('');
    setFormDay(defaultDay);
    setFormHint(null);
    setFormAttempted(false);
  }

  function toggleCreate() {
    setNotice(null);
    if (createOpen) resetCreateForm();
    setCreateOpen(!createOpen);
  }

  const selectedHall = hallOptions.find(option => option.id === formHall) ?? null;
  const formCount = countChars(formName);
  const formTooLong = formCount > fieldChatRoomNameMax;
  const formNameMissing = !selectedHall && formCount === 0;

  function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormAttempted(true);
    if (formTooLong || formNameMissing) {
      createNameRef.current?.focus();
      return;
    }
    const trimmed = formName.trim();
    void mutate('create', async signal => {
      const created = await createFieldChatRoom(client, rpcScope, {
        name: trimmed || null,
        hallId: formHall || null,
        eventDay: formDay || null,
      }, signal);
      return { notice: `已新建聊天室「${created.label}」` };
    }, () => {
      resetCreateForm();
      setCreateOpen(false);
    });
  }

  function renderActiveRoom(room: FieldChatEventRoom, index: number): ReactNode {
    const editing = canMutate && editingId === room.id;
    const confirming = canMutate && confirmArchiveId === room.id && room.kind !== 'main';
    const showDefault = room.customName !== null && room.customName !== room.defaultLabel;
    const canRestoreDefault = room.customName !== null && (room.kind !== 'custom' || room.hallId !== null);
    const plainCustom = room.kind === 'custom' && room.hallId === null;
    const editCount = countChars(editName);
    const editTooLong = editCount > fieldChatRoomNameMax;
    const editMissing = plainCustom && editCount === 0;
    const inputId = `${uid}-rename-${room.id}`;
    const helpId = `${inputId}-help`;
    return (
      <li key={room.id} className={`fcrm-room${editing ? ' is-editing' : ''}${confirming ? ' is-confirming' : ''}`}>
        <div className="fcrm-room-head">
          <div className="fcrm-room-titles">
            <p className="fcrm-room-title">{room.label}</p>
            {showDefault && <p className="fcrm-room-default">默认：{room.defaultLabel}</p>}
          </div>
          {canMutate && (
            <div className="fcrm-room-actions" role="group" aria-label={`「${room.label}」的管理操作`}>
              <Button variant="ghost" size="icon" className="fcrm-icon-btn" aria-label="上移聊天室"
                title="上移" disabled={locked || index === 0} onClick={() => moveRoom(room, index, -1)}>
                <ChevronUp size={16} aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="icon" className="fcrm-icon-btn" aria-label="下移聊天室"
                title="下移" disabled={locked || index === activeRooms.length - 1}
                onClick={() => moveRoom(room, index, 1)}>
                <ChevronDown size={16} aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="icon" className="fcrm-icon-btn" aria-label="重命名聊天室"
                title="重命名" data-fcrm-focus={`edit-${room.id}`} aria-expanded={editing}
                disabled={locked} onClick={() => (editing ? cancelEdit(room.id) : startEdit(room))}>
                <Pencil size={15} aria-hidden="true" />
              </Button>
              {room.kind === 'main' ? (
                <span className="fcrm-lock" role="img" title="主聊天室不可归档" aria-label="主聊天室不可归档">
                  <Lock size={13} aria-hidden="true" />
                  <span className="fcrm-lock-text" aria-hidden="true">不可归档</span>
                </span>
              ) : (
                <Button variant="ghost" size="icon" className="fcrm-icon-btn fcrm-icon-btn--danger"
                  aria-label="归档聊天室" title="归档" data-fcrm-focus={`archive-${room.id}`}
                  aria-expanded={confirming} disabled={locked}
                  onClick={() => (confirming ? cancelArchive(room.id) : startArchive(room))}>
                  <Archive size={15} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
        </div>
        <RoomBadges room={room} eventDays={eventDays} duplicates={duplicates}
          countText={`${room.messageCount} 条消息`} />
        {editing && (
          <form className="fcrm-inline-form" onSubmit={event => { event.preventDefault(); saveRename(room); }}>
            <div className="fcrm-field-head">
              <label className="fcrm-field-label" htmlFor={inputId}>聊天室名称</label>
              <span className={`fcrm-count${editTooLong ? ' is-over' : ''}`}>{editCount} / {fieldChatRoomNameMax}</span>
            </div>
            <input ref={renameInputRef} id={inputId} className="fcrm-input" value={editName}
              maxLength={fieldChatRoomNameMax} placeholder={room.defaultLabel} autoComplete="off"
              aria-describedby={helpId} aria-invalid={editTooLong || editMissing || undefined}
              disabled={locked} onChange={event => setEditName(event.target.value)}
              onKeyDown={event => onRenameKeyDown(event, room.id)} />
            <p id={helpId} className={`fcrm-help${editTooLong || editMissing ? ' is-error' : ''}`}>
              {editTooLong
                ? `名称最多 ${fieldChatRoomNameMax} 个字符`
                : editMissing
                  ? '自定义聊天室需要填写名称'
                  : plainCustom
                    ? '名称会显示在现场聊天室切换菜单中'
                    : `留空则恢复默认名称「${room.defaultLabel}」`}
            </p>
            <div className="fcrm-inline-buttons">
              {canRestoreDefault && (
                <Button variant="ghost" size="sm" className="fcrm-btn-leading" disabled={locked}
                  onClick={() => saveRename(room, '')}>
                  <RotateCcw size={14} aria-hidden="true" />恢复默认
                </Button>
              )}
              <Button variant="ghost" size="sm" disabled={locked} onClick={() => cancelEdit(room.id)}>
                <X size={14} aria-hidden="true" />取消
              </Button>
              <Button variant="primary" size="sm" type="submit" loading={busy === `rename:${room.id}`}
                disabled={locked || editTooLong || editMissing}>
                <Check size={14} aria-hidden="true" />保存
              </Button>
            </div>
          </form>
        )}
        {confirming && (
          <div className="fcrm-confirm" role="group" aria-label={`确认归档「${room.label}」`}>
            <p className="fcrm-confirm-text">
              <Archive size={14} aria-hidden="true" />
              <span>{archiveExplanation}</span>
            </p>
            <div className="fcrm-inline-buttons">
              <Button variant="ghost" size="sm" data-fcrm-confirm-cancel="" disabled={locked}
                onClick={() => cancelArchive(room.id)}>
                取消
              </Button>
              <Button variant="danger" size="sm" loading={busy === `archive:${room.id}`} disabled={locked}
                onClick={() => confirmArchive(room)}>
                确认归档
              </Button>
            </div>
          </div>
        )}
      </li>
    );
  }

  function renderArchivedRoom(room: FieldChatEventRoom): ReactNode {
    const editing = canMutate && editingId === room.id;
    const plainCustom = room.kind === 'custom' && room.hallId === null;
    const editCount = countChars(editName);
    const editTooLong = editCount > fieldChatRoomNameMax;
    const editMissing = plainCustom && editCount === 0;
    const inputId = `${uid}-rename-${room.id}`;
    const helpId = `${inputId}-help`;
    return (
      <li key={room.id} className={`fcrm-room fcrm-room--archived${editing ? ' is-editing' : ''}`}>
        <div className="fcrm-room-head">
          <div className="fcrm-room-titles">
            <p className="fcrm-room-title">{room.label}</p>
            {room.customName !== null && room.customName !== room.defaultLabel && (
              <p className="fcrm-room-default">默认：{room.defaultLabel}</p>
            )}
          </div>
          {canMutate && (
            <div className="fcrm-room-actions">
              <Button variant="ghost" size="icon" className="fcrm-icon-btn" aria-label="重命名已归档聊天室"
                title="重命名" data-fcrm-focus={`edit-${room.id}`} aria-expanded={editing}
                disabled={locked} onClick={() => (editing ? cancelEdit(room.id) : startEdit(room))}>
                <Pencil size={15} aria-hidden="true" />
              </Button>
              <Button variant="tonal" size="sm" loading={busy === `restore:${room.id}`} disabled={locked}
                aria-label={`恢复聊天室「${room.label}」`} onClick={() => restoreRoom(room)}>
                <ArchiveRestore size={14} aria-hidden="true" />恢复
              </Button>
            </div>
          )}
        </div>
        <RoomBadges room={room} eventDays={eventDays} duplicates={duplicates}
          countText={`已保留 ${room.messageCount} 条历史消息`} />
        {editing && (
          <form className="fcrm-inline-form" onSubmit={event => { event.preventDefault(); saveRename(room); }}>
            <div className="fcrm-field-head">
              <label className="fcrm-field-label" htmlFor={inputId}>聊天室名称</label>
              <span className={`fcrm-count${editTooLong ? ' is-over' : ''}`}>{editCount} / {fieldChatRoomNameMax}</span>
            </div>
            <input ref={renameInputRef} id={inputId} className="fcrm-input" value={editName}
              maxLength={fieldChatRoomNameMax} placeholder={room.defaultLabel} autoComplete="off"
              aria-describedby={helpId} aria-invalid={editTooLong || editMissing || undefined}
              disabled={locked} onChange={event => setEditName(event.target.value)}
              onKeyDown={event => onRenameKeyDown(event, room.id)} />
            <p id={helpId} className={`fcrm-help${editTooLong || editMissing ? ' is-error' : ''}`}>
              {editTooLong
                ? `名称最多 ${fieldChatRoomNameMax} 个字符`
                : editMissing
                  ? '自定义聊天室需要填写名称后才可恢复'
                  : '重命名后即可正常恢复该聊天室'}
            </p>
            <div className="fcrm-inline-buttons">
              <Button variant="ghost" size="sm" disabled={locked} onClick={() => cancelEdit(room.id)}>
                <X size={14} aria-hidden="true" />取消
              </Button>
              <Button variant="primary" size="sm" type="submit" loading={busy === `rename:${room.id}`}
                disabled={locked || editTooLong || editMissing}>
                <Check size={14} aria-hidden="true" />保存
              </Button>
            </div>
          </form>
        )}
      </li>
    );
  }

  const createPanelId = `${uid}-create`;
  const archivedListId = `${uid}-archived`;
  const nameInputId = `${uid}-create-name`;
  const nameHelpId = `${nameInputId}-help`;
  const metaParts: string[] = [];
  if (eventName) metaParts.push(eventName);
  if (snapshot) metaParts.push(`${activeRooms.length} 个启用中的聊天室`);
  const meta = metaParts.join(' · ');
  const explanation = '排序决定现场切换菜单中的顺序；归档会隐藏聊天室并保留历史消息。';
  const showNameError = formTooLong || (formAttempted && formNameMissing);

  const createSection = canManage ? (
    <section className={`fcrm-create${createOpen ? ' is-open' : ''}`} aria-label="新建聊天室">
      <button type="button" className="fcrm-create-toggle" aria-expanded={createOpen}
        aria-controls={createOpen ? createPanelId : undefined} disabled={disabled || (locked && !createOpen)}
        onClick={toggleCreate}>
        <span className="fcrm-create-icon" aria-hidden="true">
          {createOpen ? <X size={16} /> : <Plus size={16} />}
        </span>
        <span className="fcrm-create-copy">
          <span className="fcrm-create-title">{createOpen ? '收起新建表单' : '新建聊天室'}</span>
          <span className="fcrm-create-sub">可绑定展厅、限定日期，或建立全活动共用的联络群</span>
        </span>
      </button>
      {createOpen && (
        <form id={createPanelId} className="fcrm-create-panel" onSubmit={submitCreate} noValidate>
          <div className="fcrm-form-grid">
            <div className="fcrm-field">
              <label className="fcrm-field-label" htmlFor={`${uid}-create-hall`}>
                <MapPin size={13} aria-hidden="true" />关联展厅
              </label>
              <select ref={createFirstFieldRef} id={`${uid}-create-hall`} className="fcrm-select" value={formHall}
                disabled={locked || disabled}
                onChange={event => { setFormHall(event.target.value); setFormHint(null); }}>
                <option value="">不绑定展厅</option>
                {hallOptions.map(hall => {
                  const unavailable = formDay !== '' && !hall.eventDays.includes(formDay);
                  return (
                    <option key={hall.id} value={hall.id} disabled={unavailable}>
                      {hallOptionLabel(hall, duplicates)}{unavailable ? '（所选日期未配置）' : ''}
                    </option>
                  );
                })}
              </select>
            </div>
            <div className="fcrm-field">
              <label className="fcrm-field-label" htmlFor={`${uid}-create-day`}>
                <CalendarDays size={13} aria-hidden="true" />适用日期
              </label>
              <select id={`${uid}-create-day`} className="fcrm-select" value={formDay}
                disabled={locked || disabled} onChange={event => changeFormDay(event.target.value)}>
                <option value="">全活动跨日共用</option>
                {eventDays.map(day => (
                  <option key={day} value={day}>{dayLabel(day, eventDays, true)}</option>
                ))}
              </select>
            </div>
          </div>
          {formHint && <p className="fcrm-hint" role="status">{formHint}</p>}
          <div className="fcrm-field">
            <div className="fcrm-field-head">
              <label className="fcrm-field-label" htmlFor={nameInputId}>
                聊天室名称
                <span className={selectedHall ? 'fcrm-tag-optional' : 'fcrm-tag-required'}>
                  {selectedHall ? '选填' : '必填'}
                </span>
              </label>
              <span className={`fcrm-count${formTooLong ? ' is-over' : ''}`}>{formCount} / {fieldChatRoomNameMax}</span>
            </div>
            <input ref={createNameRef} id={nameInputId} className="fcrm-input" value={formName}
              maxLength={fieldChatRoomNameMax} autoComplete="off" disabled={locked || disabled}
              aria-describedby={nameHelpId} aria-invalid={showNameError || undefined}
              aria-required={!selectedHall}
              placeholder={selectedHall ? `留空则默认使用「${selectedHall.name}」` : '例如：后勤总群、紧急调度、第1天联络'}
              onChange={event => setFormName(event.target.value)} />
            <p id={nameHelpId} className={`fcrm-help${showNameError ? ' is-error' : ''}`}>
              {formTooLong
                ? `名称最多 ${fieldChatRoomNameMax} 个字符`
                : formAttempted && formNameMissing
                  ? '未绑定展厅时请填写聊天室名称'
                  : selectedHall
                    ? '留空时使用展厅名称，之后仍可随时改名'
                    : '未绑定展厅时需要填写名称，便于现场成员识别'}
            </p>
          </div>
          <div className="fcrm-form-actions">
            <Button variant="ghost" size="sm" disabled={locked} onClick={toggleCreate}>取消</Button>
            <Button variant="primary" size="sm" type="submit" loading={busy === 'create'}
              disabled={locked || disabled || formTooLong}>
              <Plus size={14} aria-hidden="true" />创建聊天室
            </Button>
          </div>
        </form>
      )}
    </section>
  ) : null;

  const body = (
    <div ref={rootRef} className="fcrm-root" aria-busy={loading || undefined}>
      {isMobile && (
        <p className="fcrm-intro">
          {meta && <span className="fcrm-intro-meta">{meta}</span>}
          <span>{explanation}</span>
        </p>
      )}
      {error && (
        <div className={`fcrm-banner fcrm-banner--error${error.conflict ? ' is-conflict' : ''}`} role="alert">
          <p className="fcrm-banner-text">{error.message}</p>
          <Button variant={error.conflict ? 'primary' : 'secondary'} size="sm" disabled={locked}
            onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden="true" />刷新列表
          </Button>
        </div>
      )}
      <div className="fcrm-status-slot" role="status" aria-live="polite">
        {notice && (
          <p className="fcrm-banner fcrm-banner--ok">
            <Check size={14} aria-hidden="true" /><span>{notice}</span>
          </p>
        )}
      </div>
      {!snapshot && loading && (
        <div className="fcrm-loading">
          <p className="fcrm-loading-text"><RefreshCw size={14} className="fcrm-spin" aria-hidden="true" />正在加载聊天室…</p>
          <div className="fcrm-skeleton" aria-hidden="true" />
          <div className="fcrm-skeleton" aria-hidden="true" />
          <div className="fcrm-skeleton" aria-hidden="true" />
        </div>
      )}
      {snapshot && (
        <>
          {!snapshot.canManage && (
            <p className="fcrm-banner fcrm-banner--info">
              当前账号仅可查看此活动的聊天室配置；如需新建、排序或归档，请联系活动管理员。
            </p>
          )}
          {snapshot.canManage && disabled && (
            <p className="fcrm-banner fcrm-banner--info">当前暂不可修改聊天室配置，列表仅供查看。</p>
          )}
          {createSection}
          <section className="fcrm-section" aria-labelledby={`${uid}-active-title`}>
            <div className="fcrm-section-head">
              <h3 id={`${uid}-active-title`} className="fcrm-section-title">启用中的聊天室</h3>
              <span className="fcrm-section-count">{activeRooms.length}</span>
            </div>
            {activeRooms.length > 0 ? (
              <ul className="fcrm-list">{activeRooms.map((room, index) => renderActiveRoom(room, index))}</ul>
            ) : (
              <p className="fcrm-empty">暂无启用中的聊天室。</p>
            )}
          </section>
          {archivedRooms.length > 0 && (
            <section className="fcrm-section fcrm-archived">
              <button type="button" className="fcrm-disclosure" aria-expanded={archivedOpen}
                aria-controls={archivedListId} onClick={() => setArchivedOpen(value => !value)}>
                <ChevronRight size={15} className="fcrm-disclosure-icon" aria-hidden="true" />
                <span>已归档聊天室 ({archivedRooms.length})</span>
              </button>
              <ul id={archivedListId} className="fcrm-list fcrm-list--archived" hidden={!archivedOpen}>
                {archivedRooms.map(room => renderArchivedRoom(room))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );

  if (isMobile) {
    return (
      <MobileBottomSheet open={open} title="聊天室管理" scene="expressive" className="fcrm-mobile-sheet"
        onClose={close}
        headerAction={(
          <Button variant="ghost" size="icon" aria-label="刷新聊天室列表" disabled={locked}
            onClick={() => void refresh()}>
            <RefreshCw size={16} className={loading ? 'fcrm-spin' : undefined} aria-hidden="true" />
          </Button>
        )}>
        {body}
      </MobileBottomSheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={next => onOpenChange(next)}>
      <DialogContent size="lg" scene="crisp" scrollable className="fcrm-dialog" closeLabel="关闭聊天室管理">
        <DialogCompactHeader>
          <DialogTitle>聊天室管理</DialogTitle>
          <DialogDescription className="fcrm-dialog-desc">
            {meta && <span className="fcrm-intro-meta">{meta}</span>}
            <span>{explanation}</span>
          </DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="fcrm-dialog-body">{body}</DialogScrollBody>
        <DialogStickyFooter className="fcrm-dialog-footer">
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => void refresh()}>
            <RefreshCw size={14} className={loading ? 'fcrm-spin' : undefined} aria-hidden="true" />刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={close}>关闭</Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}
