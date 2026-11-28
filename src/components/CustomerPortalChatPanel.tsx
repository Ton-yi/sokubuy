import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  Eye,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  RotateCw,
  Send,
  TriangleAlert,
} from 'lucide-react';
import {
  CustomerPortalAccessError,
  CustomerPortalLockedError,
  CustomerPortalReadOnlyError,
  formatPortalChatRoomDisplay,
  loadCustomerPortalChatMessages,
  sendCustomerPortalChatMessage,
  type CustomerPortalAuthorizedChatRoom,
  type CustomerPortalChatMessage,
  type CustomerPortalInfo,
} from '../lib/customer-portal.ts';
import { fieldChatBoothPlainText } from '../lib/field-chat-booths.ts';
import { fieldChatAtEnd } from '../lib/field-chat-scroll.ts';
import { operationId } from '../lib/id.ts';
import { Button } from '../ui/index.ts';
import './customer-portal-chat.css';

export type CustomerPortalChatPanelProps = {
  scene?: 'crisp' | 'expressive';
  mobileShell?: boolean;
  client: SupabaseClient;
  token: string;
  portal: CustomerPortalInfo;
  days?: readonly string[];
  active: boolean;
  onReloadPortal: () => void;
};

type RoomDraftState = {
  body: string;
  attempt: { body: string; operationId: string } | null;
};

const MAX_CHAT_BODY = 2000;
const CHAT_PAGE_SIZE = 50;
const CHAT_POLL_MS = 5_000;

const clockFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
});

const dateHeaderFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  month: '2-digit',
  day: '2-digit',
});

function codePointCount(value: string): number {
  return [...value].length;
}

function mergePortalChatMessages(
  current: readonly CustomerPortalChatMessage[],
  next: readonly CustomerPortalChatMessage[],
): CustomerPortalChatMessage[] {
  if (!next.length) return current as CustomerPortalChatMessage[];
  const byId = new Map(current.map(item => [item.id, item] as const));
  let changed = false;
  for (const message of next) {
    const existing = byId.get(message.id);
    if (existing && JSON.stringify(existing) === JSON.stringify(message)) continue;
    byId.set(message.id, message);
    changed = true;
  }
  if (!changed) return current as CustomerPortalChatMessage[];
  return [...byId.values()].sort((a, b) => {
    const left = BigInt(a.sequence);
    const right = BigInt(b.sequence);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function messageDayKey(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return dateHeaderFormat.format(date);
}

function roomKindLabel(room: CustomerPortalAuthorizedChatRoom): string {
  if (room.kind === 'main') return '主聊天室';
  if (room.kind === 'day') return '活动日';
  return '场馆';
}

export default function CustomerPortalChatPanel({
  scene = 'crisp',
  mobileShell = false,
  client,
  token,
  portal,
  days,
  active,
  onReloadPortal,
}: CustomerPortalChatPanelProps) {
  const rooms = portal.chatRooms;
  const effectiveDays = days ?? portal.days;
  const [selectedRoomId, setSelectedRoomId] = useState<string>(() => rooms[0]?.roomId ?? '');
  const [sendingRoomId, setSendingRoomId] = useState<string | null>(null);
  const draftsRef = useRef<Map<string, RoomDraftState>>(new Map());

  useEffect(() => {
    if (!rooms.length) {
      setSelectedRoomId('');
      return;
    }
    if (!rooms.some(room => room.roomId === selectedRoomId)) {
      setSelectedRoomId(rooms[0]!.roomId);
    }
  }, [rooms, selectedRoomId]);

  const handleDraftChange = useCallback((roomId: string, next: RoomDraftState) => {
    if (!next.body && !next.attempt) {
      draftsRef.current.delete(roomId);
    } else {
      draftsRef.current.set(roomId, next);
    }
  }, []);

  const currentRoom = useMemo(
    () => rooms.find(room => room.roomId === selectedRoomId) ?? rooms[0],
    [rooms, selectedRoomId],
  );

  if (!rooms.length || !currentRoom) {
    return (
      <section data-ui-scene={scene} data-mobile-shell={mobileShell || undefined} className="portal-chat portal-chat--empty" aria-label="现场聊天">
        <MessageSquare size={22} aria-hidden="true" />
        <p>当前未授权任何现场聊天室。</p>
      </section>
    );
  }

  return (
    <section data-mobile-shell={mobileShell || undefined} className="portal-chat" aria-label="现场聊天" data-ui-scene={scene}>
      <div className="portal-chat__rooms" role="tablist" aria-label="已授权聊天室">
        {rooms.map(room => {
          const selected = room.roomId === currentRoom.roomId;
          const writable = room.permission === 'write';
          const display = formatPortalChatRoomDisplay(room, effectiveDays);
          const switchBlocked = sendingRoomId !== null && !selected;
          return (
            <button
              key={room.roomId}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={display.ariaLabel}
              disabled={switchBlocked}
              className="portal-chat__room-pill"
              data-selected={selected || undefined}
              data-permission={room.permission}
              onClick={() => {
                if (!switchBlocked) setSelectedRoomId(room.roomId);
              }}
            >
              <span className="portal-chat__room-kind">{roomKindLabel(room)}</span>
              {display.dateLabel && (
                <span className="portal-chat__room-day ui-num">{display.dateLabel}</span>
              )}
              <span className="portal-chat__room-label">{room.label}</span>
              <span className="portal-chat__room-perm" data-permission={room.permission}>
                {writable ? '可发言' : '仅查看'}
              </span>
            </button>
          );
        })}
      </div>

      <PortalChatRoomView scene={scene}
        key={currentRoom.roomId}
        client={client}
        token={token}
        portal={portal}
        days={effectiveDays}
        room={currentRoom}
        active={active}
        initialDraft={draftsRef.current.get(currentRoom.roomId)}
        onDraftChange={handleDraftChange}
        onSendingChange={busy => setSendingRoomId(busy ? currentRoom.roomId : null)}
        onReloadPortal={onReloadPortal}
      />
    </section>
  );
}

function PortalChatRoomView({
  scene,
  client,
  token,
  portal,
  days,
  room,
  active,
  initialDraft,
  onDraftChange,
  onSendingChange,
  onReloadPortal,
}: {
  scene: NonNullable<CustomerPortalChatPanelProps['scene']>;
  client: SupabaseClient;
  token: string;
  portal: CustomerPortalInfo;
  days: readonly string[];
  room: CustomerPortalAuthorizedChatRoom;
  active: boolean;
  initialDraft?: RoomDraftState;
  onDraftChange: (roomId: string, next: RoomDraftState) => void;
  onSendingChange: (sending: boolean) => void;
  onReloadPortal: () => void;
}) {
  const [messages, setMessages] = useState<CustomerPortalChatMessage[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'offline' | 'denied'>('loading');
  const [syncError, setSyncError] = useState('');
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState(() => initialDraft?.body ?? '');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [retryAvailable, setRetryAvailable] = useState(false);

  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Mount-scoped controller for user actions (send / loadOlder), independent of tab visibility.
  const actionControllerRef = useRef<AbortController | null>(null);
  const afterCursorRef = useRef<string | undefined>(undefined);
  const initializedRef = useRef(false);
  const refreshRef = useRef<() => void>(() => {});
  const onReloadRef = useRef(onReloadPortal);
  onReloadRef.current = onReloadPortal;
  const onSendingChangeRef = useRef(onSendingChange);
  onSendingChangeRef.current = onSendingChange;

  const followEndRef = useRef(true);
  const restoreScrollRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const attemptRef = useRef<{ body: string; operationId: string } | null>(initialDraft?.attempt ?? null);

  const roomDisplay = useMemo(() => formatPortalChatRoomDisplay(room, days), [room, days]);
  const trimmedCustomerName = portal.customerName.trim();
  const canWritePermission = room.permission === 'write';
  const eventClosed = portal.eventClosed;
  const missingCustomerName = canWritePermission && !eventClosed && !portal.hasValidCustomerName;
  const canSendNow = Boolean(
    room.canSend && canWritePermission && !eventClosed && portal.hasValidCustomerName && status !== 'denied',
  );

  const applyReadDenial = useCallback((message: string) => {
    setMessages([]);
    setHasOlder(false);
    afterCursorRef.current = undefined;
    initializedRef.current = false;
    setStatus('denied');
    setSyncError(message || '当前聊天室未授权查看或链接已失效，请刷新页面核对。');
    onReloadRef.current();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    actionControllerRef.current = controller;
    return () => {
      controller.abort();
      actionControllerRef.current = null;
      onSendingChangeRef.current(false);
    };
  }, []);

  useEffect(() => {
    onDraftChange(room.roomId, { body: draft, attempt: attemptRef.current });
  }, [room.roomId, draft, onDraftChange]);

  useEffect(() => {
    if (!active) {
      refreshRef.current = () => {};
      return;
    }

    const pollController = new AbortController();
    let syncing = false;
    let queued = false;
    let denied = false;

    async function sync() {
      if (pollController.signal.aborted || denied) return;
      if (syncing) {
        queued = true;
        return;
      }
      syncing = true;
      try {
        const cursor = afterCursorRef.current;
        let page = await loadCustomerPortalChatMessages(
          client,
          token,
          room.roomId,
          cursor ? { after: cursor } : {},
          pollController.signal,
        );
        if (pollController.signal.aborted) return;
        setMessages(current => mergePortalChatMessages(current, page));
        const wasInitial = !initializedRef.current;
        if (wasInitial) {
          setHasOlder(page.length === CHAT_PAGE_SIZE);
          initializedRef.current = true;
        }
        if (page.length) {
          afterCursorRef.current = page[page.length - 1]!.sequence;
        } else if (wasInitial && afterCursorRef.current === undefined) {
          afterCursorRef.current = '0';
        }
        while (!wasInitial && page.length === CHAT_PAGE_SIZE && afterCursorRef.current) {
          page = await loadCustomerPortalChatMessages(
            client,
            token,
            room.roomId,
            { after: afterCursorRef.current },
            pollController.signal,
          );
          if (pollController.signal.aborted) return;
          setMessages(current => mergePortalChatMessages(current, page));
          if (page.length) afterCursorRef.current = page[page.length - 1]!.sequence;
        }
        setStatus('ready');
        setSyncError('');
      } catch (cause) {
        if (pollController.signal.aborted) return;
        if (cause instanceof CustomerPortalAccessError) {
          denied = true;
          applyReadDenial(cause.message);
          return;
        }
        setStatus('offline');
        setSyncError(cause instanceof Error ? cause.message : '暂时无法同步聊天记录，请稍后重试。');
      } finally {
        syncing = false;
        if (queued && !pollController.signal.aborted && !denied) {
          queued = false;
          void sync();
        }
      }
    }

    refreshRef.current = () => {
      void sync();
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    const onOnline = () => {
      void sync();
    };

    void sync();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void sync();
    }, CHAT_POLL_MS);
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      pollController.abort();
      refreshRef.current = () => {};
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [client, token, room.roomId, active, applyReadDenial]);

  useEffect(() => {
    const log = transcriptRef.current;
    if (!active || !log) return;
    if (restoreScrollRef.current !== null) {
      log.scrollTop = log.scrollHeight - restoreScrollRef.current;
      restoreScrollRef.current = null;
    } else if (followEndRef.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [messages, active]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !messages.length || status === 'denied') return;
    const oldest = messages[0]!;
    setLoadingOlder(true);
    setSyncError('');
    const signal = actionControllerRef.current?.signal;
    try {
      const olderRows = await loadCustomerPortalChatMessages(
        client,
        token,
        room.roomId,
        { before: oldest.sequence },
        signal,
      );
      if (signal?.aborted) return;
      const log = transcriptRef.current;
      if (log && olderRows.length) {
        restoreScrollRef.current = log.scrollHeight - log.scrollTop;
      }
      setHasOlder(olderRows.length === CHAT_PAGE_SIZE);
      setMessages(current => mergePortalChatMessages(current, olderRows));
    } catch (cause) {
      if (signal?.aborted) return;
      if (cause instanceof CustomerPortalAccessError) {
        applyReadDenial(cause.message);
        return;
      }
      setSyncError(cause instanceof Error ? cause.message : '暂时无法读取较早消息，请稍后重试。');
    } finally {
      if (!signal?.aborted) setLoadingOlder(false);
    }
  }, [client, token, room.roomId, loadingOlder, messages, status, applyReadDenial]);

  const submitMessage = useCallback(
    async (bodyText: string) => {
      if (!canSendNow || sending) return;
      const trimmed = bodyText.trim();
      if (!trimmed) return;
      if (codePointCount(trimmed) > MAX_CHAT_BODY) {
        setSendError(`消息最多 ${MAX_CHAT_BODY} 个字符。`);
        return;
      }

      const opId =
        attemptRef.current && attemptRef.current.body === trimmed
          ? attemptRef.current.operationId
          : operationId();
      attemptRef.current = { body: trimmed, operationId: opId };
      onDraftChange(room.roomId, { body: bodyText, attempt: attemptRef.current });

      setSending(true);
      onSendingChangeRef.current(true);
      setSendError('');
      setRetryAvailable(false);
      const signal = actionControllerRef.current?.signal;
      try {
        const sent = await sendCustomerPortalChatMessage(
          client,
          token,
          { roomId: room.roomId, operationId: opId, body: trimmed },
          signal,
        );
        if (signal?.aborted) return;
        attemptRef.current = null;
        onDraftChange(room.roomId, { body: '', attempt: null });
        followEndRef.current = true;
        setMessages(current => mergePortalChatMessages(current, [sent]));
        setDraft('');
        setSendError('');
        setRetryAvailable(false);
        refreshRef.current();
      } catch (cause) {
        if (signal?.aborted) return;
        if (
          cause instanceof CustomerPortalAccessError ||
          cause instanceof CustomerPortalReadOnlyError ||
          cause instanceof CustomerPortalLockedError
        ) {
          attemptRef.current = null;
          onDraftChange(room.roomId, { body: bodyText, attempt: null });
          setRetryAvailable(false);
          if (cause instanceof CustomerPortalAccessError) {
            applyReadDenial(cause.message);
          } else {
            onReloadRef.current();
          }
        } else {
          setRetryAvailable(true);
        }
        setSendError(cause instanceof Error ? cause.message : '消息发送未确认，请重试。');
      } finally {
        if (!signal?.aborted) {
          setSending(false);
          onSendingChangeRef.current(false);
        }
      }
    },
    [canSendNow, sending, room.roomId, client, token, onDraftChange, applyReadDenial],
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitMessage(draft);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (!event.repeat) void submitMessage(draft);
    }
  }

  const draftLength = codePointCount(draft);
  const draftOverLimit = draftLength > MAX_CHAT_BODY;

  return (
    <div className="portal-chat__shell">
      <header className="portal-chat__header">
        <div className="portal-chat__header-main">
          <strong>{roomDisplay.heading}</strong>
          <span className="portal-chat__header-perm" data-permission={room.permission}>
            {canWritePermission ? '可发言' : '仅查看'}
          </span>
          <span className="portal-chat__sync-status" role="status">
            {status === 'loading'
              ? '正在同步…'
              : status === 'denied'
                ? '访问权限已变更'
                : status === 'offline'
                  ? '同步异常'
                  : '每 5 秒自动同步'}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          scene={scene}
          disabled={status === 'loading'}
          onClick={() => (status === 'denied' ? onReloadRef.current() : refreshRef.current())}
        >
          <RotateCw size={13} aria-hidden="true" />
          刷新
        </Button>
      </header>

      {syncError && (
        <div className="portal-chat__alert" data-tone={status === 'denied' ? 'danger' : 'warn'} role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{syncError}</span>
          <Button
            variant="ghost"
            size="sm"
            scene={scene}
            onClick={() => (status === 'denied' ? onReloadRef.current() : refreshRef.current())}
          >
            {status === 'denied' ? '重新载入' : '重试'}
          </Button>
        </div>
      )}

      <div
        ref={transcriptRef}
        className="portal-chat__transcript"
        role="log"
        aria-label={`${roomDisplay.heading} 消息记录`}
        aria-live="polite"
        onScroll={event => {
          if (active && event.currentTarget.clientHeight > 0) {
            followEndRef.current = fieldChatAtEnd(event.currentTarget);
          }
        }}
      >
        {hasOlder && status !== 'denied' && (
          <div className="portal-chat__older-wrap">
            <Button
              variant="ghost"
              size="sm"
              scene={scene}
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            >
              {loadingOlder ? '正在读取…' : '读取较早消息'}
            </Button>
          </div>
        )}

        {!messages.length ? (
          <div className="portal-chat__empty">
            <MessageSquare size={20} aria-hidden="true" />
            <p>
              {status === 'loading'
                ? '正在读取现场消息…'
                : status === 'denied'
                  ? '当前无法查看此聊天室，请刷新清单确认授权状态。'
                  : '还没有现场消息。'}
            </p>
          </div>
        ) : (
          <div className="portal-chat__messages">
            {messages.map((message, index) => {
              const previous = messages[index - 1];
              const currentDay = messageDayKey(message.createdAt);
              const previousDay = previous ? messageDayKey(previous.createdAt) : '';
              const showDayDivider = Boolean(currentDay && currentDay !== previousDay);
              const isCustomer = message.authorKind === 'customer_portal';
              const isOwn = Boolean(message.isOwn && isCustomer);
              const isRescue = message.kind === 'rescue';
              const displayBody = fieldChatBoothPlainText(message.body).trim();
              const isInternalRefOnly = !displayBody && message.imageCount === 0;
              const timeLabel = Number.isFinite(Date.parse(message.createdAt))
                ? clockFormat.format(new Date(message.createdAt))
                : '';

              return (
                <div key={message.id} className="portal-chat__entry">
                  {showDayDivider && (
                    <div className="portal-chat__day-divider" aria-label={currentDay}>
                      <span>{currentDay}</span>
                    </div>
                  )}
                  <article
                    className={`portal-chat__message${isOwn ? ' is-own' : ''}${isRescue ? ' is-rescue' : ''}`}
                    data-author-kind={message.authorKind}
                  >
                    <div className="portal-chat__meta">
                      <strong>{message.authorName}</strong>
                      {isCustomer && (
                        <span className="portal-chat__customer-badge" aria-label="外部客户身份">
                          [客户]
                        </span>
                      )}
                      {timeLabel && <time dateTime={message.createdAt}>{timeLabel}</time>}
                    </div>
                    <div className="portal-chat__bubble">
                      {isRescue && (
                        <strong className="portal-chat__rescue-tag">
                          <TriangleAlert size={14} aria-hidden="true" />
                          救援请求
                        </strong>
                      )}
                      {displayBody && <p>{fieldChatBoothPlainText(message.body)}</p>}
                      {isInternalRefOnly && (
                        <p className="portal-chat__internal-ref" role="note">
                          （现场内部引用消息）
                        </p>
                      )}
                      {message.imageCount > 0 && (
                        <div className="portal-chat__private-images" role="note">
                          <ImageIcon size={13} aria-hidden="true" />
                          <span>现场队内附图 ×{message.imageCount}（不对外公开）</span>
                        </div>
                      )}
                    </div>
                  </article>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="portal-chat__footer">
        {!canWritePermission ? (
          <div className="portal-chat__notice-bar" role="status">
            <Eye size={15} aria-hidden="true" />
            <span>当前聊天室仅授权查看，无法发言。</span>
          </div>
        ) : eventClosed ? (
          <div className="portal-chat__notice-bar" data-tone="warn" role="status">
            <Lock size={15} aria-hidden="true" />
            <span>活动已结束，现场聊天室仅供查看历史记录。</span>
          </div>
        ) : missingCustomerName ? (
          <div className="portal-chat__muted-composer">
            <div className="portal-chat__notice-bar" data-tone="warn" role="status">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>尚未设置有效客户名称，暂无法在现场聊天室发言，请联系主办团队完善名称。</span>
            </div>
            <div className="portal-chat__composer portal-chat__composer--disabled" aria-disabled="true">
              <textarea
                rows={2}
                disabled
                value=""
                aria-label="聊天输入框（已禁用）"
                placeholder="请联系主办团队完善客户名称后再发言…"
              />
              <Button type="button" variant="primary" size="md" scene={scene} disabled>
                <Send size={14} aria-hidden="true" />
                发送
              </Button>
            </div>
          </div>
        ) : (
          <form className="portal-chat__form" onSubmit={handleFormSubmit} noValidate>
            {sendError && (
              <div className="portal-chat__send-error" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{sendError}</span>
                {retryAvailable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    scene={scene}
                    disabled={sending || draftOverLimit}
                    onClick={() => void submitMessage(draft)}
                  >
                    重试发送
                  </Button>
                )}
              </div>
            )}
            <div className="portal-chat__composer">
              <textarea
                ref={textareaRef}
                rows={2}
                value={draft}
                disabled={!canSendNow || sending}
                aria-label="发送现场消息"
                aria-invalid={draftOverLimit || undefined}
                placeholder="输入消息，按 Enter 发送，Shift + Enter 换行…"
                onChange={event => {
                  setDraft(event.currentTarget.value);
                  if (sendError) setSendError('');
                  if (retryAvailable) setRetryAvailable(false);
                }}
                onKeyDown={handleKeyDown}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                }}
              />
              <Button
                type="submit"
                variant="primary"
                size="md"
                scene={scene}
                loading={sending}
                disabled={!canSendNow || sending || !draft.trim() || draftOverLimit}
              >
                <Send size={14} aria-hidden="true" />
                发送
              </Button>
            </div>
            <div className="portal-chat__composer-meta">
              <span className="portal-chat__privacy-hint">
                此聊天室与跑摊现场联通，发言将显示为「{trimmedCustomerName} [客户]」
              </span>
              <span className="portal-chat__char-count ui-num" data-over-limit={draftOverLimit || undefined}>
                {draftLength} / {MAX_CHAT_BODY}
              </span>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
